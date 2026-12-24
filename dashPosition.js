'use strict';

import Clutter from 'gi://Clutter';
import St from 'gi://St';
import {ControlsState} from 'resource:///org/gnome/shell/ui/overviewControls.js';

export function dashSide(settings) {
    return St.Side[settings.get_string('dash-position').toUpperCase()];
}

export class SideDash {
    constructor(dash, controls, side) {
        this._dash = dash;
        this._controls = controls;
        this._layout = controls.layout_manager;
        this._side = side;
        this._margin = side === St.Side.LEFT ? 'margin_left' : 'margin_right';
        const layout = this._layout;
        this._margins = [layout._searchEntry, layout._workspacesThumbnails,
            layout._searchController, layout._appDisplay].map(actor => [actor, actor[this._margin]]);
        this._clipWorkspaces = layout._workspacesDisplay.clip_to_allocation;
        this._workspaceBox = layout._computeWorkspacesBoxForState;
        this._dragOver = dash.handleDragOver;
        this._pivot = dash.pivot_point;
        this._scale = dash.get_scale();
    }

    enable() {
        const dash = this._dash;
        const layout = this._layout;
        dash.add_style_class_name('dash-it-vertical');
        this._orient(true);
        this._setItem(dash._showAppsIcon, true);
        for (const item of dash._box.get_children())
            this._setItem(item, true);
        this._addedId = dash._box.connect('child-added', (_, item) => this._setItem(item, true));
        const reserveSpace = () => {
            const [, width] = dash.get_preferred_width(-1);
            for (const [actor, margin] of this._margins)
                actor[this._margin] = margin + width;
        };
        this._widthId = dash.connect('notify::width', reserveSpace);
        reserveSpace();
        dash.set_pivot_point(this._side === St.Side.LEFT ? 0 : 1, 0.5);
        const fit = () => {
            const available = layout._workAreaBox.get_height();
            if (available <= 0 || dash.height <= 0) return;
            const scale = Math.min(1, available / dash.height);
            dash.set_scale(scale, scale);
        };
        this._heightId = dash.connect('notify::height', fit);
        this._areaId = global.display.connect('workareas-changed', fit);
        fit();
        dash.handleDragOver = (source, actor, x, y, time) => {
            const box = dash._box;
            const width = box.width - (dash._separator?.width ?? 0) - (dash._dragPlaceholder?.width ?? 0);
            const height = box.height - (dash._separator?.height ?? 0) - (dash._dragPlaceholder?.height ?? 0);
            const count = box.get_n_children() - Number(!!dash._separator) - Number(!!dash._dragPlaceholder);
            const slot = height > 0 ? Math.floor(y * count / height) : 0;
            const index = dash.text_direction === Clutter.TextDirection.RTL ? count - slot : slot;
            const position = count > 0 ? (index + 0.5) * width / count : 0;
            return this._dragOver.call(dash, source, actor, position, x, time);
        };
        layout._workspacesDisplay.clip_to_allocation = true;
        layout._dash = this;
        layout._computeWorkspacesBoxForState = (state, ...args) => {
            const box = this._workspaceBox.call(layout, state, ...args);
            if (state !== ControlsState.HIDDEN) {
                if (this._side === St.Side.LEFT) box.x1 += dash.width;
                else box.x2 -= dash.width;
            }
            return box;
        };
        this._controls.queue_relayout();
    }

    _orient(vertical) {
        const dash = this._dash;
        const container = dash._dashContainer;
        const orientation = vertical ? Clutter.Orientation.VERTICAL : Clutter.Orientation.HORIZONTAL;
        container.orientation = orientation;
        dash._box.layout_manager.orientation = orientation;
        container.y_expand = !vertical;
        dash._box.y_expand = !vertical;
        container.y_align = vertical ? Clutter.ActorAlign.CENTER : Clutter.ActorAlign.FILL;
        const sizer = dash._background.get_first_child();
        for (const constraint of sizer.get_constraints()) {
            const height = constraint.coordinate === Clutter.BindCoordinate.HEIGHT;
            constraint.source = height === vertical ? container : dash._showAppsIcon.icon;
        }
    }

    _setItem(item, vertical) {
        if (item.has_style_class_name('dash-separator')) {
            if (vertical) {
                item.x_align = Clutter.ActorAlign.CENTER;
                item.connectObject('notify::height', () => {
                    if (item.natural_height_set) item.set_size(this._dash.iconSize, -1);
                }, this._dash);
                item.set_size(this._dash.iconSize, -1);
            } else {
                item.disconnectObject(this._dash);
                item.x_align = Clutter.ActorAlign.FILL;
                item.set_size(-1, this._dash.iconSize);
            }
            return;
        }
        if (!item.showLabel) return;
        const side = vertical ? this._side : St.Side.BOTTOM;
        const icon = item.child?._delegate;
        if (icon) {
            icon._popupMenuSide = side;
            if (icon._menu) {
                icon._menu._boxPointer._userArrowSide = side;
                icon._menu._boxPointer._arrowSide = side;
            }
        }
        if (!vertical) {
            delete item.showLabel;
            return;
        }
        const showLabel = item.showLabel.bind(item);
        item.showLabel = () => {
            showLabel();
            if (!item.label.visible) return;
            const [x, y] = item.get_transformed_position();
            const [width, height] = item.get_transformed_size();
            const offset = item.label.get_theme_node().get_length('-y-offset');
            item.label.set_position(
                side === St.Side.LEFT ? x + width + offset : x - item.label.width - offset,
                Math.round(y + (height - item.label.height) / 2));
        };
    }

    setMaxSize(_width, maxHeight) {
        const length = this._layout._workAreaBox.get_height();
        this._dash.setMaxSize(length - this._dash._background.get_theme_node().get_vertical_padding(), maxHeight);
    }

    get_preferred_height() {
        return [0, 0];
    }

    allocate(box) {
        if (this._dash.get_parent() !== this._controls) return;
        const area = this._layout._workAreaBox;
        const [, width] = this._dash.get_preferred_width(-1);
        const [, height] = this._dash.get_preferred_height(width);
        const bounds = new Clutter.ActorBox();
        const x = this._side === St.Side.LEFT ? 0 : box.x2 - width;
        bounds.set_origin(x, Math.round(area.y1 + (area.get_height() - height) / 2));
        bounds.set_size(width, height);
        this._dash.allocate(bounds);
    }

    destroy() {
        const dash = this._dash;
        if (this._widthId) dash.disconnect(this._widthId);
        if (this._heightId) dash.disconnect(this._heightId);
        if (this._areaId) global.display.disconnect(this._areaId);
        dash.set_scale(...this._scale);
        dash.pivot_point = this._pivot;
        if (this._addedId) dash._box.disconnect(this._addedId);
        for (const [actor, margin] of this._margins)
            actor[this._margin] = margin;
        if (this._layout._dash === this) this._layout._dash = dash;
        this._layout._workspacesDisplay.clip_to_allocation = this._clipWorkspaces;
        delete this._layout._computeWorkspacesBoxForState;
        delete dash.handleDragOver;
        this._setItem(dash._showAppsIcon, false);
        for (const item of dash._box.get_children())
            this._setItem(item, false);
        this._orient(false);
        dash.remove_style_class_name('dash-it-vertical');
        this._controls.queue_relayout();
    }
}
