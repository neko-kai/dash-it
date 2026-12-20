'use strict';

/**
 * dashExtension.js - Dash It!
 *
 * Sends minimized windows as window-clone icons to the GNOME Dash,
 * injected into _box so _adjustIconSize() counts and scales them natively.
 *
 * Features:
 *   - Minimise-to-Dash: minimized window clones added to the GNOME Dash
 *   - Overview filtering: native minimized window clones hidden from overview
 *   - Native Dash scaling, tooltips, popup-menus, click-gestures and animations throughout
 *   - Dash Shortcuts: quick access for user folders and trash (opt-in via settings)
 *   - Dash Drives: mounted drives added to dedicated zone (opt-in via settings)
 *   - Dash Peek: desktop overlay using hot-edge (opt-in via settings)
 *   - Workspace-isolated minimized windows (opt-in via settings)
 *   - Workspace-isolated running apps (opt-in via settings)
 *
 * @module dashExtension
 */

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Dash from 'resource:///org/gnome/shell/ui/dash.js';
import * as IconGrid from 'resource:///org/gnome/shell/ui/iconGrid.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Workspace} from 'resource:///org/gnome/shell/ui/workspace.js';

import {DashShortcutsManager} from './dashShortcuts.js';

// ═══════════════════════════════════════════════════════════════════════════════
// CONSTANTS
// ═══════════════════════════════════════════════════════════════════════════════

/** @constant {string} Base resource path for extension icons */
const RESOURCE_BASE = 'resource:///org/gnome/shell/extensions/dash-it/icons';

// ═══════════════════════════════════════════════════════════════════════════════
// MINIMIZED WINDOW ICON
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Represents a minimized window as a Dash item container with window thumbnail.
 *
 * Features:
 * - Displays minimized window clone as thumbnail
 * - Supports context menu (restore, close)
 * - Handles click gestures with modifier support (Ctrl, Middle-click)
 * - Emits tooltip and menu state signals
 *
 * @extends Dash.DashItemContainer
 */
