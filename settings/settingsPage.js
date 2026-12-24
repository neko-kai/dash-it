'use strict';

/**
 * @fileoverview Settings Page for Dash It! preferences.
 *
 * Provides feature toggles for shortcuts and workspace isolation.
 *
 * @module settingsPage
 */

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk';

import {gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

/**
 * Main preferences page for Dash It!
 * Extends Adw.PreferencesPage with three groups:
 * - Shortcuts: folder, trash and drive toggles
 * - Multitasking: workspace isolation toggles
 * - Info: contextual help card
 *
 * @extends Adw.PreferencesPage
 */
export class SettingsPage extends Adw.PreferencesPage {
    static {
        GObject.registerClass(
            {
                GTypeName: 'DashItSettingsPage',
            },
            this
        );
    }

    /**
     * @param {Gio.Settings} settings - Extension GSettings instance
     * @param {Adw.PreferencesWindow} window - Parent preferences window
     */
    constructor(settings, window) {
        super({
            title: _('Settings'),
            icon_name: 'settings-symbolic',
            name: 'SettingsPage',
        });

        this._settings = settings;
        this._window = window;

        this._buildPositionGroup();
        this._buildShortcutsGroup();
        this._buildDashPeekGroup();
        this._buildIsolationGroup();
        this._buildInfoGroup();
    }

    _buildPositionGroup() {
        const group = new Adw.PreferencesGroup();
        const row = new Adw.ComboRow({
            title: _('Dash Position'),
            subtitle: _('Overview and desktop overlay'),
            model: Gtk.StringList.new([_('Bottom'), _('Left'), _('Right')]),
            selected: this._settings.get_enum('dash-position'),
        });
        row.connect('notify::selected', () => {
            if (row.selected !== this._settings.get_enum('dash-position'))
                this._settings.set_enum('dash-position', row.selected);
        });
        this._settings.connect('changed::dash-position', () => {
            row.selected = this._settings.get_enum('dash-position');
        });
        this._settings.bind_writable('dash-position', row, 'sensitive', false);
        group.add(row);
        this.add(group);
    }

    /**
     * Builds the Dash shortcuts group.
     * Contains toggles for folder, trash and drives shortcuts.
     *
     * @private
     */
    _buildShortcutsGroup() {
        const shortcutsGroup = new Adw.PreferencesGroup({
            title: _('Extras'),
            description: _('Quick access shortcuts'),
        });

        // ── Folder shortcut ───────────────────────────────────────────────────

        const folderRow = new Adw.ActionRow({
            title: _('Show Folder'),
            subtitle: _('Add a user directory'),
        });

        folderRow.add_prefix(
            new Gtk.Image({
                icon_name: 'file-cabinet-symbolic',
                valign: Gtk.Align.CENTER,
            })
        );

        // Stateful action group for radio-style folder selection.
        // Uses GMenuModel + Gio.SimpleAction so GTK handles the radio
        const actionGroup = new Gio.SimpleActionGroup();

        const currentFolderPath =
            this._settings.get_string('folder-path') || GLib.get_home_dir();

        const folderAction = new Gio.SimpleAction({
            name: 'select-folder',
            parameter_type: GLib.VariantType.new('s'),
            state: new GLib.Variant('s', currentFolderPath),
        });

        folderAction.connect('activate', (action, parameter) => {
            const chosenPath = parameter.get_string()[0];
            this._settings.set_string('folder-path', chosenPath);
            action.set_state(parameter);
        });

        actionGroup.add_action(folderAction);

        // Keep action state in sync if settings change externally
        this._settings.connect('changed::folder-path', () => {
            const path =
                this._settings.get_string('folder-path') || GLib.get_home_dir();
            folderAction.set_state(new GLib.Variant('s', path));
        });

        this.insert_action_group('prefs', actionGroup);

        // Menu button — icon updates to reflect the currently selected folder
        const folderButton = new Gtk.MenuButton({
            icon_name: 'folder-symbolic',
            tooltip_text: _('Choose Folder'),
            valign: Gtk.Align.CENTER,
        });

        const updateFolderButtonIcon = () => {
            const currentPath = this._settings.get_string('folder-path');

            const xdgSymbolicMap = {
                [GLib.get_user_special_dir(
                    GLib.UserDirectory.DIRECTORY_DESKTOP
                )]: 'user-desktop-symbolic',
                [GLib.get_user_special_dir(
                    GLib.UserDirectory.DIRECTORY_DOCUMENTS
                )]: 'folder-documents-symbolic',
                [GLib.get_user_special_dir(
                    GLib.UserDirectory.DIRECTORY_DOWNLOAD
                )]: 'folder-download-symbolic',
                [GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_MUSIC)]:
                    'folder-music-symbolic',
                [GLib.get_user_special_dir(
                    GLib.UserDirectory.DIRECTORY_PICTURES
                )]: 'folder-pictures-symbolic',
                // Projects Directory Support
                ...('DIRECTORY_PROJECTS' in GLib.UserDirectory && {
                    [GLib.get_user_special_dir(
                        GLib.UserDirectory.DIRECTORY_PROJECTS
                    )]: 'folder-projects-symbolic',
                }),
                [GLib.get_user_special_dir(
                    GLib.UserDirectory.DIRECTORY_PUBLIC_SHARE
                )]: 'folder-publicshare-symbolic',
                [GLib.get_user_special_dir(
                    GLib.UserDirectory.DIRECTORY_VIDEOS
                )]: 'folder-videos-symbolic',
                [GLib.get_home_dir()]: 'user-home-symbolic',
            };

            // Empty string = Home default — show user-home-symbolic
            folderButton.icon_name =
                xdgSymbolicMap[currentPath] ??
                (currentPath === '' ? 'user-home-symbolic' : 'folder-symbolic');
        };

        updateFolderButtonIcon();
        this._settings.connect('changed::folder-path', () =>
            updateFolderButtonIcon()
        );

        // Build the GMenuModel — radio items handled natively by GTK
        const menuModel = new Gio.Menu();

        const xdgFolders = [
            {
                label: _('Desktop'),
                path: GLib.get_user_special_dir(
                    GLib.UserDirectory.DIRECTORY_DESKTOP
                ),
            },
            {
                label: _('Documents'),
                path: GLib.get_user_special_dir(
                    GLib.UserDirectory.DIRECTORY_DOCUMENTS
                ),
            },
            {
                label: _('Downloads'),
                path: GLib.get_user_special_dir(
                    GLib.UserDirectory.DIRECTORY_DOWNLOAD
                ),
            },
            {
                label: _('Music'),
                path: GLib.get_user_special_dir(
                    GLib.UserDirectory.DIRECTORY_MUSIC
                ),
            },
            {
                label: _('Pictures'),
                path: GLib.get_user_special_dir(
                    GLib.UserDirectory.DIRECTORY_PICTURES
                ),
            },
            {
                label: _('Public'),
                path: GLib.get_user_special_dir(
                    GLib.UserDirectory.DIRECTORY_PUBLIC_SHARE
                ),
            },
            {
                label: _('Videos'),
                path: GLib.get_user_special_dir(
                    GLib.UserDirectory.DIRECTORY_VIDEOS
                ),
            },
        ];

        // Safely check and add Projects if supported, inserted alphabetically
        if ('DIRECTORY_PROJECTS' in GLib.UserDirectory) {
            const projectsPath = GLib.get_user_special_dir(
                GLib.UserDirectory.DIRECTORY_PROJECTS
            );
            if (projectsPath) {
                xdgFolders.splice(5, 0, {
                    label: _('Projects'),
                    path: projectsPath,
                });
            }
        }

        const finalFolders = xdgFolders.filter(f => f.path !== null);

        finalFolders.forEach(folder => {
            const menuItem = new Gio.MenuItem();
            menuItem.set_label(folder.label);
            menuItem.set_action_and_target_value(
                'prefs.select-folder',
                new GLib.Variant('s', folder.path)
            );
            menuModel.append_item(menuItem);
        });

        folderButton.set_popover(Gtk.PopoverMenu.new_from_model(menuModel));

        const folderSwitch = new Gtk.Switch({valign: Gtk.Align.CENTER});
        this._settings.bind(
            'show-folder',
            folderSwitch,
            'active',
            Gio.SettingsBindFlags.DEFAULT
        );
        this._settings.bind(
            'show-folder',
            folderButton,
            'sensitive',
            Gio.SettingsBindFlags.GET
        );

        folderRow.activatable_widget = folderSwitch;
        folderRow.add_suffix(folderButton);
        folderRow.add_suffix(folderSwitch);
        shortcutsGroup.add(folderRow);

        // ── Trash shortcut ────────────────────────────────────────────────────

        const trashRow = new Adw.SwitchRow({
            title: _('Show Trash'),
            subtitle: _('Manage deleted items'),
        });
        this._settings.bind(
            'show-trash',
            trashRow,
            'active',
            Gio.SettingsBindFlags.DEFAULT
        );
        shortcutsGroup.add(trashRow);

        trashRow.add_prefix(
            new Gtk.Image({
                icon_name: 'user-trash-symbolic',
                valign: Gtk.Align.CENTER,
            })
        );

        // ── Drives shortcut ───────────────────────────────────────────────────

        const volumesRow = new Adw.SwitchRow({
            title: _('Show Drives'),
            subtitle: _('Include removable and network drives'),
        });
        this._settings.bind(
            'show-volumes',
            volumesRow,
            'active',
            Gio.SettingsBindFlags.DEFAULT
        );
        shortcutsGroup.add(volumesRow);

        volumesRow.add_prefix(
            new Gtk.Image({
                icon_name: 'drive-harddisk-symbolic',
                valign: Gtk.Align.CENTER,
            })
        );

        this.add(shortcutsGroup);
    }

    /**
     * Builds the Dash Peek group.
     * Provides a toggle to relocate the Dash to the desktop, with an
     * optional autohide mode. Autohide row is only sensitive when Dash
     * Peek is enabled.
     *
     * @private
     */
    _buildDashPeekGroup() {
        const peekGroup = new Adw.PreferencesGroup({
            title: _('Peek'),
            description: _('Show on the desktop'),
        });

        // ── Show on Desktop ───────────────────────────────────────────────────

        const peekEnabledRow = new Adw.SwitchRow({
            title: _('Enable Overlay'),
            subtitle: _('Push against the selected screen edge to toggle the Dash'),
        });
        this._settings.bind(
            'peek-enabled',
            peekEnabledRow,
            'active',
            Gio.SettingsBindFlags.DEFAULT
        );

        peekEnabledRow.add_prefix(
            new Gtk.Image({
                icon_name: 'dock-bottom-symbolic',
                valign: Gtk.Align.CENTER,
            })
        );
        
                // Create info button
        const infoButton = new Gtk.MenuButton({
            icon_name: 'info-outline-symbolic',
            tooltip_text: _('More Information'),
            valign: Gtk.Align.CENTER,
        });
        infoButton.add_css_class('flat');

        // Declare popoverLabel first
        const popoverLabel = new Gtk.Label({
            label: _(
                'When active the GNOME Dash can be toggled from the desktop by pressing Super+D allowing keyboard interaction.'
            ),
            wrap: true,
            max_width_chars: 40,
            xalign: 0,
        });

        const popoverBin = new Adw.Bin({
            child: popoverLabel,
            margin_start: 6,
            margin_end: 6,
        });

        const popover = new Gtk.Popover({
            child: popoverBin,
        });
        infoButton.set_popover(popover);

        peekGroup.header_suffix = infoButton;

        peekGroup.add(peekEnabledRow);

        // ── Autohide ──────────────────────────────────────────────────────────

        const autohideRow = new Adw.SwitchRow({
            title: _('Autohide'),
            subtitle: _('Close when the pointer leaves the overlay'),
        });
        this._settings.bind(
            'peek-autohide',
            autohideRow,
            'active',
            Gio.SettingsBindFlags.DEFAULT
        );

        // Sensitive only when Dash Peek is enabled
        this._settings.bind(
            'peek-enabled',
            autohideRow,
            'sensitive',
            Gio.SettingsBindFlags.GET
        );

        autohideRow.add_prefix(
            new Gtk.Image({
                icon_name: 'eye-not-looking-symbolic',
                valign: Gtk.Align.CENTER,
            })
        );

        peekGroup.add(autohideRow);
        this.add(peekGroup);
    }

    /**
     * Builds the Multitasking isolation group.
     * Contains toggles for window and running app workspace isolation,
     * each with a toast notification on state change.
     *
     * @private
     */
    _buildIsolationGroup() {
        const isolationGroup = new Adw.PreferencesGroup({
            title: _('Multitasking'),
            description: _('Limit to the current workspace'),
        });

        // ── Isolate minimized windows ─────────────────────────────────────────

        const isolateMinimizedRow = new Adw.SwitchRow({
            title: _('Isolate Minimized Windows'),
            subtitle: _('Include windows from the current workspace only'),
        });
        this._settings.bind(
            'isolate-minimized',
            isolateMinimizedRow,
            'active',
            Gio.SettingsBindFlags.DEFAULT
        );
        isolationGroup.add(isolateMinimizedRow);

        isolateMinimizedRow.add_prefix(
            new Gtk.Image({
                icon_name: 'overlapping-windows-symbolic',
                valign: Gtk.Align.CENTER,
            })
        );

        // Skip toast on initial settings bind — only fire on user interaction
        let minimizedInitialSetup = true;
        isolateMinimizedRow.connect('notify::active', widget => {
            if (minimizedInitialSetup) {
                minimizedInitialSetup = false;
                return;
            }
            this._window.add_toast(
                new Adw.Toast({
                    title: widget.active
                        ? _('Window isolation enabled')
                        : _('Window isolation disabled'),
                    timeout: 2,
                })
            );
        });
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            minimizedInitialSetup = false;
            return GLib.SOURCE_REMOVE;
        });

        // ── Isolate running apps ──────────────────────────────────────────────

        const isolateRunningRow = new Adw.SwitchRow({
            title: _('Isolate Running Apps'),
            subtitle: _('Include apps from the current workspace only'),
        });
        this._settings.bind(
            'isolate-running',
            isolateRunningRow,
            'active',
            Gio.SettingsBindFlags.DEFAULT
        );
        isolationGroup.add(isolateRunningRow);

        isolateRunningRow.add_prefix(
            new Gtk.Image({
                icon_name: 'application-x-executable-symbolic',
                valign: Gtk.Align.CENTER,
            })
        );

        // Skip toast on initial settings bind — only fire on user interaction
        let runningInitialSetup = true;
        isolateRunningRow.connect('notify::active', widget => {
            if (runningInitialSetup) {
                runningInitialSetup = false;
                return;
            }
            this._window.add_toast(
                new Adw.Toast({
                    title: widget.active
                        ? _('App isolation enabled')
                        : _('App isolation disabled'),
                    timeout: 2,
                })
            );
        });
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            runningInitialSetup = false;
            return GLib.SOURCE_REMOVE;
        });

        this.add(isolationGroup);
    }

    /**
     * Builds the info card at the bottom of the page.
     * Provides contextual help about the folder shortcut default behaviour.
     *
     * @private
     */
    _buildInfoGroup() {
        const infoGroup = new Adw.PreferencesGroup();

        const infoBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 12,
            margin_top: 12,
            margin_bottom: 12,
            margin_start: 12,
            margin_end: 12,
        });
        infoBox.add_css_class('caption');

        const infoIcon = new Gtk.Image({
            icon_name: 'dialog-information-symbolic',
            pixel_size: 16,
        });

        const infoLabel = new Gtk.Label({
            label: _('Folder shortcut defaults to the home directory'),
            tooltip_markup: _(
                'Unpin from the dash to reset to the user home directory'
            ),
            wrap: true,
            xalign: 0,
            hexpand: true,
        });
        infoLabel.add_css_class('dimmed');

        infoGroup.add_css_class('card');

        infoBox.append(infoIcon);
        infoBox.append(infoLabel);

        infoGroup.add(infoBox);
        this.add(infoGroup);
    }
}

