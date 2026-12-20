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
import St from 'gi://St';
import {Dash} from 'resource:///org/gnome/shell/ui/dash.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as DashExtension from './dashExtension.js';
import * as DashPeek from './dashPeek.js';
import {SideDash} from './dashPosition.js';

export default class DashItExtension extends Extension {
    enable() {
        this._settings = this.getSettings();

        // Load resource file (icons)
        this._resource = Gio.Resource.load(`${this.path}/resources.gresource`);
        Gio.resources_register(this._resource);

        Main.uiGroup.connectObject('destroy', () => this.disable(), this);
        const queueSync = () => this._queueSync();
        this._settings.connectObject(
            'changed::peek-enabled', queueSync,
            'changed::dash-position', queueSync, this);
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
        const side = native ? St.Side[this._settings.get_string('dash-position').toUpperCase()] : null;
        const manager = DashPeek.getManager();
        try {
            if (dash === this._dash && peek === !!manager) {
                if (native && side !== this._side) {
                    this._setPosition(dash, side);
                    manager?.setSide(side);
                }
                return;
            }

            this._unbindDash();
            if (!dash?._box) return;
            if (native) this._setPosition(dash, side);
            if (peek) DashPeek.enable(this._settings, side);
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

    _setPosition(dash, side) {
        this._sideDash?.destroy();
        this._sideDash = null;
        this._side = side;
        if (side !== St.Side.BOTTOM) {
            this._sideDash = new SideDash(dash, Main.overview._overview._controls, side);
            this._sideDash.enable();
        }
    }

    _unbindDash() {
        this._dash?.disconnectObject(this);
        this._dash = null;
        DashExtension.disable();
        DashPeek.disable();
        this._sideDash?.destroy();
        this._sideDash = null;
        this._side = null;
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

