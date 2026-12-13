'use strict';

/**
 * @fileoverview Dash Peek - Places the native GNOME Dash on the desktop.
 *
 * Relocates Main.overview.dash to the desktop when the overview is hidden,
 * restoring it cleanly to its original index position in the overview controls
 * when the overview is shown. Supports hot-edge pressure barriers and autohide.
 *
 * @module dashPeek
 */

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Layout from 'resource:///org/gnome/shell/ui/layout.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// ═══════════════════════════════════════════════════════════════════════════════
// CONSTANTS
// ═══════════════════════════════════════════════════════════════════════════════

/** @constant {number} Show/hide animation duration in milliseconds */
const PEEK_ANIMATION_DURATION = 250;

/** @constant {number} Pressure barrier timeout in milliseconds */
const HOT_EDGE_PRESSURE_TIMEOUT = 1000;

/** @constant {number} Pixels of pressure required to trigger the hot edge */
const HOT_EDGE_PRESSURE_THRESHOLD = 100;

/** @constant {number} Initial autohide delay after pointer leaves the Dash (ms) */
const AUTOHIDE_TIMEOUT = 200;

/** @constant {number} Extended autohide delay if pointer barely moved (ms) */
const AUTOHIDE_LONGER_TIMEOUT = 600;

/** @constant {number} Pixel radius within which a leave is treated as accidental */
const MOUSE_LEFT_DASH_THRESHOLD = 20;

// ═══════════════════════════════════════════════════════════════════════════════
// DASH PEEK MANAGER
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Manages the Dash Peek lifecycle.
 *
 * The Dash moves bidirectionally:
 *   - overview 'showing' → restored to overview controls (vanilla GNOME behaviour)
 *   - overview 'hidden'  → moved to desktop chrome
 *
 * Original index in controls is preserved for clean restore.
 */
class DashPeekManager extends GObject.Object {
    static [GObject.signals] = {
        'showing': {},
    };

