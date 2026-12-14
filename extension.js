'use strict';

/**
 * @fileoverview Main entry point for the Dash It! GNOME extension session.
 *
 * Handles lifecycle initialization and resource bundle registration.
 *
 * @module extension
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {Dash} from 'resource:///org/gnome/shell/ui/dash.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as DashExtension from './dashExtension.js';
import * as DashPeek from './dashPeek.js';

export default class DashItExtension extends Extension {
    enable() {
        this._settings = this.getSettings();

        // Load resource file (icons)
        this._resource = Gio.Resource.load(`${this.path}/resources.gresource`);
        Gio.resources_register(this._resource);

        Main.uiGroup.connectObject('destroy', () => this.disable(), this);
        const queueSync = () => this._queueSync();
        this._settings.connectObject('changed::peek-enabled', queueSync, this);
        Main.extensionManager.connectObject('extension-state-changed', queueSync, this);
        if (Main.layoutManager._startingUp)
            Main.layoutManager.connectObject('startup-complete', queueSync, this);
        else
            this._queueSync();
    }

    _queueSync() {
        if (Main.layoutManager._startingUp || this._syncId) return;

        this._syncId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._syncId = null;
            this._syncDash();
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncDash() {
        const dash = Main.overview.dash;
        const native = dash instanceof Dash;
        const peek = native && this._settings.get_boolean('peek-enabled');
        if (dash === this._dash && peek === !!DashPeek.getManager()) return;

        this._unbindDash();
        if (!dash?._box) return;

        try {
            if (peek) DashPeek.enable(this._settings);
            DashExtension.enable(this._settings, DashPeek.getManager());

            this._dash = dash;
            dash.connectObject('destroy', () => {
                this._unbindDash();
                this._queueSync();
            }, this);
            if (native)
                dash.connectObject('notify::visible', () => this._queueSync(), this);
        } catch (error) {
            this._unbindDash();
            logError(error, 'Dash It! Failed to bind the dash');
        }
    }

    _unbindDash() {
        this._dash?.disconnectObject(this);
        this._dash = null;
        DashExtension.disable();
        DashPeek.disable();
    }

    disable() {
        Main.uiGroup.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        Main.extensionManager.disconnectObject(this);
        this._settings.disconnectObject(this);
        if (this._syncId) {
            GLib.Source.remove(this._syncId);
            this._syncId = null;
        }
        this._unbindDash();

        // Unregister resource
        if (this._resource) {
            Gio.resources_unregister(this._resource);
            this._resource = null;
        }

        this._settings = null;
    }
}

