'use strict';

/**
 * @fileoverview Main entry point for the Dash It! GNOME extension session.
 *
 * Handles lifecycle initialization and resource bundle registration.
 *
 * @module extension
 */

import Gio from 'gi://Gio';
import St from 'gi://St';
import {Dash} from 'resource:///org/gnome/shell/ui/dash.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as DashExtension from './dashExtension.js';
import * as DashPeek from './dashPeek.js';
import {dashSide, SideDash} from './dashPosition.js';

export default class DashItExtension extends Extension {
    enable() {
        this._settings = this.getSettings();

        // Load resource file (icons)
        this._resource = Gio.Resource.load(`${this.path}/resources.gresource`);
        Gio.resources_register(this._resource);

        Main.uiGroup.connectObject('destroy', () => this.disable(), this);
        if (Main.layoutManager._startingUp) {
            Main.layoutManager.connectObject('startup-complete', () => this._syncPosition(), this);
        } else {
            this._syncPosition();
        }
        this._settings.connectObject('changed::dash-position', () => this._syncPosition(), this);

        if (this._settings.get_boolean('peek-enabled'))
            DashPeek.enable(this._settings);
            
        DashExtension.enable(this._settings, DashPeek.getManager());

        this._peekSettingId = this._settings.connect(
            'changed::peek-enabled',
            () => {
                this._settings.get_boolean('peek-enabled')
                    ? DashPeek.enable(this._settings)
                    : DashPeek.disable();
            }
        );
    }

    _syncPosition() {
        if (Main.layoutManager._startingUp) return;
        this._sideDash?.destroy();
        this._sideDash = null;
        const dash = Main.overview.dash;
        if (!(dash instanceof Dash)) return;
        const side = dashSide(this._settings);
        if (side !== St.Side.BOTTOM) {
            this._sideDash = new SideDash(dash, Main.overview._overview._controls, side);
            this._sideDash.enable();
        }
        DashPeek.getManager()?.setSide(side);
    }

    disable() {
        if (!this._settings) return;
        Main.uiGroup.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._settings.disconnectObject(this);
        DashPeek.disable();
        this._sideDash?.destroy();
        this._sideDash = null;

        if (this._peekSettingId) {
            this._settings?.disconnect(this._peekSettingId);
            this._peekSettingId = null;
        }

        DashExtension.disable();

        // Unregister resource
        if (this._resource) {
            Gio.resources_unregister(this._resource);
            this._resource = null;
        }

        this._settings = null;
    }
}