const MinimizedWindowIcon = GObject.registerClass(
    {
        Signals: {
            /**
             * Emitted when the context menu opens/closes
             * @signal menu-state-changed
             * @param {boolean} isOpen - Whether menu is now open
             */
            'menu-state-changed': {param_types: [GObject.TYPE_BOOLEAN]},

            /**
             * Emitted when tooltip should be synchronized
             * @signal sync-tooltip
             */
            'sync-tooltip': {},
        },
    },
    class DashWindowContainer extends Dash.DashItemContainer {
        /**
         * Initialize a minimized window icon.
         *
         * @param {Dash.Dash} dash - The Dash instance
         * @param {Meta.Window} window - The minimized window to represent
         * @param {number} iconSize - Initial icon size in pixels
         */
        _init(dash, window, iconSize) {
            super._init();

            /** @private @type {Meta.Window} The window this icon represents */
            this._window = window;

            /** @private @type {string} Display label for this icon */
            this._labelText = window.get_title() || _('Minimized Window');

            /** @private @type {St.Button} Primary button for interactions */
            this._dashButton = new St.Button({
                style_class: 'overview-tile',
                reactive: true,
                button_mask: St.ButtonMask.ONE | St.ButtonMask.TWO,
                can_focus: true,
            });

            /**
             * @type {IconGrid.BaseIcon} The visual icon
             * Displays window thumbnail or fallback icon
             */
            this.icon = new IconGrid.BaseIcon(this._labelText, {
                setSizeManually: true,
                showLabel: false,
                createIcon: size => this._createIcon(size),
            });

            this.icon.y_align = Clutter.ActorAlign.CENTER;
            this.icon.setIconSize(iconSize);

            this._dashButton.child = this.icon;
            this._dashButton._delegate = this;

            this.setChild(this._dashButton);
            this.setLabelText(this._labelText);

            // Add long-press gesture for context menu
            const longPressGesture = new Clutter.LongPressGesture();
            longPressGesture.connect('recognize', () => this._popupMenu());
            this._dashButton.add_action(longPressGesture);

            // Add right-click gesture for context menu
            const rightClickGesture = new Clutter.ClickGesture({
                required_button: Clutter.BUTTON_SECONDARY,
                recognize_on_press: true,
            });
            rightClickGesture.connect('recognize', () => this._popupMenu());
            this._dashButton.add_action(rightClickGesture);

            // Handle primary click events
            this._dashButton.connect('clicked', () => this._onClicked());

            // Handle keyboard requests for the context menu (Shift+F10 or Menu key)
            this._dashButton.connect(
                'popup-menu',
                this._onKeyboardPopupMenu.bind(this)
            );

            /** @private @type {PopupMenu.PopupMenu|null} Context menu instance */
            this._menu = null;

            /** @private @type {PopupMenu.PopupMenuManager} Manages menu lifecycle */
            this._menuManager = new PopupMenu.PopupMenuManager(this);
        }

        destroy() {
            this._menu?.destroy();
            super.destroy();
        }

        /**
         * Handle the keyboard event to open the context menu.
         *
         * Triggered via the 'popup-menu' signal (usually Shift+F10 or the Menu key).
         * Opens the menu and automatically moves keyboard focus into the first item.
         *
         * @private
         */
        _onKeyboardPopupMenu() {
            this._popupMenu();
            this._menu.actor.navigate_focus(
                null,
                St.DirectionType.TAB_FORWARD,
                false
            );
        }

        // ─────────────────────────────────────────────────────────────────────
        // Icon Creation and Display
        // ─────────────────────────────────────────────────────────────────────

        /**
         * Create the visual representation of the minimized window.
         *
         * Attempts to create a live clone of the window. Falls back to
         * generic window icon if window compositor is unavailable.
         *
         * @private
         * @param {number} size - Desired icon size in pixels
         * @returns {St.Widget} Container with window clone or fallback icon
         */
        _createIcon(size) {
            const mutterWindow = this._window.get_compositor_private();

            if (mutterWindow && !mutterWindow.is_destroyed()) {
                const scaleFactor = St.ThemeContext.get_for_stage(
                    global.stage
                ).scale_factor;

                const bufferRect = this._window.get_buffer_rect();
                const frameRect = this._window.get_frame_rect();

                // Calculate offset between frame and buffer coordinates
                const offsetX = frameRect.x - bufferRect.x;
                const offsetY = frameRect.y - bufferRect.y;

                const scale = Math.min(
                    1.0,
                    (size * scaleFactor) / frameRect.width,
                    (size * scaleFactor) / frameRect.height
                );

                // Create container for live window thumbnail
                const windowContainer = new St.Widget({
                    layout_manager: new Clutter.BinLayout(),
                    x_expand: true,
                    y_expand: true,
                    width: size,
                    height: size,
                });

                // Clone the window compositor surface with quality filters
                this.windowPreview = new Clutter.Clone({
                    source: mutterWindow,
                    width: bufferRect.width * scale,
                    height: bufferRect.height * scale,
                    x: -offsetX * scale + (size - frameRect.width * scale) / 2,
                    y: -offsetY * scale + (size - frameRect.height * scale) / 2,
                    minification_filter: Clutter.ScalingFilter.TRILINEAR,
                    magnification_filter: Clutter.ScalingFilter.LINEAR,
                    offscreen_redirect:
                        Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY,
                });

                windowContainer.add_child(this.windowPreview);

                // ─── APP ICON OVERLAY ────────────────────────────────────────

                const tracker = Shell.WindowTracker.get_default();
                const app = tracker.get_window_app(this._window);

                if (app) {
                    let appIconSize;

                    if (size >= 64 * scaleFactor) appIconSize = 24;
                    else if (size >= 48 * scaleFactor) appIconSize = 18;
                    else if (size >= 32 * scaleFactor) appIconSize = 12;
                    else if (size >= 24 * scaleFactor) appIconSize = 10;
                    else if (size >= 22 * scaleFactor) appIconSize = 8;
                    else if (size >= 16 * scaleFactor) appIconSize = 6;

                    // Container handles strict sizing and corner positioning
                    const appIconContainer = new St.Widget({
                        style_class: 'window-icon',
                        layout_manager: new Clutter.BinLayout(),
                        x_expand: true,
                        y_expand: true,
                        x_align: Clutter.ActorAlign.END,
                        y_align: Clutter.ActorAlign.END,
                    });

                    // Generate texture and apply the shadow class directly to the icon actor
                    const appIcon = app.create_icon_texture(appIconSize);

                    if (appIcon) {
                        appIcon.add_style_class_name('lowres-icon');
                        appIconContainer.add_child(appIcon);
                        windowContainer.add_child(appIconContainer);
                    }
                }

                return windowContainer;
            }

            // Fallback: generic window icon (lazy — no module-level GObject)
            this._iconActor = new St.Icon({
                gicon: Gio.icon_new_for_string(
                    `${RESOURCE_BASE}/window-symbolic.svg`
                ),
                icon_size: size,
                track_hover: true,
            });
            return this._iconActor;
        }

        /**
         * Update the icon size.
         *
         * @param {number} size - New size in pixels
         */
        setIconSize(size) {
            this.icon.setIconSize(size);
        }

        /**
         * Set forced highlight state for the icon.
         *
         * Used to highlight icon when menu is open or during interactions.
         *
         * @param {boolean} highlighted - Whether to force highlight
         */
        setForcedHighlight(highlighted) {
            this._forcedHighlight = highlighted;
            this.child.set({
                track_hover: !highlighted,
                hover: highlighted,
            });
        }

        /**
         * Update the label text from current window title.
         */
        updateLabel() {
            const title = this._window.get_title() || _('Minimized Window');
            this.setLabelText(title);
        }

        // ─────────────────────────────────────────────────────────────────────
        // Tooltip Management
        // ─────────────────────────────────────────────────────────────────────

        /**
         * Determine if tooltip should be displayed.
         *
         * @returns {boolean} True if hovering and menu is not open
         */
        shouldShowTooltip() {
            return (
                this._dashButton.get_hover() &&
                (!this._menu || !this._menu.isOpen)
            );
        }

        // ─────────────────────────────────────────────────────────────────────
        // Context Menu
        // ─────────────────────────────────────────────────────────────────────

        /**
         * Display the context menu for this window.
         *
         * Menu options: Restore, Close
         *
         * @private
         * @returns {boolean} False to stop event propagation
         */
        _popupMenu() {
            this.setForcedHighlight(true);
            this.label?.hide();

            if (!this._menu) {
                this._menu = new PopupMenu.PopupMenu(this, 0.5, this._popupMenuSide ?? St.Side.BOTTOM);

                this._menu.actor.add_style_class_name('window-menu');

                // Close menu when overview hides
                this._menu.connect('open-state-changed', (menu, isPoppedUp) => {
                    if (!isPoppedUp) this._onMenuPoppedDown();
                });
                Main.overview.connectObject(
                    'hiding',
                    () => this._menu.close(),
                    this
                );

                Main.uiGroup.add_child(this._menu.actor);
                this._menuManager.addMenu(this._menu);
            }

            // Rebuild menu items fresh each time
            this._menu.removeAll();

            const restoreItem = new PopupMenu.PopupMenuItem(_('Restore'));
            restoreItem.connect('activate', () => this._unminimize());
            this._menu.addMenuItem(restoreItem);

            this._menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

            const closeItem = new PopupMenu.PopupMenuItem(_('Close'));
            closeItem.connect('activate', () => {
                this._window.delete(global.get_current_time());
            });
            this._menu.addMenuItem(closeItem);

            this.emit('menu-state-changed', true);
            this._menu.open(BoxPointer.PopupAnimation.FULL);
            this.emit('sync-tooltip');

            return false;
        }

        /**
         * Handle menu closing, restore normal state.
         *
         * @private
         */
        _onMenuPoppedDown() {
            this.setForcedHighlight(false);
            this.emit('menu-state-changed', false);
        }

        // ─────────────────────────────────────────────────────────────────────
        // Window Actions
        // ─────────────────────────────────────────────────────────────────────

        /**
         * Unminimize and activate the window, hiding overview.
         *
         * @private
         */
        _unminimize() {
            if (this._window && !this._window.is_destroyed?.()) {
                this._window.unminimize();
                Main.activateWindow(this._window, global.get_current_time());
                Main.overview.hide();
            }
        }

        // ─────────────────────────────────────────────────────────────────────
        // Click Handling
        // ─────────────────────────────────────────────────────────────────────

        /**
         * Handle primary click events with modifier detection.
         *
         * - Middle click / Left click: Unminimize window and hide overview
         * - Ctrl + Click: Unminimize window and keep overview open
         *
         * @private
         * @param {number} button - Clutter button code
         */
        _onClicked() {
            const event = Clutter.get_current_event();
            const modifiers = event ? event.get_state() : 0;

            const isCtrlPressed =
                (modifiers & Clutter.ModifierType.CONTROL_MASK) !== 0;

            // Ctrl + Click: Unminimize window but keep overview open
            if (isCtrlPressed) {
                this.animateLaunch();

                if (this._window && !this._window.is_destroyed?.()) {
                    this._window.unminimize();
                }
                return;
            }

            // Primary Left Click or Middle Click: Unminimize and close overview
            this._unminimize();
        }

        // ─────────────────────────────────────────────────────────────────────
        // Animations
        // ─────────────────────────────────────────────────────────────────────

        /**
         * Play zoom-out launch animation from icon center.
         */
        animateLaunch() {
            if (this.icon && this.icon.animateZoomOut) {
                this.icon.animateZoomOut();
            }
        }

        /**
         * Play zoom-out launch animation from specified position.
         *
         * @param {number} x - Source x coordinate
         * @param {number} y - Source y coordinate
         */
        animateLaunchAtPos(x, y) {
            if (this.icon && this.icon.animateZoomOutAtPos) {
                this.icon.animateZoomOutAtPos(x, y);
            }
        }

        // ─────────────────────────────────────────────────────────────────────
        // Properties
        // ─────────────────────────────────────────────────────────────────────

        /**
         * Get the window represented by this icon.
         *
         * @returns {Meta.Window} The window instance
         */
        get window() {
            return this._window;
        }
    }
);

