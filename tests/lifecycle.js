import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {WindowPreview} from 'resource:///org/gnome/shell/ui/windowPreview.js';
import {Workspace} from 'resource:///org/gnome/shell/ui/workspace.js';

const scenario = GLib.getenv('SCENARIO');
const dashIt = 'dash-it@mr-pixel-dev';
const dock = 'dash-to-dock@micxgx.gmail.com';
const wait = ms => new Promise(resolve => GLib.timeout_add_once(0, ms, resolve));
const thumbnails = (dash, win) => dash._box.get_children().filter(item => item.window === win);

function check(condition, message) {
    if (!condition)
        throw new Error(message);
}

function containsActor(root, matches) {
    return matches(root) || root.get_children().some(child => containsActor(child, matches));
}

function checkOverview(win, native, expectDock) {
    const dash = Main.overview.dash;
    check(Main.overview.visible && win.minimized, 'Expected a minimized window in Overview');
    check((dash !== native) === expectDock, 'Wrong primary dash');
    const items = thumbnails(dash, win);
    const hidden = expectDock ? thumbnails(native, win).length : 0;
    check(items.length === 1 && hidden === 0,
        `Expected one primary thumbnail, found ${items.length} primary, ${hidden} hidden`);
    const [item] = items;
    const [x, y] = item.get_transformed_position();
    const [width, height] = item.get_transformed_size();
    const hit = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x + width / 2, y + height / 2);
    check(item.mapped && hit && item.contains(hit), 'Thumbnail not hit-testable');
    check(!containsActor(global.stage, a => a instanceof WindowPreview && a.metaWindow === win),
        'Minimized window still has an Overview preview');
}

async function minimize(win, native) {
    const actor = win.get_compositor_private();
    const {x, y} = actor;
    let effects = 0;
    let switched = false;
    actor.connect('effects-completed', () => {
        if (++effects === 1)
            switched = Main.overview.dash === native && native.mapped;
    });
    win.minimize();
    await wait(65);
    check(Main.overview.dash !== native && Main.wm._minimizing.has(actor), 'Missed native minimize');
    Main.extensionManager.disableExtension(dock);
    await wait(850);
    check(effects === 1 && !actor.visible && win.minimized,
        `Minimize did not finish once: effects=${effects}, visible=${actor.visible}`);
    check(switched, 'Peek did not resume before minimize finished');
    win.unminimize();
    await wait(700);
    check(effects === 2 && actor.visible && actor.opacity === 255 && !win.minimized &&
        actor.x === x && actor.y === y,
        `Restore: effects=${effects}, position=${actor.x},${actor.y} instead of ${x},${y}`);
    let destroyed = false;
    actor.connect('destroy', () => destroyed = true);
    win.delete(global.get_current_time());
    await wait(750);
    check(destroyed && !global.get_window_actors().includes(actor), 'Closed actor survived');
}

const screenCast = 'org.gnome.Mutter.ScreenCast';
const root = '/org/gnome/Mutter/ScreenCast';

async function call(path, method, params) {
    const iface = path === root ? screenCast : `${screenCast}.Session`;
    const reply = await Gio.DBus.session.call(screenCast, path, iface, method, params, null,
        Gio.DBusCallFlags.NONE, 3000, null);
    return reply.deepUnpack()[0];
}

async function addDisplay() {
    const session = await call(root, 'CreateSession', new GLib.Variant('(a{sv})', [{}]));
    const modes = new GLib.Variant('aa{sv}', [{
        size: new GLib.Variant('(uu)', [1280, 800]),
        'is-preferred': new GLib.Variant('b', true),
        'refresh-rate': new GLib.Variant('d', 60),
    }]);
    await call(session, 'RecordVirtual', new GLib.Variant('(a{sv})', [{
        'is-platform': new GLib.Variant('b', true), modes,
    }]));
    await call(session, 'Start', null);
    return session;
}

async function replug(win, native, session) {
    win.minimize();
    await wait(600);
    check(thumbnails(native, win).length === 1, 'No initial native thumbnail');
    await call(session, 'Stop', null);
    await wait(500);
    check(Main.layoutManager.monitors.length === 0, 'Display did not disconnect');
    Main.extensionManager.enableExtension(dock);
    await wait(500);
    check(Main.extensionManager.lookup(dock).state === ExtensionState.ACTIVE &&
        Main.layoutManager.monitors.length === 0, 'Dock did not activate without monitors');
    await addDisplay();
    await wait(950);
    check(Main.layoutManager.monitors.length === 1, 'Display did not reconnect');
    Main.overview.show();
    await wait(650);
    checkOverview(win, native, true);
}

