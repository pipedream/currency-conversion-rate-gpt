import GObject from 'gi://GObject';
import GLib from 'gi://GLib';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Soup from 'gi://Soup?version=3.0';

import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import { PopupMenuItem, PopupSeparatorMenuItem } from 'resource:///org/gnome/shell/ui/popupMenu.js';

import { fetchJSON, saveJSON } from './convenience.js';

const LineChart = GObject.registerClass(
class LineChart extends St.DrawingArea {
    _init(data, width = 500, height = 250) {
        super._init({ width, height, style_class: 'currency-line-chart' });
        this._data = data;
        this.connect('repaint', this._onRepaint.bind(this));
    }

    _onRepaint(area) {
        const cr = area.get_context();
        const [width, height] = area.get_surface_size();

        cr.setSourceRGBA(0.1, 0.1, 0.1, 0.9);
        cr.rectangle(0, 0, width, height);
        cr.fill();

        if (!this._data || this._data.length < 2) return;

        const padding = { top: 20, right: 20, bottom: 60, left: 50 };
        const chartWidth = width - padding.left - padding.right;
        const chartHeight = height - padding.top - padding.bottom;

        const validData = this._data.filter(d => d.rate !== undefined);
        if (validData.length < 2) return;

        const rates = validData.map(d => d.rate);
        const minRate = Math.min(...rates);
        const maxRate = Math.max(...rates);
        const range = maxRate - minRate;
        const paddingRate = range * 0.1;

        // Draw axes
        cr.setSourceRGBA(0.5, 0.5, 0.5, 1);
        cr.setLineWidth(1);
        cr.moveTo(padding.left, padding.top);
        cr.lineTo(padding.left, height - padding.bottom);
        cr.lineTo(width - padding.right, height - padding.bottom);
        cr.stroke();

        // Draw grid lines and Y-axis labels
        cr.setSourceRGBA(0.3, 0.3, 0.3, 0.5);
        cr.setLineWidth(0.5);
        const ySteps = 5;
        for (let i = 0; i <= ySteps; i++) {
            const y = padding.top + (i * chartHeight / ySteps);
            const value = maxRate + paddingRate - (i * (range + 2*paddingRate) / ySteps);
            cr.moveTo(padding.left, y);
            cr.lineTo(width - padding.right, y);
            cr.stroke();

            cr.setSourceRGBA(0.8, 0.8, 0.8, 1);
            cr.moveTo(5, y + 4);
            cr.showText(value.toFixed(2));
        }

        // Draw line
        cr.setSourceRGBA(0.5, 0.8, 1, 1);
        cr.setLineWidth(2);
        validData.forEach((point, idx) => {
            const x = padding.left + (idx * chartWidth / (validData.length - 1));
            const y = padding.top + ((maxRate + paddingRate - point.rate) * chartHeight / (range + 2*paddingRate));
            if (idx === 0) cr.moveTo(x, y);
            else cr.lineTo(x, y);
        });
        cr.stroke();

        // Draw points
        cr.setSourceRGBA(0.3, 0.6, 1, 1);
        validData.forEach((point, idx) => {
            const x = padding.left + (idx * chartWidth / (validData.length - 1));
            const y = padding.top + ((maxRate + paddingRate - point.rate) * chartHeight / (range + 2*paddingRate));
            cr.arc(x, y, 3, 0, 2 * Math.PI);
            cr.fill();
        });

        // Draw X-axis labels
        cr.setSourceRGBA(0.8, 0.8, 0.8, 1);
        cr.selectFontFace('Sans', 0, 0);
        cr.setFontSize(11);
        validData.forEach((point, idx) => {
            const x = padding.left + (idx * chartWidth / (validData.length - 1));
            const y = height - padding.bottom + 20;
            const dt = GLib.DateTime.new_from_iso8601(point.date + 'T00:00:00', null);
            const label = `${dt.format('%b')} ${dt.format('%Y')}`;
            const ext = cr.textExtents(label);
            cr.moveTo(x - ext.width/2, y);
            cr.showText(label);
        });

        cr.$dispose();
    }

    updateData(data) {
        this._data = data;
        this.queue_repaint();
    }
});

