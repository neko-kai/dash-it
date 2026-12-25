import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const dashIt = 'dash-it@mr-pixel-dev';
const wait = ms => new Promise(resolve => GLib.timeout_add_once(0, ms, resolve));

function check(condition, message) {
    if (!condition) throw new Error(message);
}

function checkPosition(dash, edge) {
    const {x, y, width, height} = Main.layoutManager.primaryMonitor;
    const center = actor => {
        const [ax, ay] = actor.get_transformed_position();
        const [w, h] = actor.get_transformed_size();
        const cx = ax + w / 2;
        const cy = ay + h / 2;
        const hit = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, cx, cy);
        check(actor.mapped && hit && actor.contains(hit), `${edge}: item not clickable at ${cx},${cy}`);
        return [cx, cy];
    };
    const [fx, fy] = center(dash._box.get_first_child());
    const [lx, ly] = center(dash.showAppsButton);
    const detail = `${edge}: first=${fx},${fy} last=${lx},${ly}`;
    if (edge === 'bottom') {
        check(Math.abs(fy - ly) < dash.iconSize / 2 && fx < lx && ly > y + height * 0.8, detail);
    } else {
        check(Math.abs(fx - lx) < dash.iconSize / 2 && fy < ly, detail);
        const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        const [, top] = dash.get_transformed_position();
        const [, length] = dash.get_transformed_size();
        check(Math.round(top) >= area.y && Math.round(top + length) <= area.y + area.height,
            `${edge}: dash at ${top} with height ${length} exceeds work area`);
        const divider = dash._box.get_children().find(item => item.has_style_class_name('dash-separator'));
        if (divider) check(divider.width > divider.height, `${edge}: divider ${divider.width}×${divider.height}`);
        check(edge === 'left' ? lx < x + width * 0.2 : lx > x + width * 0.8, detail);
    }
}

async function centeredPointer() {
    const {x, y, width, height} = Main.layoutManager.primaryMonitor;
    const pointer = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    for (let i = 0; i < 2; i++) {
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), x + width / 2, y + height / 2);
        await wait(100);
    }
    return pointer;
}

async function dual(dash, settings) {
    const primary = Main.layoutManager.primaryMonitor;
    const second = Main.layoutManager.monitors.find(m => m.index !== primary.index);
    const right = second.x === primary.x + primary.width;
    check(right || second.x + second.width === primary.x, 'Expected adjacent virtual monitors');
    const edge = right ? 'right' : 'left';
    checkPosition(dash, 'right');
    settings.set_string('dash-position', edge);
    await wait(350);
    const items = dash._box.get_children();
    const direction = dash.text_direction;
    dash.text_direction = Clutter.TextDirection.RTL;
    dash.handleDragOver(items[2].child, null, 0, items[0].height / 2, 0);
    const slot = dash._dragPlaceholderPos;
    dash._clearDragPlaceholder();
    dash.text_direction = direction;
    check(slot === 0, `Cannot drag a favorite to the top in RTL: slot ${slot}`);
    const pointer = await centeredPointer();
    Main.overview.hide();
    await wait(550);
    pointer.notify_relative_motion(GLib.get_monotonic_time(), right ? primary.width : -primary.width, 0);
    await wait(400);
    const crossing = second.width / 2;
    pointer.notify_relative_motion(GLib.get_monotonic_time(), right ? crossing : -crossing, 0);
    await wait(250);
    const [x] = global.get_pointer();
    check(!Main.overview.visible && x > second.x && x < second.x + second.width,
        `Pointer stuck at ${x}, expected monitor at ${second.x}`);
    checkPosition(dash, edge);
    const nearEdge = right ? primary.x + primary.width - 6 : primary.x + 6;
    pointer.notify_absolute_motion(GLib.get_monotonic_time(), nearEdge, primary.y + primary.height / 2);
    await wait(150);
    for (let i = 0; i < 14; i++) {
        pointer.notify_relative_motion(GLib.get_monotonic_time(), right ? 10 : -10, 0);
        await wait(25);
    }
    await wait(650);
    const [left] = dash.get_transformed_position();
    const [width] = dash.get_transformed_size();
    check(right ? left >= primary.x + primary.width : left + width <= primary.x,
        `${edge}: a second push did not hide the overlay`);
    settings.set_string('dash-position', 'bottom');
    await wait(400);
    pointer.notify_absolute_motion(GLib.get_monotonic_time(), primary.x + primary.width / 2, primary.y + primary.height / 2);
    await wait(100);
    pointer.notify_relative_motion(GLib.get_monotonic_time(), 0, primary.height);
    await wait(400);
    const [appsX, appsY] = dash.showAppsButton.get_transformed_position();
    check(appsX >= primary.x && appsX + dash.showAppsButton.width <= primary.x + primary.width &&
        appsY + dash.showAppsButton.height <= primary.y + primary.height, 'Show Apps outside primary monitor');
}

async function single(dash, settings) {
    settings.set_boolean('show-folder', true);
    for (const edge of ['left', 'right', 'bottom']) {
        settings.set_string('dash-position', edge);
        await wait(500);
        checkPosition(dash, edge);
    }
    settings.set_boolean('peek-enabled', true);
    const pointer = await centeredPointer();
    Main.overview.hide();
    await wait(650);
    const {width, height} = Main.layoutManager.primaryMonitor;
    for (const edge of ['right', 'left', 'bottom']) {
        settings.set_string('dash-position', edge);
        await wait(350);
        const [x, y] = dash.showAppsButton.get_transformed_position();
        const [w, h] = dash.showAppsButton.get_transformed_size();
        check(x >= width || x + w <= 0 || y >= height || y + h <= 0,
            `${edge}: hidden dash still on screen at ${x},${y}`);
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), width / 2, height / 2);
        await wait(100);
        const dx = edge === 'bottom' ? 0 : edge === 'left' ? -width : width;
        const dy = edge === 'bottom' ? height : 0;
        pointer.notify_relative_motion(GLib.get_monotonic_time(), dx, dy);
        await wait(400);
        check(!Main.overview.visible, `${edge}: expected desktop overlay`);
        checkPosition(dash, edge);
        const moved = edge === 'right' ? 'left' : 'right';
        settings.set_string('dash-position', moved);
        await wait(400);
        checkPosition(dash, moved);
        Main.overview.show();
        await wait(500);
        checkPosition(dash, moved);
        Main.overview.hide();
        await wait(550);
    }
    Main.overview.show();
    await wait(550);
    Main.extensionManager.disableExtension(dashIt);
    await wait(600);
    checkPosition(dash, 'bottom');
}

async function run() {
    const dash = Main.overview.dash;
    await new Promise(resolve => Main.layoutManager.connect('startup-complete', resolve));
    Main.overview.show();
    await wait(650);
    const settings = Main.extensionManager.lookup(dashIt).stateObj.getSettings();
    if (GLib.getenv('SCENARIO') === 'dual') await dual(dash, settings);
    else await single(dash, settings);
}

export default class PositionTest extends Extension {
    enable() {
        check(this.path === GLib.getenv('PROBE'), 'Run only via tests/position.sh');
        run().then(() => console.log('DASH-IT position PASS'))
            .catch(error => console.log(`DASH-IT position ${error}\n${error.stack}`))
            .finally(() => global.context.terminate());
    }

    disable() {}
}
