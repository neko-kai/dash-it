'use strict';

/**
 * dashShortcuts.js - Dash It!
 *
 * Opt-in shortcut modules for the GNOME Dash: folder, trash, and mounted volumes.
 * These are add-on extensions of the core minimise-to-dash feature and are
 * entirely independent — all three can be disabled without affecting
 * MinimizedWindowsManager in any way.
 *
 * Exports:
 *   DashShortcutIcon   — A DashItemContainer subclass for shortcut locations
 *   DashShortcutsManager — Owns all shortcut icons and their lifecycle
 *
 * @module dashShortcuts
 */

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Dash from 'resource:///org/gnome/shell/ui/dash.js';
import * as IconGrid from 'resource:///org/gnome/shell/ui/iconGrid.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Util from 'resource:///org/gnome/shell/misc/util.js';

// ═══════════════════════════════════════════════════════════════════════════════
// DASH SHORTCUT ICON
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * A Dash item container representing a shortcut to a location (folder, trash,
 * or mounted volume).
 *
 * Features:
 * - Click to open in default file manager
 * - Middle-click / Ctrl+click to open new file manager window
 * - Long-press or right-click for context menu
 * - Tooltip via Dash native label system
 *
 * @extends Dash.DashItemContainer
 */
export const DashShortcutIcon = GObject.registerClass(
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
    class DashShortcutContainer extends Dash.DashItemContainer {
        /**
         * Initialize a shortcut icon.
         *
         * @param {Dash.Dash} dash - The Dash instance
         * @param {string} labelText - Label to display
         * @param {string} iconName - Icon theme name
         * @param {number} iconSize - Initial icon size in pixels
         * @param {string} uri - The URI or path of the location to open (e.g., 'trash:///')
         */
        _init(dash, labelText, iconName, iconSize, uri) {
            super._init();

            /** @private @type {string} Label text */
            this._labelText = labelText;

            /** @private @type {string} Icon theme name */
            this._iconName = iconName;

            /** @private @type {string} Directory path */
            this._uri = uri;

            /** @private @type {St.Button} Primary interaction button */
            this._dashButton = new St.Button({
                style_class: 'overview-tile',
                reactive: true,
                button_mask: St.ButtonMask.ONE | St.ButtonMask.TWO,
                can_focus: true,
            });

            /**
             * @type {IconGrid.BaseIcon} The visual icon
             */
            this.icon = new IconGrid.BaseIcon(labelText, {
                setSizeManually: true,
                showLabel: false,
                createIcon: size => this._createIcon(size),
            });

            this.icon.y_align = Clutter.ActorAlign.CENTER;
            this.icon.setIconSize(iconSize);

            this._dashButton.child = this.icon;
            this._dashButton._delegate = this;

            this.setChild(this._dashButton);
            this.setLabelText(labelText);

            // Add long-press gesture
            const longPressGesture = new Clutter.LongPressGesture();
            longPressGesture.connect('recognize', () => this._popupMenu());
            this._dashButton.add_action(longPressGesture);

            // Add right-click gesture
            const rightClickGesture = new Clutter.ClickGesture({
                required_button: Clutter.BUTTON_SECONDARY,
                recognize_on_press: true,
            });
            rightClickGesture.connect('recognize', () => this._popupMenu());
            this._dashButton.add_action(rightClickGesture);

            // Handle primary clicks
            this._dashButton.connect('clicked', (btn, button) =>
                this._onClicked(button)
            );

            // Handle keyboard requests for the context menu (Shift+F10 or Menu key)
            this._dashButton.connect(
                'popup-menu',
                this._onKeyboardPopupMenu.bind(this)
            );

            /** @private @type {PopupMenu.PopupMenu|null} Context menu */
            this._menu = null;

            /** @private @type {PopupMenu.PopupMenuManager} Menu lifecycle manager */
            this._menuManager = new PopupMenu.PopupMenuManager(this);

            /** @private @type {Array} Context menu items */
            this._menuItems = [];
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
         * Create the visual icon.
         *
         * @private
         * @param {number} size - Desired icon size in pixels
         * @returns {St.Icon} The icon actor
         */
        _createIcon(size) {
            this._iconActor = new St.Icon({
                icon_size: size,
                track_hover: true,
            });
            if (this._iconName) this._iconActor.icon_name = this._iconName;
            return this._iconActor;
        }

        /**
         * Update the icon theme name.
         *
         * @param {string} iconName - New icon theme name
         */
        updateIcon(iconName) {
            this._iconName = iconName;
            if (this._iconActor) this._iconActor.icon_name = iconName;
        }

        /**
         * Update icon size.
         *
         * @param {number} size - New size in pixels
         */
        setIconSize(size) {
            this.icon.setIconSize(size);
        }

        /**
         * Set forced highlight state.
         *
         * @param {boolean} highlighted - Whether to highlight
         */
        setForcedHighlight(highlighted) {
            this._forcedHighlight = highlighted;
            this.child.set({
                track_hover: !highlighted,
                hover: highlighted,
            });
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
         * Set context menu items.
         *
         * Menu items format: Array of {label, action, sensitive} objects or null for separator
         *
         * @param {Array} items - Menu item specifications
         */
        setContextMenuItems(items) {
            this._menuItems = items;
        }

        /**
         * Display the context menu.
         *
         * @private
         * @returns {boolean} False to stop event propagation
         */
        _popupMenu() {
            if (!this._menuItems?.length) return;

            this.setForcedHighlight(true);
            this.label?.hide();

            if (!this._menu) {
                this._menu = new PopupMenu.PopupMenu(this, 0.5, St.Side.BOTTOM);

                this._menu.actor.add_style_class_name('shortcut-menu');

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

            // Rebuild menu items fresh
            this._menu.removeAll();

            this._menuItems.forEach(item => {
                if (item === null) {
                    this._menu.addMenuItem(
                        new PopupMenu.PopupSeparatorMenuItem()
                    );
                } else {
                    const menuItem = new PopupMenu.PopupMenuItem(item.label);
                    menuItem.sensitive = item.sensitive !== false;
                    menuItem.connect('activate', () => item.action());
                    this._menu.addMenuItem(menuItem);
                }
            });

            this.emit('menu-state-changed', true);
            this._menu.open(BoxPointer.PopupAnimation.FULL);
            this.emit('sync-tooltip');

            return false;
        }

        /**
         * Handle menu closing.
         *
         * @private
         */
        _onMenuPoppedDown() {
            this.setForcedHighlight(false);
            this.emit('menu-state-changed', false);
        }

        // ─────────────────────────────────────────────────────────────────────
        // Click Handling
        // ─────────────────────────────────────────────────────────────────────

        /**
         * Handle click events with modifier detection.
         *
         * - Middle click: Launch new window and hide overview
         * - Ctrl + Click / Ctrl + Middle click: Launch new window and stay in overview
         * - Normal click: Open location in default file manager and hide overview
         *
         * @private
         * @param {number} button - Clutter button code
         */
        _onClicked(button) {
            const event = Clutter.get_current_event();
            const modifiers = event ? event.get_state() : 0;

            const isMiddleButton = button && button === Clutter.BUTTON_MIDDLE;
            const isCtrlPressed =
                (modifiers & Clutter.ModifierType.CONTROL_MASK) !== 0;

            if (isCtrlPressed || isMiddleButton) {
                this.animateLaunch();

                const defaultApp = Gio.AppInfo.get_default_for_type(
                    'inode/directory',
                    false
                );
                const executable = defaultApp
                    ? defaultApp.get_executable()
                    : 'nautilus';

                const command = [executable, '--new-window'];
                if (this._uri) command.push(this._uri);

                try {
                    Util.spawn(command);
                } catch (e) {
                    console.error(
                        `Dash It! Failed to launch ${executable}: ${e.message}`
                    );
                    if (this._uri) {
                        Gio.AppInfo.launch_default_for_uri_async(
                            this._uri,
                            null,
                            null,
                            null
                        );
                    }
                }

                if (!isCtrlPressed) Main.overview.hide();
            } else {
                if (this._uri) {
                    Gio.AppInfo.launch_default_for_uri_async(
                        this._uri,
                        null,
                        null,
                        null
                    );
                }
                Main.overview.hide();
            }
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
    }
);

// ═══════════════════════════════════════════════════════════════════════════════
// DASH SHORTCUTS MANAGER
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Manages all opt-in shortcut icons in the Dash: folder, trash, and volumes.
 *
 * Owned entirely by MinimizedWindowsManager, which passes the Dash, box, and
 * settings references in. Handles its own signal connections and cleanup.
 *
 * Public API used by MinimizedWindowsManager:
 *   onIconSizeChanged(size) — propagate icon size changes to shortcut icons
 *   hasShortcuts()          — true if folder or trash icon is active
 *   getShortcutActors()     — all shortcut actors (for separator positioning)
 *
 * @class
 */
export class DashShortcutsManager {
    /**
     * @param {Dash.Dash} dash - The Dash instance
     * @param {St.BoxLayout} box - The Dash box layout
     * @param {Gio.Settings} settings - Extension settings
     */
    constructor(dash, box, settings) {
        /** @private @type {Dash.Dash} */
        this._dash = dash;

        /** @private @type {St.BoxLayout} */
        this._box = box;

        /** @private @type {Gio.Settings} */
        this._settings = settings;

        /** @private @type {Array} Signal connection tracking */
        this._signals = [];

        /** @private @type {DashShortcutIcon|null} Folder shortcut icon */
        this._folderIcon = null;

        /** @private @type {DashShortcutIcon|null} Trash shortcut icon */
        this._trashIcon = null;

        /** @private @type {Gio.FileMonitor|null} Trash directory monitor */
        this._trashFileMonitor = null;

        /** @private @type {number|null} Trash monitor signal ID */
        this._trashChangedId = null;

        /** @private @type {Map<string, DashShortcutIcon>} URI -> Volume icon map */
        this._volumeIcons = new Map();

        /** @private @type {Gio.VolumeMonitor|null} Volume monitor instance */
        this._volumeMonitor = null;

        /** @private @type {St.Widget|null} Separator between shortcuts and volumes */
        this._volumeSeparator = null;

        try {
            this._setup();
        } catch (error) {
            this.destroy();
            throw error;
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // PUBLIC API
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Propagate a Dash icon size change to all shortcut icons.
     *
     * @param {number} size - New icon size in pixels
     */
    onIconSizeChanged(size) {
        if (this._folderIcon) this._folderIcon.setIconSize(size);
        if (this._trashIcon) this._trashIcon.setIconSize(size);
        if (this._volumeSeparator) this._volumeSeparator.height = size;
        this._volumeIcons.forEach(icon => {
            icon.setIconSize(size);
            icon._overrideIconGicon?.(size);
        });
    }

    /**
     * Whether any non-volume shortcut icons are currently active.
     *
     * Used by MinimizedWindowsManager to determine separator visibility.
     *
     * @returns {boolean}
     */
    hasShortcuts() {
        return !!this._folderIcon || !!this._trashIcon;
    }

    /**
     * All active shortcut actors (folder, trash, volumes).
     *
     * Used by MinimizedWindowsManager._repositionSeparator() to build
     * the owned-actor set for separator placement.
     *
     * @returns {Array<DashShortcutIcon>}
     */
    getShortcutActors() {
        return [
            this._folderIcon,
            this._trashIcon,
            ...this._volumeIcons.values(),
        ].filter(Boolean);
    }

    /**
     * Destroy all shortcut icons and disconnect all signals.
     */
    destroy() {
        this._signals.forEach(({obj, id}) => obj.disconnect(id));
        this._signals = [];

        this._removeFolder();
        this._removeTrash();
        this._teardownVolumes();

        this._dash = null;
        this._box = null;
        this._settings = null;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // SETUP
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Initialise shortcut icons and connect to settings changes.
     *
     * @private
     */
    _setup() {
        if (this._settings?.get_boolean('show-folder')) this._addFolder();
        if (this._settings?.get_boolean('show-trash')) this._addTrash();
        if (this._settings?.get_boolean('show-volumes')) this._setupVolumes();
        this._reorderShortcuts();

        if (!this._settings) return;

        this._connectSignal(this._settings, 'changed::show-folder', () => {
            if (this._settings.get_boolean('show-folder')) this._addFolder();
            else this._removeFolder();
            this._reorderShortcuts();
        });

        this._connectSignal(this._settings, 'changed::folder-path', () => {
            if (this._settings.get_boolean('show-folder')) {
                this._removeFolder();
                this._addFolder();
                this._reorderShortcuts();
            }
        });

        this._connectSignal(this._settings, 'changed::show-trash', () => {
            if (this._settings.get_boolean('show-trash')) this._addTrash();
            else this._removeTrash();
            this._reorderShortcuts();
        });

        this._connectSignal(this._settings, 'changed::show-volumes', () => {
            if (this._settings.get_boolean('show-volumes'))
                this._setupVolumes();
            else this._teardownVolumes();
            this._reorderShortcuts();
        });
    }

    /**
     * Connect a signal and track it for cleanup.
     *
     * @private
     * @param {GObject.Object} obj
     * @param {string} signal
     * @param {Function} handler
     * @returns {number} Signal handler ID
     */
    _connectSignal(obj, signal, handler) {
        const id = obj.connect(signal, handler);
        this._signals.push({obj, id});
        return id;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // SHORTCUT ORDERING
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Reorder shortcut icons to maintain consistent positioning.
     *
     * Order: folder, trash, volume-separator, volumes (newest first)
     *
     * @private
     */
    _reorderShortcuts() {
        const orderedShortcuts = [
            this._folderIcon,
            this._trashIcon,
            this._volumeSeparator,
            ...Array.from(this._volumeIcons.values()).reverse(),
        ].filter(icon => icon?.get_parent?.() === this._box);

        for (let i = orderedShortcuts.length - 1; i >= 0; i--) {
            const icon = orderedShortcuts[i];
            const next = orderedShortcuts[i + 1];
            if (next) this._box.set_child_below_sibling(icon, next);
            else this._box.set_child_at_index(icon, -1);
        }

        // Ensure the Dash recalculates its layout after any module change
        this._dash?._queueRedisplay();
    }

    // ─────────────────────────────────────────────────────────────────────────
    // FOLDER MODULE
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Add folder shortcut icon.
     *
     * Path read from settings, defaults to home directory.
     *
     * @private
     */
    _addFolder() {
        if (this._folderIcon) return;

        const savedPath = this._settings?.get_string('folder-path') ?? '';
        const homePath = GLib.get_home_dir();
        const folderPath = savedPath !== '' ? savedPath : homePath;

        const folderName =
            folderPath === homePath
                ? _('Home')
                : (folderPath.split('/').filter(Boolean).pop() ?? 'Home');
        const folderUri = Gio.File.new_for_path(folderPath).get_uri();

        const xdgIconMap = {
            [homePath]: 'user-home',
            [GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DESKTOP)]:
                'user-desktop',
            [GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOCUMENTS)]:
                'folder-documents',
            [GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD)]:
                'folder-download',
            [GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_MUSIC)]:
                'folder-music',
            [GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES)]:
                'folder-pictures',
            [GLib.get_user_special_dir(
                GLib.UserDirectory.DIRECTORY_PUBLIC_SHARE
            )]: 'folder-publicshare',
            [GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_VIDEOS)]:
                'folder-videos',
        };

        if ('DIRECTORY_PROJECTS' in GLib.UserDirectory) {
            const projectsPath = GLib.get_user_special_dir(
                GLib.UserDirectory.DIRECTORY_PROJECTS
            );
            if (projectsPath) xdgIconMap[projectsPath] = 'folder-projects';
        }

        const folderIcon = xdgIconMap[folderPath] ?? 'folder';

        this._folderIcon = new DashShortcutIcon(
            this._dash,
            folderName,
            folderIcon,
            this._dash.iconSize,
            folderUri
        );

        this._box.add_child(this._folderIcon);
        this._dash._hookUpLabel(this._folderIcon, this._folderIcon);
        this._folderIcon.icon.setIconSize(this._dash.iconSize);
        this._folderIcon.show(false);

        this._folderIcon.setContextMenuItems([
            {
                label: _('New Window'),
                action: () => {
                    const defaultApp = Gio.AppInfo.get_default_for_type(
                        'inode/directory',
                        false
                    );
                    const executable = defaultApp
                        ? defaultApp.get_executable()
                        : 'nautilus';

                    try {
                        Util.spawn([executable, '--new-window', folderUri]);
                    } catch (e) {
                        console.error(
                            `Dash It! Failed to launch ${executable}: ${e.message}`
                        );
                        Gio.AppInfo.launch_default_for_uri_async(
                            folderUri,
                            null,
                            null,
                            null
                        );
                    }
                    Main.overview.hide();
                },
            },
            null,
            {
                label: _('Unpin'),
                action: () => {
                    this._settings?.set_string('folder-path', '');
                    this._settings?.set_boolean('show-folder', false);
                    Main.notify(
                        _('%s has been unpinned from the dash.').format(
                            folderName
                        )
                    );
                },
            },
        ]);
    }

    /**
     * Remove folder shortcut icon.
     *
     * @private
     */
    _removeFolder() {
        if (!this._folderIcon) return;
        this._box.remove_child(this._folderIcon);
        this._folderIcon.destroy();
        this._folderIcon = null;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // TRASH MODULE
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Add trash shortcut icon.
     *
     * Monitors trash contents for icon and menu updates.
     *
     * @private
     */
    _addTrash() {
        if (this._trashIcon) return;

        const trashFile = Gio.File.new_for_uri('trash:///');
        try {
            this._trashFileMonitor = trashFile.monitor_directory(
                Gio.FileMonitorFlags.NONE,
                null
            );
        } catch (error) {
            if (
                error instanceof GLib.Error &&
                error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_SUPPORTED)
            ) {
                console.warn(`Dash It! Trash shortcut unavailable: ${error.message}`);
                return;
            }
            throw error;
        }

        // Initialise with the empty icon — _updateTrashMenu() sets the real state
        this._trashIcon = new DashShortcutIcon(
            this._dash,
            _('Trash'),
            'user-trash',
            this._dash.iconSize,
            'trash:///'
        );

        this._box.add_child(this._trashIcon);
        this._dash._hookUpLabel(this._trashIcon, this._trashIcon);
        this._trashIcon.icon.setIconSize(this._dash.iconSize);
        this._trashIcon.show(false);

        // Single handler drives both the icon and menu from one query
        this._trashChangedId = this._trashFileMonitor.connect('changed', () =>
            this._updateTrashMenu()
        );

        // Set real initial state (icon + menu) in one query
        this._updateTrashMenu();
    }

    /**
     * Remove trash shortcut icon.
     *
     * @private
     */
    _removeTrash() {
        if (this._trashFileMonitor) {
            if (this._trashChangedId)
                this._trashFileMonitor.disconnect(this._trashChangedId);
            this._trashFileMonitor.cancel();
            this._trashFileMonitor = null;
            this._trashChangedId = null;
        }

        if (!this._trashIcon) return;
        this._box.remove_child(this._trashIcon);
        this._trashIcon.destroy();
        this._trashIcon = null;
    }

    /**
     * Sync the trash icon and context menu from a single query_info call.
     *
     * Updates both the icon state (full/empty) and the menu item sensitivity
     * from one I/O round-trip. Called on init and on every file-monitor event.
     *
     * @private
     */
    _updateTrashMenu() {
        if (!this._trashIcon) return;

        let hasItems = false;
        try {
            const info = Gio.File.new_for_uri('trash:///').query_info(
                'trash::item-count',
                Gio.FileQueryInfoFlags.NONE,
                null
            );
            hasItems = info.get_attribute_uint32('trash::item-count') > 0;
        } catch {
            /* fall through — hasItems stays false */
        }

        this._trashIcon.updateIcon(hasItems ? 'user-trash-full' : 'user-trash');

        this._trashIcon.setContextMenuItems([
            {
                label: _('New Window'),
                action: () => {
                    const defaultApp = Gio.AppInfo.get_default_for_type(
                        'inode/directory',
                        false
                    );
                    const executable = defaultApp
                        ? defaultApp.get_executable()
                        : 'nautilus';

                    try {
                        Util.spawn([executable, '--new-window', 'trash:///']);
                    } catch (e) {
                        console.error(
                            `Dash It! Failed to launch ${executable}: ${e.message}`
                        );
                        Gio.AppInfo.launch_default_for_uri_async(
                            'trash:///',
                            null,
                            null,
                            null
                        );
                    }
                    Main.overview.hide();
                },
            },
            null,
            {
                label: _('Empty Trash'),
                sensitive: hasItems,
                action: () => {
                    try {
                        new Gio.Subprocess({
                            argv: ['gio', 'trash', '--empty'],
                            flags: Gio.SubprocessFlags.NONE,
                        }).init(null);
                        this._playTrashSound();
                    } catch (e) {
                        console.error(
                            `Dash It! Failed to empty trash: ${e.message}`
                        );
                    }
                },
            },
        ]);
    }

    /**
     * Play trash emptied sound effect.
     *
     * @private
     */
    _playTrashSound() {
        try {
            const player = global.display.get_sound_player();
            player.play_from_theme('trash-empty', 'Empty Trash', null);
        } catch {
            console.log('Dash It! Could not play trash sound');
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // VOLUMES MODULE
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Setup volume/drive monitoring and add existing mounts.
     *
     * @private
     */
    _setupVolumes() {
        if (this._volumeMonitor) return;

        this._volumeMonitor = Gio.VolumeMonitor.get();

        this._volumeMonitor.get_mounts().forEach(mount => {
            this._addVolumeIcon(mount);
        });

        this._connectSignal(
            this._volumeMonitor,
            'mount-added',
            (_monitor, mount) => this._addVolumeIcon(mount)
        );

        this._connectSignal(
            this._volumeMonitor,
            'mount-removed',
            (_monitor, mount) => this._removeVolumeIcon(mount)
        );
    }

    /**
     * Clean up volume monitoring and remove all volume icons.
     *
     * @private
     */
    _teardownVolumes() {
        if (!this._volumeMonitor) return;

        this._signals = this._signals.filter(({obj, id}) => {
            if (obj !== this._volumeMonitor) return true;
            obj.disconnect(id);
            return false;
        });

        if (this._volumeSeparator) {
            this._volumeSeparator.destroy();
            this._volumeSeparator = null;
        }

        this._volumeIcons.forEach(icon => {
            if (this._box && !icon.is_destroyed?.())
                this._box.remove_child(icon);
            icon.destroy();
        });
        this._volumeIcons.clear();

        this._volumeMonitor = null;
    }

    /**
     * Update volume separator visibility.
     *
     * Shows separator if volumes are present, hides otherwise.
     *
     * @private
     */
    _updateVolumeSeparator() {
        const hasVolumes = this._volumeIcons.size > 0;

        if (hasVolumes && !this._volumeSeparator) {
            this._volumeSeparator = new St.Widget({
                style_class: 'dash-separator',
                y_align: Clutter.ActorAlign.CENTER,
                height: this._dash.iconSize,
            });
            this._box.add_child(this._volumeSeparator);
            const firstVolume = this._volumeIcons.values().next().value;
            if (firstVolume)
                this._box.set_child_below_sibling(
                    this._volumeSeparator,
                    firstVolume
                );
        } else if (!hasVolumes && this._volumeSeparator) {
            this._volumeSeparator.destroy();
            this._volumeSeparator = null;
        }

        if (this._volumeSeparator)
            this._volumeSeparator.height = this._dash.iconSize;
    }

    /**
     * Add a volume/drive icon to the Dash.
     *
     * Only adds if the volume can be ejected or unmounted.
     *
     * @private
     * @param {Gio.Mount} mount - The mounted volume
     */
    _addVolumeIcon(mount) {
        const volume = mount.get_volume();

        if (volume) {
            if (!volume.can_eject() && !mount.can_unmount()) return;
        } else if (!mount.can_unmount()) {
            return;
        }

        const uri = mount.get_root().get_uri();
        if (this._volumeIcons.has(uri)) return;

        // Prioritize Volume icon for "Device" style (Optical, USB, etc.)
        // Fall back to Mount icon for "Place" style (SMB, SFTP)
        const gicon = volume ? volume.get_icon() : mount.get_icon();
        const name = mount.get_name();

        const icon = new DashShortcutIcon(
            this._dash,
            name,
            null,
            this._dash.iconSize,
            uri
        );

        icon._mountGicon = gicon;
        icon._overrideIconGicon = size => {
            if (icon._iconActor && icon._mountGicon) {
                icon._iconActor.gicon = icon._mountGicon;
                icon._iconActor.icon_size = size;
            }
        };

        // Insert before existing volumes to maintain recency order
        const boxChildren = this._box.get_children();
        const existingVolumeActors = new Set(this._volumeIcons.values());

        let insertIndex = boxChildren.length;
        for (let i = 0; i < boxChildren.length; i++) {
            if (existingVolumeActors.has(boxChildren[i])) {
                insertIndex = i;
                break;
            }
        }

        this._box.insert_child_at_index(icon, insertIndex);
        this._volumeIcons.set(uri, icon);
        this._dash._hookUpLabel(icon, icon);

        icon.icon.setIconSize(this._dash.iconSize);
        icon._overrideIconGicon(this._dash.iconSize);
        icon.show(false);

        icon.setContextMenuItems([
            {
                label: _('New Window'),
                action: () => {
                    const defaultApp = Gio.AppInfo.get_default_for_type(
                        'inode/directory',
                        false
                    );
                    const executable = defaultApp
                        ? defaultApp.get_executable()
                        : 'nautilus';

                    try {
                        Util.spawn([executable, '--new-window', uri]);
                    } catch (e) {
                        console.error(
                            `Dash It! Failed to launch ${executable}: ${e.message}`
                        );
                        Gio.AppInfo.launch_default_for_uri_async(
                            uri,
                            null,
                            null,
                            null
                        );
                    }
                    Main.overview.hide();
                },
            },
            null,
            {
                label: mount.can_eject() ? _('Eject') : _('Unmount'),
                action: () => {
                    const isEjectAction = mount.can_eject();

                    const callback = (_mount, result) => {
                        try {
                            if (isEjectAction)
                                mount.eject_with_operation_finish(result);
                            else mount.unmount_with_operation_finish(result);

                            Main.notify(
                                isEjectAction
                                    ? _('Drive successfully ejected.')
                                    : _('Drive successfully unmounted.')
                            );
                        } catch (e) {
                            Main.notify(
                                isEjectAction
                                    ? _('Failed to eject drive.')
                                    : _('Failed to unmount drive.')
                            );
                            console.error(`Dash It! Error: ${e.message}`);
                        }
                    };

                    if (isEjectAction) {
                        mount.eject_with_operation(
                            Gio.MountUnmountFlags.NONE,
                            null,
                            null,
                            callback
                        );
                    } else if (mount.can_unmount()) {
                        mount.unmount_with_operation(
                            Gio.MountUnmountFlags.NONE,
                            null,
                            null,
                            callback
                        );
                    }
                },
            },
        ]);

        this._updateVolumeSeparator();
        this._dash?._queueRedisplay();
    }

    /**
     * Remove a volume icon from the Dash.
     *
     * @private
     * @param {Gio.Mount} mount - The unmounted volume
     */
    _removeVolumeIcon(mount) {
        const uri = mount.get_root().get_uri();
        const icon = this._volumeIcons.get(uri);
        if (!icon) return;

        if (this._box && !icon.is_destroyed?.()) this._box.remove_child(icon);
        icon.destroy();
        this._volumeIcons.delete(uri);
        this._updateVolumeSeparator();
        this._dash?._queueRedisplay();
    }
}