const CurrencyIndicator = GObject.registerClass(
class CurrencyIndicator extends PanelMenu.Button {
    _init(extension) {
        super._init(0.0, 'Currency Converter');
        this._extension = extension;
        this._settings = this._extension.getSettings();

        const indicatorLayout = new St.BoxLayout({ style_class: 'panel-status-menu-box' });
        this.label = new St.Label({ text: 'Loading...', y_align: Clutter.ActorAlign.CENTER });
        this._differenceIcon = new St.Icon({ style_class: 'system-status-icon', y_align: Clutter.ActorAlign.CENTER, style: 'margin-left:5px;', visible:false });
        this._differenceLabel = new St.Label({ y_align: Clutter.ActorAlign.CENTER, style:'margin-left:2px;', visible:false });
        indicatorLayout.add_child(this.label);
        indicatorLayout.add_child(this._differenceIcon);
        indicatorLayout.add_child(this._differenceLabel);
        this.add_child(indicatorLayout);

        this._chartItem = new PopupMenuItem('', { reactive:false, can_focus:false });
        this._chartContainer = new St.BoxLayout({ vertical:true, style:'padding:10px;' });
        this._chartItem.add_child(this._chartContainer);
        this.menu.addMenuItem(this._chartItem);

        this._lineChart = new LineChart([], 500, 250);
        this._chartContainer.add_child(this._lineChart);

        this.menu.addMenuItem(new PopupSeparatorMenuItem());

        // Refresh
        const refreshItem = new PopupMenuItem('Refresh');
        refreshItem.connect('activate', () => this._updateExchangeRate());
        this.menu.addMenuItem(refreshItem);

        // Preferences
        const prefsItem = new PopupMenuItem('Preferences');
        prefsItem.connect('activate', () => {
            const Gio = imports.gi.Gio;
            const path = `${this._extension.path}/prefs.js`;
            try { Gio.AppInfo.get_default_for_uri(`file://${path}`, false)?.launch([], null); }
            catch(e) { Main.notify('Currency Converter','Failed to open Preferences.'); console.error(e); }
        });
        this.menu.addMenuItem(new PopupSeparatorMenuItem());
        this.menu.addMenuItem(prefsItem);

        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1800, () => { this._updateExchangeRate(); return GLib.SOURCE_CONTINUE; });
        this._updateExchangeRate();
    }

    async _updateExchangeRate() {
        try {
            const base = this._settings.get_string('base-currency');
            const target = this._settings.get_string('target-currency');
            if (!base || !target) { this.label.set_text('Config Error'); return; }

            const dates = [];
            const today = GLib.DateTime.new_now_local();
            const steps = [0, 90, 180, 270, 360]; // ~3 months apart
            steps.forEach(s => { dates.push(today.add_days(-s).format('%Y-%m-%d')); });

            const results = await Promise.all(dates.map(date => {
                const url = `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${date}/v1/currencies/${base}.min.json`;
                return fetchJSON(this._extension._httpSession, url);
            }));

            const todayRate = results[0]?.[base]?.[target];
            if (todayRate === undefined) { this.label.set_text('Not supported yet'); return; }
            this.label.set_text(`${base.toUpperCase()}/${target.toUpperCase()}: ${todayRate.toFixed(2)}`);

            const prevRate = results[1]?.[base]?.[target];
            if (prevRate !== undefined) this._updateDifferenceIndicator(todayRate - prevRate);
            else { this._differenceIcon.visible = false; this._differenceLabel.visible = false; }

            const historicalRates = results.map((res, idx) => ({ date: dates[idx], rate: res[base]?.[target] ? parseFloat(res[base][target].toFixed(2)) : null })).reverse();
            this._lineChart.updateData(historicalRates);
        } catch(e) {
            console.error(`[CurrencyConverter] Failed to update: ${e}`);
            this.label.set_text('Error');
            this._lineChart.updateData([]);
        }
    }

    _updateDifferenceIndicator(diff) {
        this._differenceIcon.visible = true; this._differenceLabel.visible = true;
        if (diff > 0.00001) { this._differenceIcon.icon_name='go-up-symbolic'; this._differenceIcon.style='color:#26A269;margin-left:5px;'; }
        else if(diff < -0.00001){ this._differenceIcon.icon_name='go-down-symbolic'; this._differenceIcon.style='color:#E01B24;margin-left:5px;';}
        else { this._differenceIcon.icon_name='go-next-symbolic'; this._differenceIcon.style='color:#888;margin-left:5px;';}
        this._differenceLabel.text = Math.abs(diff).toFixed(2);
    }

    destroy() { if(this._timerId){GLib.source_remove(this._timerId); this._timerId=null;} super.destroy(); }
});

export default class CurrencyConverterExtension extends Extension {
    enable() {
        this._httpSession = new Soup.Session();
        this._indicator = new CurrencyIndicator(this);
        Main.panel.addToStatusArea(this.uuid, this._indicator);
    }

    disable() {
        if(this._indicator){ this._indicator.destroy(); this._indicator=null; }
        this._httpSession = null;
    }
}