    static {
        GObject.registerClass(this);
    }
    /**
     * @param {Gio.Settings} settings - Extension GSettings instance
     */
    constructor(settings) {
        super();
        
        /** @private @type {Gio.Settings} */
        this._settings = settings;

        /** @private @type {Clutter.Actor} The native GNOME Dash actor */
        this._dash = Main.overview.dash;

        /** @private @type {number} Original index in overview controls for clean restore */
        this._dashIdx = Main.overview._overview._controls
            .get_children()
            .indexOf(this._dash);

        /** @private @type {Array<{obj: GObject.Object, id: number}>} Tracked signals */
        this._signals = [];

        /** @private @type {number|null} Signal ID for the stage key-press escape handler */
        this._escapeKeyId = null;

        /** @private @type {Meta.Barrier|null} */
        this._barrier = null;

        /** @private @type {Layout.PressureBarrier|null} */
        this._pressureBarrier = null;

        /** @private @type {number|null} GLib source ID for autohide debounce */
        this._hideTimeoutId = null;

        /** @private @type {number} X coordinate where the pointer left the Dash (-1 = unset) */
        this._leaveMouseX = -1;

        /** @private @type {number} Y coordinate where the pointer left the Dash (-1 = unset) */
        this._leaveMouseY = -1;

        /** @private @type {number|null} GLib source ID for menu-close watcher */
        this._menuWatchId = null;

        /** @private @type {boolean} Whether a drag operation is in progress */
        this._isDragging = false;

        /** @private @type {Map<Clutter.Actor, number>} Per-actor GLib source IDs for unminimize idles */
        this._unminimizeIdleIds = new Map();

        /** @private @type {boolean} Whether autohide mode is active */
        this._autoHide = settings.get_boolean('peek-autohide');

        /** @private @type {boolean} Tracks visual state since we no longer hide() the actor */
        this._isPeeking = false;

        /** @private @type {number|null} Signal ID for the wm minimize handler */
        this._minimizeId = null;

        /** @private @type {number|null} Signal ID for the wm unminimize handler */
        this._unminimizeId = null;

        /** @private @type {Function|null} Predicate registered in the shared _animateActorFilters_mrPixel registry */
        this._animateActorFilter = null;

        /** @private @type {Function|null} Saved completed_minimize for restore */
        this._origCompletedMinimize = null;

        this._setup();
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Initialisation & Container Management
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * @private
     * @returns {void}
     */
    _setup() {
        this._connectSignals();
        this._enableWindowAnimations();

        if (Main.overview.visible) {
            // Overview already open — leave Dash in controls
            this._restoreDashFromDesktop();
        } else {
            this._moveDashToDesktop();
        }
    }

    /**
     * Move the Dash from overview controls to desktop chrome.
     *
     * @private
     * @returns {void}
     */
    _moveDashToDesktop() {
        const controls = Main.overview._overview._controls;
        if (!controls.get_children().includes(this._dash)) return;

        // Prepare desktop properties while Dash is still in controls
        this._dash.remove_all_transitions();
        this._dash.translation_y = 0;
        this._dash.set_pivot_point(0.5, 1.0);
        this._dash._dashContainer.track_hover = true;
        this._dash._dashContainer.reactive = true;

        // Move to chrome IMMEDIATELY, rather than waiting for _showDash
        controls.remove_child(this._dash);
        Main.layoutManager.addChrome(this._dash);
        Main.uiGroup.set_child_above_sibling(
            this._dash,
            Main.layoutManager.panelBox
        );

        // Set up barrier for the idle (hidden) state
        this._updateMonitorGeometry();

        this._dash.add_style_class_name('dash-peek');

        // Position it off-screen so it's ready to animate up, but leave it "visible"
        // so Clutter maintains layout allocation for window targeting calculations
        this._dash.translation_y = this._dash.height + this._dash.margin_bottom;
        this._isPeeking = false;
    }

    /**
     * Restore the Dash to its exact original index in the overview controls.
     *
     * @private
     * @returns {void}
     */
    _restoreDashFromDesktop() {
        this._dash.remove_all_transitions();
        this._dash.translation_y = 0;
        this._dash.reactive = true;
        this._dash.set_pivot_point(0, 0);

        // Reset explicit sizing and state ---
        this._dash.set_width(-1); // -1 restores Clutter's natural dynamic sizing
        this._dash._dashContainer.track_hover = false;

        // Clean up escape handler if Dash was shown on desktop
        if (this._escapeKeyId) {
            global.stage.disconnect(this._escapeKeyId);
            this._escapeKeyId = null;
        }

        const controls = Main.overview._overview._controls;
        if (!controls.get_children().includes(this._dash)) {
            // Dash is in chrome (was shown) — move back to controls
            Main.layoutManager.removeChrome(this._dash);
            controls.insert_child_at_index(this._dash, this._dashIdx);
        }

        // Always reflow for the overview
        this._dash.remove_style_class_name('dash-peek');
        this._isPeeking = false;
        controls.queue_relayout();
    }

    /**
     * Toggles the dash visibility
     * @private
     * @returns {void}
     */
    _toggleDash() {
        if (Main.overview.visible) return;

        if (this._isPeeking) {
            // Dash is currently visually on-screen — hide it
            this._hideDash();
        } else {
            // Dash is off-screen — show it with focus grab (hotkey path)
            this._showDash(true);
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Monitor & Position
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Update monitor geometry and rebuild barrier after monitor changes.
     * Always reads primaryMonitor fresh — no stale cache.
     *
     * @private
     * @returns {void}
     */
    _updateMonitorGeometry() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor) return;

        // Constrain Dash to monitor width, let Clutter determine natural height
        this._dash.set_size(monitor.width, -1);

        this._rebuildBarrier();
        this._updateDashPosition();
    }

    /**
     * Position the Dash centered at the bottom of the primary monitor.
     * Always reads primaryMonitor fresh — no stale cache.
     *
     * @private
     * @returns {void}
     */
    _updateDashPosition() {
        if (Main.overview.visible) return;

        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor) return;

        const x = Math.round(
            monitor.x + (monitor.width - this._dash.width) / 2
        );
        const y = Math.round(monitor.y + monitor.height - this._dash.height);

        this._dash.set_position(x, y);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Pressure Barrier (Hot Edge)
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * @private
     * @returns {void}
     */
    _destroyBarrier() {
        if (this._barrier) {
            this._pressureBarrier?.removeBarrier(this._barrier);
            this._barrier.destroy();
            this._barrier = null;
        }
    }

    /**
     * @private
     * @returns {void}
     */
    _rebuildBarrier() {
        this._destroyBarrier();

        if (!this._pressureBarrier) {
            this._pressureBarrier = new Layout.PressureBarrier(
                HOT_EDGE_PRESSURE_THRESHOLD,
                HOT_EDGE_PRESSURE_TIMEOUT,
                Shell.ActionMode.NORMAL
            );
            this._pressureBarrier.connect('trigger', () =>
                this._onEdgeTriggered()
            );
        }

        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor) return;

        const x1 = monitor.x;
        const x2 = monitor.x + monitor.width;
        const y = monitor.y + monitor.height;

        const barrierParams = {
            x1,
            y1: y,
            x2,
            y2: y,
            directions: Meta.BarrierDirection.NEGATIVE_Y,
        };

        // Handle backend vs display API difference across GNOME versions
        if (global.backend) {
            barrierParams.backend = global.backend;
        } else {
            barrierParams.display = global.display;
        }

        this._barrier = new Meta.Barrier(barrierParams);
        this._pressureBarrier.addBarrier(this._barrier);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Animations
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * @private
     * @param {boolean} grabFocus - Whether to grab key focus on the first item
     * @returns {void}
     */
    _showDash(grabFocus = false) {
        if (Main.overview.visible) return;

        this._isPeeking = true;
        this.emit('showing');
        this._dash.remove_all_transitions();
        this._dash.translation_y = this._dash.height + this._dash.margin_bottom;
        this._dash.reactive = true;

        // Grab focus only if explicitly requested (e.g., via the Super+D hotkey)
        if (grabFocus) {
            const dashItems = this._dash._box.get_children();
            if (dashItems.length > 0) {
                const firstIcon = dashItems[0].child || dashItems[0];
                firstIcon.grab_key_focus();
            }
        }

        this._dash.ease({
            translation_y: 0,
            duration: PEEK_ANIMATION_DURATION,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });

        // Install Escape handler only while Dash is visible
        if (!this._escapeKeyId) {
            this._escapeKeyId = global.stage.connect(
                'key-press-event',
                (_stage, event) => {
                    if (event.get_key_symbol() === Clutter.KEY_Escape) {
                        this._hideDash();
                        return Clutter.EVENT_STOP;
                    }
                    return Clutter.EVENT_PROPAGATE;
                }
            );
        }
    }

    /**
     * @private
     * @returns {void}
     */
    _hideDash() {
        if (Main.overview.visible) return;

        this._isPeeking = false;

        // Remove Escape handler as soon as hide is triggered
        if (this._escapeKeyId) {
            global.stage.disconnect(this._escapeKeyId);
            this._escapeKeyId = null;
        }

        // Ungrab focus to ensure it resets for the next time the Dash is summoned
        global.stage.set_key_focus(null);

        this._dash.remove_all_transitions();
        this._dash.ease({
            translation_y: this._dash.height + this._dash.margin_bottom,
            duration: PEEK_ANIMATION_DURATION,
            delay: PEEK_ANIMATION_DURATION,
            mode: Clutter.AnimationMode.EASE_IN_BACK,
            onComplete: () => {
                this._dash.reactive = false;
            },
        });
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Signal Handlers
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * @private
     * @returns {void}
     */
    _onEdgeTriggered() {
        if (
            Main.layoutManager.primaryMonitor?.inFullscreen ||
            Main.overview.visible
        )
            return;

        // Suppress trigger if any mouse button is held
        const [, , buttonMask] = global.get_pointer();
        if (
            buttonMask &
            (Clutter.ModifierType.BUTTON1_MASK |
                Clutter.ModifierType.BUTTON2_MASK |
                Clutter.ModifierType.BUTTON3_MASK)
        )
            return;

        if (!this._isPeeking) {
            this._showDash();
        } else if (!this._autoHide) {
            // Hot-edge mode: second press hides
            this._hideDash();
        }
    }

    /**
     * @private
     * @returns {void}
     */
    _onDashHover() {
        if (Main.overview.visible || !this._autoHide) return;

        if (this._dash._dashContainer.hover) {
            // Mouse re-entered — cancel any pending hide and clear leave position
            if (this._hideTimeoutId) {
                GLib.source_remove(this._hideTimeoutId);
                this._hideTimeoutId = null;
            }
            this._leaveMouseX = -1;
            this._leaveMouseY = -1;
            return;
        }

        // Don't hide while a drag operation is in progress
        if (this._isDragging) return;

        // Record where the pointer left so _onDashLeaveTimeout can check
        // whether the leave was accidental (pointer barely moved)
        [this._leaveMouseX, this._leaveMouseY] = global.get_pointer();

        if (this._hideTimeoutId) {
            GLib.source_remove(this._hideTimeoutId);
            this._hideTimeoutId = null;
        }

        this._hideTimeoutId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            AUTOHIDE_TIMEOUT,
            () => {
                this._hideTimeoutId = null;
                this._onDashLeaveTimeout();
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    /**
     * Fires after AUTOHIDE_TIMEOUT. Extends once if the pointer barely moved
     * (accidental clip of the Dash edge), then hides on the second firing.
     * Mirrors messageTray.js _onNotificationLeftTimeout() pattern.
     *
     * @private
     * @returns {void}
     */
    _onDashLeaveTimeout() {
        const [x, y] = global.get_pointer();

        // If pointer is still within threshold of where it left, the user
        // likely clipped the edge accidentally — extend the timeout once
        if (
            this._leaveMouseX !== -1 &&
            Math.abs(x - this._leaveMouseX) < MOUSE_LEFT_DASH_THRESHOLD &&
            Math.abs(y - this._leaveMouseY) < MOUSE_LEFT_DASH_THRESHOLD
        ) {
            this._leaveMouseX = -1; // Sentinel: only extend once
            this._hideTimeoutId = GLib.timeout_add(
                GLib.PRIORITY_DEFAULT,
                AUTOHIDE_LONGER_TIMEOUT,
                () => {
                    this._hideTimeoutId = null;
                    this._onDashLeaveTimeout();
                    return GLib.SOURCE_REMOVE;
                }
            );
            return;
        }

        this._leaveMouseX = -1;
        this._leaveMouseY = -1;

        if (this._isDragging) return;

        if (!this._dash._dashContainer.hover && !this._isMenuOpen()) {
            this._hideDash();
        } else if (this._isMenuOpen()) {
            this._startMenuCloseWatch();
        }
    }

    /**
     * Poll every 250ms while a menu is open. Hides the Dash as soon as
     * the menu closes and the pointer is no longer over the container.
     *
     * @private
     * @returns {void}
     */
    _startMenuCloseWatch() {
        if (this._menuWatchId) return;
        this._menuWatchId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
            if (this._isMenuOpen()) return GLib.SOURCE_CONTINUE;
            this._menuWatchId = null;

            // Also verify a drag isn't happening when the menu closes
            if (!this._dash._dashContainer.hover && !this._isDragging) {
                this._hideDash();
            }

            return GLib.SOURCE_REMOVE;
        });
    }

    /**
     * Check whether any icon context menu is currently open.
     * Waits for the closing fade-out animation to finish before returning false.
     *
     * @private
     * @returns {boolean} True if any icon menu is open or fading out
     */
    _isMenuOpen() {
        return this._dash._box.get_children().some(item => {
            const menu = item._menu ?? item.child?._menu;

            // Skip disposed actors — is_finalized() guards the C teardown race
            if (!menu || !menu.actor || menu.actor.is_finalized?.())
                return false;

            return menu.isOpen;
        });
    }

    /**
     * @private
     */
    _connectSignal(obj, signal, handler) {
        const id = obj.connect(signal, handler);
        this._signals.push({obj, id});
        return id;
    }

    /**
     * @private
     * @returns {void}
     */
    _connectSignals() {
        this._connectSignal(Main.layoutManager, 'monitors-changed', () => {
            this._updateMonitorGeometry();
        });

        // Restore Dash to overview controls before overview animates in
        this._connectSignal(Main.overview, 'showing', () => {
            this._restoreDashFromDesktop();
        });

        // Move Dash to desktop after overview is fully hidden
        this._connectSignal(Main.overview, 'hidden', () => {
            this._moveDashToDesktop();
        });

        // Shared handlers for internal item dragging
        const onDragBegin = () => {
            this._isDragging = true;
            // Instantly cancel any pending hide timeouts
            if (this._hideTimeoutId) {
                GLib.source_remove(this._hideTimeoutId);
                this._hideTimeoutId = null;
            }
        };

        const onDragEnd = () => {
            this._isDragging = false;
            // Force a hover re-evaluation. If the user dropped the item
            // outside the Dash, this ensures the Dash actually closes.
            this._onDashHover();
        };

        // 1. Track internal GNOME Shell item drags (e.g., pinning an app from the grid)
        this._connectSignal(Main.overview, 'item-drag-begin', onDragBegin);
        this._connectSignal(Main.overview, 'item-drag-end', onDragEnd);
        this._connectSignal(Main.overview, 'item-drag-cancelled', onDragEnd);

        // Reposition when Dash dimensions change (icons added/removed)
        this._connectSignal(this._dash, 'notify::width', () =>
            this._updateDashPosition()
        );
        this._connectSignal(this._dash, 'notify::height', () =>
            this._updateDashPosition()
        );

        /**
         * Sets up listeners to forcefully close any open context menu when a Dash item
         * is removed.
         *
         * This prevents "ghost" menus from briefly rendering at the top-left corner
         * when an unpinned app is quit or a pinned app is unpinned.
         *
         * @param {Clutter.Actor} child - The Dash item actor to monitor.
         */
        const setupDestroyWatch = child => {
            /**
             * Instantly kills the menu and its fade-out animation.
             *
             * @returns {void}
             */
            const killMenuGhost = () => {
                const menu = child._menu ?? child.child?._menu;

                // Omit checking menu?.isOpen — clicked menus are already marked closed
                // but still visually fading out, so force termination regardless of state.
                // is_finalized() guards the race where GNOME's C teardown beats us to it.
                if (menu && menu.actor && !menu.actor.is_finalized?.()) {
                    menu.close(0);
                    menu.actor.remove_all_transitions();
                    menu.actor.hide();
                }
            };

            // Catch explicit actor destruction while still in the scene graph.
            // Direct connect (not tracked in _signals) — GObject auto-invalidates
            // these when the child is destroyed, so tracking them would leave
            // stale IDs that throw on disconnect during extension cleanup.
            child.connect('destroy', killMenuGhost);

            // Catch unparenting events (which snaps the actor to 0,0).
            // 'notify::mapped' fires exactly as the actor detaches from the scene graph,
            // whereas 'child-removed' fires too late.
            child.connect('notify::mapped', () => {
                if (!child.mapped) killMenuGhost();
            });
        };

        this._dash._box.get_children().forEach(setupDestroyWatch);
        this._connectSignal(this._dash._box, 'child-added', (_box, child) =>
            setupDestroyWatch(child)
        );

        this._connectSignal(this._dash._dashContainer, 'notify::hover', () =>
            this._onDashHover()
        );

        // Show Apps button — open overview in app grid mode when on the desktop
        this._connectSignal(
            this._dash.showAppsButton,
            'notify::checked',
            () => {
                if (Main.overview.visible) return;
                if (this._dash.showAppsButton.checked) {
                    Main.overview.showApps();
                }
            }
        );

        // Live setting changes — switch modes without restart
        this._connectSignal(this._settings, 'changed::peek-autohide', () => {
            this._autoHide = this._settings.get_boolean('peek-autohide');
            // If Dash is currently visible and we switched to autohide, hide it
            if (this._autoHide && this._isPeeking) this._hideDash();
        });
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Window Animations (minimize → Dash, unminimize ← Dash)
    // Only active while Dash Peek is enabled — windows glide to/from the
    // Dash position at the bottom of the screen.
    // ─────────────────────────────────────────────────────────────────────────

    /** @constant {number} Total animation duration in milliseconds */
    static ANIM_DURATION = 400;

    /** @constant {number} Scale factor for the initial bounce */
    static BOUNCE_SCALE = 1.1;

    /** @constant {number} Fraction of ANIM_DURATION used for the bounce phase */
    static BOUNCE_RATIO = 0.3;

    /**
     * Hook into the shell minimize/unminimize pipeline.
     * Replaces the completed_minimize no-op and _shouldAnimateActor so our
     * animation drives the sequence instead of GNOME's default.
     *
     * @private
     * @returns {void}
     */
    _enableWindowAnimations() {
        // Suppress GNOME's built-in minimize animation via shared registry
        if (!Main.wm._animateActorFilters_mrPixel) {
            Main.wm._animateActorFilters_mrPixel = new Set();
            Main.wm._origShouldAnimateActor_mrPixel =
                Main.wm._shouldAnimateActor.bind(Main.wm);
            Main.wm._shouldAnimateActor = (actor, types) => {
                for (const filter of Main.wm._animateActorFilters_mrPixel) {
                    if (!filter(actor, types)) return false;
                }
                return Main.wm._origShouldAnimateActor_mrPixel(actor, types);
            };
        }

        this._animateActorFilter = actor => !actor?._isDashPeekAnimating;
        Main.wm._animateActorFilters_mrPixel.add(this._animateActorFilter);

        // Store and replace completed_minimize with a no-op so we call it manually
        this._origCompletedMinimize = Main.wm._shellwm.completed_minimize.bind(
            Main.wm._shellwm
        );
        Main.wm._shellwm.completed_minimize = () => {};

        this._minimizeId = global.window_manager.connect(
            'minimize',
            (_wm, actor) => this._animateMinimize(actor)
        );
        this._unminimizeId = global.window_manager.connect(
            'unminimize',
            (_wm, actor) => this._animateUnminimize(actor)
        );
    }

    /**
     * Restore the original minimize pipeline and reset any in-flight actors.
     *
     * @private
     * @returns {void}
     */
    _disableWindowAnimations() {
        if (this._minimizeId) {
            global.window_manager.disconnect(this._minimizeId);
            this._minimizeId = null;
        }
        if (this._unminimizeId) {
            global.window_manager.disconnect(this._unminimizeId);
            this._unminimizeId = null;
        }
        this._unminimizeIdleIds.forEach(id => GLib.source_remove(id));
        this._unminimizeIdleIds.clear();

        if (Main.wm._animateActorFilters_mrPixel && this._animateActorFilter) {
            Main.wm._animateActorFilters_mrPixel.delete(
                this._animateActorFilter
            );
            this._animateActorFilter = null;
        }

        if (
            Main.wm._animateActorFilters_mrPixel?.size === 0 &&
            Main.wm._origShouldAnimateActor_mrPixel
        ) {
            Main.wm._shouldAnimateActor =
                Main.wm._origShouldAnimateActor_mrPixel;
            Main.wm._animateActorFilters_mrPixel = null;
            Main.wm._origShouldAnimateActor_mrPixel = null;
        }

        if (this._origCompletedMinimize) {
            Main.wm._shellwm.completed_minimize = this._origCompletedMinimize;
            this._origCompletedMinimize = null;
        }

        // Only reset windows that Dash Peek is actively animating!
        global.get_window_actors().forEach(actor => {
            if (actor._isDashPeekAnimating) {
                this._resetActor(actor);
            }
        });
    }

    /**
     * Return the centre of the Dash
     *
     * @private
     * @returns {{x: number, y: number}}
     */
    _getDashTarget() {
        const monitor = Main.layoutManager.primaryMonitor;
        return {
            x: monitor.x + monitor.width / 2,
            y: monitor.y + monitor.height,
        };
    }

    /**
     * Reset an actor to its neutral state after an animation completes.
     *
     * @private
     * @param {Clutter.Actor} actor
     * @returns {void}
     */
    _resetActor(actor) {
        actor.remove_all_transitions();
        actor._isDashPeekAnimating = null;
        actor.scale_x = 1;
        actor.scale_y = 1;
        actor.translation_x = 0;
        actor.translation_y = 0;
        actor.opacity = 255;
        actor.set_pivot_point(0, 0);
        if (actor.meta_window && !actor.meta_window.minimized) actor.show();
    }

    /**
     * Animate a window minimizing toward the Dash position.
     *
     * @private
     * @param {Clutter.Actor} actor
     * @returns {void}
     */
    _animateMinimize(actor) {
        const win = actor.meta_window;

        if (win?._isHidden || win?._isHideOperation) {
            this._origCompletedMinimize(actor);
            return;
        }

        if (Main.overview.visible) {
            this._origCompletedMinimize(actor);
            return;
        }

        actor._isDashPeekAnimating = true;
        actor.remove_all_transitions();

        // Snapshot initial geometry BEFORE applying any transforms
        const [actorX, actorY] = actor.get_transformed_position();
        const actorW = actor.width;
        const actorH = actor.height;

        // Set pivot to center for scaling
        actor.set_pivot_point(0.5, 0.5);

        const target = this._getDashTarget();

        // Calculate exact delta from the window's true center to the Dash target center
        const actorCenterX = actorX + actorW / 2;
        const actorCenterY = actorY + actorH / 2;
        const transX = target.x - actorCenterX;
        const transY = target.y - actorCenterY;

        const D = DashPeekManager.ANIM_DURATION;
        const R = DashPeekManager.BOUNCE_RATIO;
        const completedMinimize = this._origCompletedMinimize;
        const finish = () => {
            actor.hide();
            this._resetActor(actor);
            completedMinimize(actor);
        };

        actor.ease({
            scale_x: DashPeekManager.BOUNCE_SCALE,
            scale_y: DashPeekManager.BOUNCE_SCALE,
            duration: D * R,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: finished => {
                if (!finished) {
                    finish();
                    return;
                }
                actor.ease({
                    scale_x: 0,
                    scale_y: 0,
                    translation_x: transX,
                    translation_y: transY,
                    opacity: 0,
                    duration: D * (1 - R),
                    mode: Clutter.AnimationMode.EASE_IN_EXPO,
                    onStopped: finish,
                });
            },
        });
    }

    /**
     * Animate a window unminimizing from the Dash position back to its frame.
     *
     * @private
     * @param {Clutter.Actor} actor
     * @returns {void}
     */
    _animateUnminimize(actor) {
        if (actor.meta_window?._isUnhideOperation) return;

        actor._isDashPeekAnimating = true;
        actor.remove_all_transitions();
        actor.opacity = 0;
        actor.set_pivot_point(0.5, 0.5);

        const prevId = this._unminimizeIdleIds.get(actor);
        if (prevId) GLib.source_remove(prevId);

        const idleId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._unminimizeIdleIds.delete(actor);
            if (!actor?.get_parent()) return GLib.SOURCE_REMOVE;

            if (Main.overview.visible) {
                this._resetActor(actor);
                return GLib.SOURCE_REMOVE;
            }

            // Force layout pass allocation check
            actor.show();

            const [actorX, actorY] = actor.get_transformed_position();
            const actorW = actor.width;
            const actorH = actor.height;
            const actorCenterX = actorX + actorW / 2;
            const actorCenterY = actorY + actorH / 2;

            const target = this._getDashTarget();

            // Start completely scaled down at the target coordinate offset
            actor.translation_x = target.x - actorCenterX;
            actor.translation_y = target.y - actorCenterY;
            actor.scale_x = 0.0;
            actor.scale_y = 0.0;
            actor.opacity = 255;

            actor.ease({
                translation_x: 0,
                translation_y: 0,
                scale_x: 1,
                scale_y: 1,
                duration: DashPeekManager.ANIM_DURATION,
                mode: Clutter.AnimationMode.EASE_OUT_EXPO,
                onStopped: () => this._resetActor(actor),
            });

            return GLib.SOURCE_REMOVE;
        });
        this._unminimizeIdleIds.set(actor, idleId);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Cleanup
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * @returns {void}
     */
    destroy() {
        if (this._hideTimeoutId) {
            GLib.source_remove(this._hideTimeoutId);
            this._hideTimeoutId = null;
        }
        if (this._menuWatchId) {
            GLib.source_remove(this._menuWatchId);
            this._menuWatchId = null;
        }

        this._signals.forEach(({obj, id}) => obj.disconnect(id));
        this._signals = [];

        this._destroyBarrier();
        if (this._pressureBarrier) {
            this._pressureBarrier.destroy();
            this._pressureBarrier = null;
        }

        if (this._escapeKeyId) {
            global.stage.disconnect(this._escapeKeyId);
            this._escapeKeyId = null;
        }

        this._disableWindowAnimations();
        this._restoreDashFromDesktop();
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// MODULE EXPORTS
// ═══════════════════════════════════════════════════════════════════════════════

/** @type {DashPeekManager|null} */
let _peekManager = null;

/**
 * @param {Gio.Settings} settings
 * @returns {void}
 */
export function enable(settings) {
    if (_peekManager) return;

    _peekManager = new DashPeekManager(settings);

    Main.wm.addKeybinding(
        'toggle-dash',
        settings,
        Meta.KeyBindingFlags.NONE,
        Shell.ActionMode.NORMAL,
        () => {
            if (_peekManager) _peekManager._toggleDash();
        }
    );
}

/**
 * @returns {void}
 */
export function disable() {
    if (!_peekManager) return;
    Main.wm.removeKeybinding('toggle-dash');
    _peekManager.destroy();
    _peekManager = null;
}

/**
 * @returns {DashPeekManager|null}
 */
export function getManager() {
    return _peekManager;
}