async function folder(native, settings) {
    const home = Gio.File.new_for_path(GLib.get_home_dir());
    const downloads = home.get_child('Incoming files');
    const checkFolder = expected => {
        const shortcuts = native._box.get_children().filter(item => item._uri);
        check(shortcuts.length === 1 && shortcuts[0]._uri === expected.get_uri(),
            `Expected ${expected.get_uri()}, got ${shortcuts.map(item => item._uri)}`);
    };
    checkFolder(downloads);
    check(settings.get_string('folder') === 'downloads' && !settings.get_user_value('folder-path'),
        'Legacy folder selection did not migrate');
    const action = settings.create_action('folder');
    action.activate(new GLib.Variant('s', 'home'));
    await wait(100);
    checkFolder(home);
    action.activate(new GLib.Variant('s', 'downloads'));
    await wait(100);
    checkFolder(downloads);
    const moved = home.get_child('Relocated');
    moved.make_directory(null);
    GLib.file_set_contents(GLib.build_filenamev([GLib.get_user_config_dir(), 'user-dirs.dirs']),
        'XDG_DOWNLOAD_DIR="$HOME/Relocated"\n');
    for (let i = 0; i < 40 && !native._box.get_children().some(item => item._uri === moved.get_uri()); i++)
        await wait(50);
    checkFolder(moved);
    check(settings.get_string('folder') === 'downloads' && !settings.get_user_value('folder-path'),
        'Moving Downloads changed the saved choice');
}

async function trash(win, native, settings) {
    let unsupported = false;
    try {
        Gio.File.new_for_uri('trash:///').monitor_directory(Gio.FileMonitorFlags.NONE, null).cancel();
    } catch (error) {
        unsupported = error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_SUPPORTED);
    }
    check(unsupported && settings.get_boolean('show-trash'), 'Expected Trash enabled without a backend');
    for (const enabled of [true, false, true]) {
        settings.set_boolean('show-trash', enabled);
        win.minimize();
        await wait(600);
        checkOverview(win, native, false);
        check(settings.get_boolean('show-trash') === enabled, 'Trash setting changed unexpectedly');
        check(!containsActor(native, a => a instanceof St.Icon && a.icon_name &&
            a.icon_name.startsWith('user-trash')), 'Orphaned Trash shortcut');
        win.unminimize();
        await wait(500);
        check(thumbnails(native, win).length === 0, 'Thumbnail survived restore');
    }
}

async function rollback(win, native) {
    win.minimize();
    await wait(600);
    const preview = () => containsActor(global.stage, a => a instanceof WindowPreview && a.metaWindow === win);
    check(Main.overview.visible && win.minimized && preview(), 'Missing existing minimized preview');
    const before = native._box.get_children().length;
    const removeWindow = Workspace.prototype._doRemoveWindow;
    let faultedWorkspace;
    Workspace.prototype._doRemoveWindow = function (window) {
        if (window === win && !faultedWorkspace) {
            faultedWorkspace = this;
            throw new Error('Injected preview removal failure');
        }
        return removeWindow.call(this, window);
    };
    try {
        Main.extensionManager.enableExtension(dashIt);
        await wait(800);
    } finally {
        Workspace.prototype._doRemoveWindow = removeWindow;
    }
    check(faultedWorkspace, 'Missed initial Overview reconciliation');
    const extension = Main.extensionManager.lookup(dashIt);
    check(extension.state === ExtensionState.ACTIVE && Main.overview.dash === native && preview(),
        'Failure disabled the extension, replaced the dash or lost the preview');
    check(!thumbnails(native, win).length && native._box.get_children().length === before,
        'Failed setup left items on the native dash');
    check(faultedWorkspace._isOverviewWindow(win) && !extension.stateObj._dash &&
        !Main.wm._animateActorFilters_mrPixel?.size, 'Failed setup left a binding or filters');
    extension.stateObj._queueSync();
    await wait(800);
    checkOverview(win, native, false);
}

async function run() {
    check(Main.layoutManager._startingUp, 'Probe loaded after startup');
    const native = Main.overview.dash;
    const startup = new Promise(resolve => Main.layoutManager.connect('startup-complete', resolve));
    const early = scenario.startsWith('startup');
    let session;
    if (scenario === 'replug') {
        await wait(500);
        session = await addDisplay();
    }
    if (!early)
        await startup;
    const app = Gio.Subprocess.new([GLib.getenv('GTK4_DEMO')], Gio.SubprocessFlags.NONE);
    try {
        const win = await new Promise(resolve => {
            const id = global.display.connect('window-created', (_display, window) => {
                if (window.get_window_type() !== Meta.WindowType.NORMAL)
                    return;
                global.display.disconnect(id);
                resolve(window);
            });
        });
        if (early) {
            await wait(40);
            win.minimize();
            check(Main.layoutManager._startingUp && win.minimized, 'Missed startup minimize');
            await startup;
        }
        await wait(850);
        if (early)
            return checkOverview(win, native, scenario === 'startup-dock');

        if (scenario === 'rollback') {
            await rollback(win, native);
            return;
        }
        const settings = Main.extensionManager.lookup(dashIt).stateObj.getSettings();
        if (scenario === 'folder') {
            await folder(native, settings);
            return;
        }
        if (scenario === 'trash') {
            await trash(win, native, settings);
            return;
        }
        Main.overview.hide();
        await wait(550);
        if (scenario === 'replug') {
            await replug(win, native, session);
        } else {
            check(settings.get_boolean('peek-enabled'), 'Peek not requested');
            await minimize(win, native);
        }
    } finally {
        app.force_exit();
    }
}

export default class Lifecycle extends Extension {
    enable() {
        check(this.path === GLib.getenv('PROBE'), 'Run only via tests/run.sh');
        run().then(() => console.log(`DASH-IT ${scenario} PASS`))
            .catch(error => console.log(`DASH-IT ${scenario} ${error}\n${error.stack}`))
            .finally(() => global.context.terminate());
    }

    disable() {}
}