// ═══════════════════════════════════════════════════════════════════════════════
// MINIMIZED WINDOWS MANAGER
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Core manager for Dash It! — minimized window icons in the GNOME Dash.
 *
 * Handles minimized window icons, the overview filter (which hides minimized
 * windows from the overview), and per-workspace isolation.
 *
 * Shortcut modules (folder, trash, volumes) are delegated to DashShortcutsManager.
 *
 */
export class MinimizedWindowsManager {
    /**
     * Initialize the manager.
     *
     * @param {Gio.Settings} settings - Extension settings object
     */
    constructor(settings, peekManager = null) {
        /** @private @type {Gio.Settings} Extension settings */
        this._settings = settings;

        /** @private @type {Map<number, MinimizedWindowIcon>} Window ID -> Icon map */
        this._icons = new Map();

        /** @private @type {Array} Signal connection tracking */
        this._signals = [];

        /** @private @type {Map<number, Array>} Window ID -> Signal ID array map */
        this._windowSignals = new Map();

        // Core Dash references
        /** @private @type {Dash.Dash} The Dash instance */
        this._dash = Main.overview.dash;

        /** @private @type {St.BoxLayout} The Dash box layout */
        this._box = this._dash._box;

        /** @private @type {St.Widget|null} Separator between custom icons and native apps */
        this._separator = null;

        // Workspace isolation & overview filtering
        /** @private @type {boolean} Whether workspace isolation patch is active */
        this._getRunningPatched = false;

        /** @private @type {Function|null} This extension's overview filter callback */
        this._dashItOverviewFilter = null;

        // Opt-in shortcut icons (folder, trash, volumes) — fully self-contained
        /** @private @type {DashShortcutsManager} */
        this._shortcutsManager = new DashShortcutsManager(
            this._dash,
            this._box,
            settings
        );

        this._peekManager = peekManager;

        try {
            this._setupGlobalSignals();
            this._hookExistingWindows();
            this._refresh();
            this._overrideOverview();
        } catch (error) {
            this.destroy();
            throw error;
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // LIFECYCLE
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Clean up and destroy all resources.
     *
     * Called on extension disable.
     */
    destroy() {
        this._restoreOverview();

        // Disconnect all signals
        this._signals.forEach(({obj, id}) => obj.disconnect(id));
        this._signals = [];

        // Disconnect window signals
        this._windowSignals.forEach((ids, winId) => {
            const win = this._findWindowById(winId);
            if (win) ids.forEach(id => win.disconnect(id));
        });
        this._windowSignals.clear();

        if (this._separatorLater)
            global.compositor.get_laters().remove(this._separatorLater);

        // Destroy separator
        if (this._separator) {
            this._separator.destroy();
            this._separator = null;
        }

        // Destroy all window icons
        this._icons.forEach(icon => {
            if (this._box && !icon.is_destroyed?.())
                this._box.remove_child(icon);
            icon.destroy();
        });
        this._icons.clear();

        // Destroy shortcut icons (folder, trash, volumes)
        this._shortcutsManager.destroy();
        this._shortcutsManager = null;

        this._restoreGetRunning();
        this._dash = null;
        this._box = null;
        this._settings = null;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // WINDOW MANAGEMENT
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Centralized window visibility filter for workspace isolation.
     *
     * Matches AltTab.js patterns for consistent workspace handling.
     * Supports pinned/sticky windows shown on all workspaces.
     *
     * @private
     * @param {Meta.Window} win - Window to check
     * @param {Meta.Workspace} workspace - Target workspace
     * @param {boolean} isolate - Whether to apply isolation
     * @returns {boolean} True if window should be visible
     */
    _isWindowVisible(win, workspace, isolate) {
        if (win.is_skip_taskbar()) return false;

        if (win.window_type !== Meta.WindowType.NORMAL) return false;

        // Use native located_on_workspace for pinned/sticky support
        if (isolate && !win.located_on_workspace(workspace)) return false;

        // NEW: Ignore windows hidden by Classic App Switcher
        if (win._isHidden || win._isHideOperation) return false;

        return true;
    }

    /**
     * Get all minimized windows for a workspace.
     *
     * @private
     * @param {Meta.Workspace} workspace - Target workspace
     * @param {boolean} [isolate=true] - Whether to apply workspace isolation
     * @returns {Array<Meta.Window>} Array of minimized windows
     */
    _getMinimizedWindows(workspace, isolate = true) {
        // Use get_tab_list for true MRU (Most Recently Used) ordering
        // Index 0 is the most recently used window.
        const mruWindows = global.display.get_tab_list(
            Meta.TabList.NORMAL,
            null
        );

        return mruWindows
            .filter(win => {
                if (!win.minimized) return false;

                return this._isWindowVisible(win, workspace, isolate);
            })
            .reverse(); // Reverse so the MRU is processed last and pushed to the very front
    }

    /**
     * Find a window by ID in the global display.
     *
     * @private
     * @param {number} winId - Window ID to search for
     * @returns {Meta.Window|null} Window or null if not found
     */
    _findWindowById(winId) {
        return (
            global.display.list_all_windows().find(w => w.get_id() === winId) ??
            null
        );
    }

    // ─────────────────────────────────────────────────────────────────────────
    // ICON MANAGEMENT
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Add a minimized window icon to the Dash.
     *
     * Inserts before existing minimized icons to maintain newest-first order.
     *
     * @private
     * @param {Meta.Window} win - The minimized window
     */
    _addIcon(win) {
        const icon = new MinimizedWindowIcon(
            this._dash,
            win,
            this._dash.iconSize
        );

        icon.icon.setIconSize(this._dash.iconSize);

        // Find insertion point — before the shortcuts zone
        const shortcutActors = new Set(
            [
                this._separator,
                ...this._shortcutsManager.getShortcutActors(),
            ].filter(Boolean)
        );

        // Also include existing minimized icons so MRU order is preserved
        const existingIconActors = new Set(this._icons.values());

        const boxChildren = this._box.get_children();
        let insertIndex = boxChildren.length;

        for (let i = 0; i < boxChildren.length; i++) {
            if (
                existingIconActors.has(boxChildren[i]) ||
                shortcutActors.has(boxChildren[i])
            ) {
                insertIndex = i;
                break;
            }
        }

        this._box.insert_child_at_index(icon, insertIndex);
        this._icons.set(win.get_id(), icon);
        this._dash._hookUpLabel(icon, icon);

        // 1. UPDATE VISIBILITY CHECK FOR DASH PEEK
        // Since Dash Peek allows the Dash to be visible outside the overview,
        // we should just check if the Dash itself is visible rather than the overview.
        icon.show(this._dash.visible);

        // 2. ADD THE ENTRY ANIMATION
        // Set pivot point to the center (0.5, 0.5) so it scales from the middle outward
        icon.set_pivot_point(0.5, 0.5);
        icon.scale_x = 0;
        icon.scale_y = 0;
        icon.opacity = 0;

        icon.ease({
            scale_x: 1,
            scale_y: 1,
            opacity: 255,
            duration: 250,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });

        this._hookWindow(win);
    }

    /**
     * Remove a minimized window icon from the Dash.
     *
     * @private
     * @param {number} winId - Window ID
     */
    _removeIcon(winId) {
        const icon = this._icons.get(winId);
        if (!icon) return;
        icon.animateOutAndDestroy();
        this._icons.delete(winId);
    }

    /**
     * Update all icon sizes on Dash icon size change.
     *
     * @private
     */
    _onIconSizeChanged() {
        const size = this._dash.iconSize;

        // Update minimized window icons
        this._icons.forEach(icon => icon.setIconSize(size));

        // Update separator
        if (this._separator) this._separator.height = size;

        // Delegate shortcut icon sizing to DashShortcutsManager
        this._shortcutsManager.onIconSizeChanged(size);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // SEPARATOR MANAGEMENT
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Update separator visibility and position.
     *
     * Shows separator between custom icons and native running apps when:
     * - Custom items exist AND
     * - No non-favorite running apps are visible
     *
     * @private
     */
    _updateSeparator() {
        if (this._separatorLater) return;

        // Use the compositor's laters queue
        const laters = global.compositor.get_laters();
        this._separatorLater = laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._separatorLater = null;

            const hasNonDriveCustomItems =
                this._icons.size > 0 || this._shortcutsManager.hasShortcuts();

            const dashSeparatorShowing =
                !!this._dash._separator && this._dash._separator.visible;

            const hasFavorites =
                Object.keys(AppFavorites.getAppFavorites().getFavoriteMap())
                    .length > 0;

            const shouldShow =
                hasNonDriveCustomItems && !dashSeparatorShowing && hasFavorites;

            if (shouldShow) {
                if (!this._separator) {
                    this._separator = new St.Widget({
                        style_class: 'dash-separator',
                        y_align: Clutter.ActorAlign.CENTER,
                        height: this._dash.iconSize,
                    });
                    this._box.add_child(this._separator);
                }
                this._repositionSeparator();
            } else if (this._separator) {
                this._separator.destroy();
                this._separator = null;
            }

            return GLib.SOURCE_REMOVE;
        });
    }

    /**
     * Reposition separator below first custom icon.
     *
     * @private
     */
    _repositionSeparator() {
        if (!this._separator) return;

        // Build set of all custom icons we own
        const ownedActors = new Set([
            ...this._icons.values(),
            ...this._shortcutsManager.getShortcutActors(),
        ]);

        // Find first custom icon in box order (gives correct newest-first position)
        const firstCustom = this._box
            .get_children()
            .find(c => ownedActors.has(c));

        // Position separator below first custom icon
        if (firstCustom)
            this._box.set_child_below_sibling(this._separator, firstCustom);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // OVERVIEW OVERRIDE
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Override Workspace._isOverviewWindow to hide minimized windows.
     *
     * Minimized windows are already shown in the Dash and shouldn't
     * appear as clones in the overview.
     *
     * @private
     */
    _overrideOverview() {
        if (!Workspace.prototype._sharedOverviewFilters_mrPixel) {
            Workspace.prototype._sharedOverviewFilters_mrPixel = new Set();
            Workspace.prototype._originalIsOverviewWindow_mrPixel =
                Workspace.prototype._isOverviewWindow;

            const dispatcher = function (win) {
                const show =
                    Workspace.prototype._originalIsOverviewWindow_mrPixel.call(
                        this,
                        win
                    );
                if (!show) return false;

                for (const filter of this._sharedOverviewFilters_mrPixel) {
                    if (!filter.call(this, win)) return false;
                }
                return true;
            };

            Workspace.prototype._sharedOverviewDispatcher_mrPixel = dispatcher;
            Workspace.prototype._isOverviewWindow = dispatcher;
        }

        this._dashItOverviewFilter = function (win) {
            let metaWindow = win;
            if (win.get_meta_window) metaWindow = win.get_meta_window();
            if (metaWindow && metaWindow.minimized) return false;
            return true;
        };

        Workspace.prototype._sharedOverviewFilters_mrPixel.add(
            this._dashItOverviewFilter
        );

        for (const win of global.display.list_all_windows()) {
            if (win.minimized) this._syncOverviewWindow(win);
        }
    }

    _syncOverviewWindow(win) {
        if (!Main.overview.visible || Main.overview.closing) return;

        const display = Main.overview._overview.controls._workspacesDisplay;
        for (const view of display._workspacesViews) {
            const workspaces = view._workspacesView ?? view;
            for (const workspace of workspaces.get_children()) {
                if (!(workspace instanceof Workspace)) continue;
                if (win.minimized) {
                    if (workspace.containsMetaWindow(win))
                        workspace._doRemoveWindow(win);
                    continue;
                }

                const handlers = workspace._skipTaskbarSignals;
                const previous = handlers.get(win);
                workspace._doAddWindow(win);
                if (previous && previous !== handlers.get(win))
                    win.disconnect(previous);
            }
        }
    }

    /**
     * Restore original Workspace._isOverviewWindow.
     *
     * @private
     */
    _restoreOverview() {
        if (
            Workspace.prototype._sharedOverviewFilters_mrPixel &&
            this._dashItOverviewFilter
        ) {
            Workspace.prototype._sharedOverviewFilters_mrPixel.delete(
                this._dashItOverviewFilter
            );
            this._dashItOverviewFilter = null;
        }

        if (
            Workspace.prototype._sharedOverviewFilters_mrPixel?.size === 0 &&
            Workspace.prototype._originalIsOverviewWindow_mrPixel
        ) {
            GLib.idle_add(GLib.PRIORITY_LOW, () => {
                if (
                    Workspace.prototype._sharedOverviewFilters_mrPixel?.size ===
                        0 &&
                    Workspace.prototype._originalIsOverviewWindow_mrPixel &&
                    Workspace.prototype._isOverviewWindow ===
                        Workspace.prototype._sharedOverviewDispatcher_mrPixel
                ) {
                    Workspace.prototype._isOverviewWindow =
                        Workspace.prototype._originalIsOverviewWindow_mrPixel;
                    delete Workspace.prototype._sharedOverviewFilters_mrPixel;
                    delete Workspace.prototype
                        ._originalIsOverviewWindow_mrPixel;
                    delete Workspace.prototype
                        ._sharedOverviewDispatcher_mrPixel;
                }
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // WORKSPACE ISOLATION & FILTERING
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Patch the Dash to filter running apps by workspace.
     * Uses instance-shadowing to ensure only the Dash is affected,
     * preventing apps from appearing in the "Background Apps" menu.
     *
     * @private
     */
    _setupWorkspaceIsolation() {
        if (this._getRunningPatched) return;

        // 1. Capture the real AppSystem currently used by the Dash
        const realAppSystem =
            this._dash._appSystem || Shell.AppSystem.get_default();

        // 2. Shadow the reference ONLY on this specific Dash instance
        // This uses the real AppSystem as a prototype so signals still work,
        // but overrides get_running specifically for Dash's internal calls.
        this._dash._appSystem = {
            __proto__: realAppSystem,
            get_running: () => {
                const running = realAppSystem.get_running();
                const isolate =
                    this._settings?.get_boolean('isolate-running') ?? true;

                if (!isolate) return running;

                const workspace =
                    global.workspace_manager.get_active_workspace();
                return running.filter(app => {
                    const windows = app.get_windows();
                    // If an app has windows on the current workspace, show it.
                    // If it's a 'Favorite' app, Dash handles visibility separately,
                    // but this controls which 'running-only' icons appear.
                    return windows.some(
                        win => win.get_workspace() === workspace
                    );
                });
            },
        };

        this._getRunningPatched = true;
        this._refresh();
    }

    /**
     * Restore the original Dash state.
     *
     * @private
     */
    _restoreGetRunning() {
        if (!this._getRunningPatched) return;

        // Restore the Dash's internal reference to the real singleton
        this._dash._appSystem = Shell.AppSystem.get_default();

        this._getRunningPatched = false;
        this._dash._queueRedisplay();
    }

    // ─────────────────────────────────────────────────────────────────────────
    // REFRESH & SYNCHRONIZATION
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Refresh minimized window icons for current workspace.
     *
     * Adds new icons for minimized windows, removes icons for restored windows.
     * Updates separator position and shortcut ordering.
     *
     * @private
     */
    _refresh() {
        const isolate =
            this._settings?.get_boolean('isolate-minimized') ?? true;
        const workspace = global.workspace_manager.get_active_workspace();

        const minimized = this._getMinimizedWindows(workspace, isolate);
        const shouldHave = new Set(minimized.map(w => w.get_id()));

        // Remove icons for windows that are no longer minimized
        this._icons.forEach((icon, winId) => {
            if (!shouldHave.has(winId)) {
                icon.animateOutAndDestroy();
                this._icons.delete(winId);
            }
        });

        // Add icons for newly minimized windows
        minimized.forEach(win => {
            if (!this._icons.has(win.get_id())) this._addIcon(win);
        });

        this._dash?._queueRedisplay();
    }

    // ─────────────────────────────────────────────────────────────────────────
    // SIGNAL & EVENT HANDLING
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Setup global signals for workspace switches, window creation, etc.
     *
     * @private
     */
    _setupGlobalSignals() {
        // Hook new windows
        this._connectSignal(global.display, 'window-created', (_d, win) =>
            this._hookWindow(win)
        );

        // Primary separator triggers
        this._connectSignal(this._box, 'child-added', () =>
            this._updateSeparator()
        );

        this._connectSignal(this._box, 'child-removed', () =>
            this._updateSeparator()
        );
        
        // Update live in overview
        this._connectSignal(Main.overview, 'shown', () =>
            this._updateSeparator()
        );
        
        // Update when Dash Peek is enabled
        if (this._peekManager) {
            this._connectSignal(this._peekManager, 'showing', () =>
                this._updateSeparator()
            );
        }

        // Handle Dash icon size changes
        this._connectSignal(this._dash, 'icon-size-changed', () =>
            this._onIconSizeChanged()
        );

        // Handle workspace switches — only needed when isolation is active
        this._connectSignal(global.window_manager, 'switch-workspace', () => {
            if (
                this._settings?.get_boolean('isolate-minimized') ||
                this._settings?.get_boolean('isolate-running')
            )
                this._refresh();
        });

        // Connect settings changes
        if (this._settings) {
            this._connectSignal(
                this._settings,
                'changed::isolate-minimized',
                () => this._refresh()
            );
            this._connectSignal(
                this._settings,
                'changed::isolate-running',
                () => {
                    if (this._settings.get_boolean('isolate-running')) {
                        this._setupWorkspaceIsolation();
                    } else {
                        this._restoreGetRunning();
                    }
                }
            );
        }

        // Setup workspace isolation if enabled
        if (this._settings?.get_boolean('isolate-running')) {
            this._setupWorkspaceIsolation();
        }
    }

    /**
     * Helper to connect a signal and track it for cleanup.
     *
     * @private
     * @param {GObject.Object} obj - Object to connect signal on
     * @param {string} signal - Signal name
     * @param {Function} handler - Signal handler callback
     * @returns {number} Signal handler ID
     */
    _connectSignal(obj, signal, handler) {
        const id = obj.connect(signal, handler);
        this._signals.push({obj, id});
        return id;
    }

    /**
     * Hook all existing windows in the display.
     *
     * Called during initialization to setup signal handlers.
     *
     * @private
     */
    _hookExistingWindows() {
        global.display.list_all_windows().forEach(win => this._hookWindow(win));
    }

    /**
     * Setup signal handlers for a window.
     *
     * Monitors:
     * - minimize/unminimize state
     * - window destruction
     * - workspace changes
     * - title changes
     *
     * @private
     * @param {Meta.Window} win - Window to hook
     */
    _hookWindow(win) {
        const winId = win.get_id();
        if (this._windowSignals.has(winId)) return;

        const ids = [];
        this._windowSignals.set(winId, ids);

        // Monitor minimize/unminimize
        ids.push(
            win.connect('notify::minimized', () => {
                const workspace =
                    global.workspace_manager.get_active_workspace();
                const isolate =
                    this._settings?.get_boolean('isolate-minimized') ?? true;

                if (win.minimized) {
                    // Check visibility (factors in win._isHidden from App Switcher)
                    if (this._isWindowVisible(win, workspace, isolate)) {
                        // Add icon if window is now minimized and visible
                        if (!this._icons.has(winId)) {
                            this._addIcon(win);
                            this._dash?._queueRedisplay();
                        }
                    } else {
                        // CRITICAL FIX: If it is minimized but NO LONGER visible
                        // (e.g., hidden by the App Switcher), evict it from the Dash!
                        if (this._icons.has(winId)) {
                            this._removeIcon(winId);
                            this._dash?._queueRedisplay();
                        }
                    }
                } else {
                    // Remove icon when window is unminimized
                    this._removeIcon(winId);
                    this._dash?._queueRedisplay();
                }
                this._syncOverviewWindow(win);
            })
        );

        // Monitor window destruction
        ids.push(
            win.connect('unmanaged', () => {
                this._removeIcon(winId);
                this._dash?._queueRedisplay();

                // Explicitly disconnect signals to prevent leaks
                const storedIds = this._windowSignals.get(winId) || [];
                storedIds.forEach(id => win.disconnect(id));

                this._windowSignals.delete(winId);
            })
        );

        // Monitor workspace changes
        ids.push(
            win.connect('workspace-changed', () => {
                // Refresh to update both minimized window icon visibility
                this._refresh();
            })
        );

        // Monitor title changes
        ids.push(
            win.connect('notify::title', () => {
                const icon = this._icons.get(winId);
                if (icon) icon.updateLabel();
            })
        );
    }
}

/** @type {MinimizedWindowsManager|null} Global manager instance */
let _manager = null;

// ═══════════════════════════════════════════════════════════════════════════════
// MODULE EXPORTS
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Enable the extension.
 *
 * Called by GNOME Shell when extension is enabled.
 *
 * @param {Gio.Settings} settings - Extension settings
 */
export function enable(settings, peekManager = null) {
    if (_manager) return;
    _manager = new MinimizedWindowsManager(settings, peekManager);
}

/**
 * Disable the extension.
 *
 * Called by GNOME Shell when extension is disabled.
 * Cleans up all resources.
 */
export function disable() {
    if (!_manager) return;
    _manager.destroy();
    _manager = null;
}

