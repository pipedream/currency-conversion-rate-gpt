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
    _init(data, width = 300, height = 150) {
        super._init({
            width,
            height,
            style_class: 'currency-line-chart'
        });

        this._data = data;
        this._width = width;
        this._height = height;
        this.connect('repaint', this._onRepaint.bind(this));

        // Default X-axis formatting
        this._formatXAxisLabel = (dateStr) => {
            const dt = GLib.DateTime.new_from_iso8601(dateStr + 'T00:00:00', null);
            return `${dt.format('%b')} ${dt.format('%Y')}`;
        };
    }

    _onRepaint(area) {
        const cr = area.get_context();
        const [width, height] = area.get_surface_size();

        cr.setSourceRGBA(0.1, 0.1, 0.1, 0.9);
        cr.rectangle(0, 0, width, height);
        cr.fill();

        const validData = this._data.filter(d => d.rate !== undefined);
        if (validData.length < 2) return;

        const padding = { top: 20, right: 20, bottom: 60, left: 70 };
        const chartWidth = width - padding.left - padding.right;
        const chartHeight = height - padding.top - padding.bottom;

        const rates = validData.map(d => d.rate);
        const minRate = Math.min(...rates);
        const maxRate = Math.max(...rates);
        const rateRange = maxRate - minRate;
        const ratePadding = rateRange * 0.1;

        // Draw axes
        cr.setSourceRGBA(1, 1, 1, 1);
        cr.setLineWidth(1);
        cr.moveTo(padding.left, padding.top);
        cr.lineTo(padding.left, height - padding.bottom);
        cr.moveTo(padding.left, height - padding.bottom);
        cr.lineTo(width - padding.right, height - padding.bottom);
        cr.stroke();

        // Y-axis labels & grid
        cr.setLineWidth(0.5);
        for (let i = 0; i <= 5; i++) {
            const y = padding.top + (i * chartHeight / 5);
            const value = maxRate + ratePadding - (i * (rateRange + 2 * ratePadding) / 5);
            cr.setSourceRGBA(0.3, 0.3, 0.3, 0.5);
            cr.moveTo(padding.left, y);
            cr.lineTo(width - padding.right, y);
            cr.stroke();

            cr.setSourceRGBA(1, 1, 1, 1);
            cr.moveTo(5, y + 4);
            cr.showText(value.toFixed(2));
        }

        // Vertical grid
        validData.forEach((_, i) => {
            const x = padding.left + (i * chartWidth / (validData.length - 1));
            cr.setSourceRGBA(0.3, 0.3, 0.3, 0.3);
            cr.moveTo(x, padding.top);
            cr.lineTo(x, height - padding.bottom);
            cr.stroke();
        });

        // Line
        cr.setSourceRGBA(0.5, 0.8, 1, 1);
        cr.setLineWidth(2);
        validData.forEach((p, i) => {
            const x = padding.left + (i * chartWidth / (validData.length - 1));
            const y = padding.top + ((maxRate + ratePadding - p.rate) * chartHeight / (rateRange + 2 * ratePadding));
            if (i === 0) cr.moveTo(x, y); else cr.lineTo(x, y);
        });
        cr.stroke();

        // Points
        cr.setSourceRGBA(0.3, 0.6, 1, 1);
        validData.forEach((p, i) => {
            const x = padding.left + (i * chartWidth / (validData.length - 1));
            const y = padding.top + ((maxRate + ratePadding - p.rate) * chartHeight / (rateRange + 2 * ratePadding));
            cr.arc(x, y, 3, 0, 2 * Math.PI);
            cr.fill();
        });

        // X-axis labels
        const labelWidth = 50;
        const availableLabels = Math.floor(chartWidth / labelWidth);
        let labelIndices = availableLabels >= validData.length ? validData.map((_, i) => i) : [0, validData.length-1];
        for (let i = 1; i < availableLabels-1; i++) {
            const idx = Math.round(i * (validData.length-1)/(availableLabels-1));
            if (!labelIndices.includes(idx)) labelIndices.push(idx);
        }
        labelIndices.sort((a,b)=>a-b);

        cr.setFontSize(10);
        cr.setSourceRGBA(1, 1, 1, 1);
        labelIndices.forEach(i => {
            const x = padding.left + (i * chartWidth / (validData.length - 1));
            const y = height - padding.bottom + 20;
            const label = this._formatXAxisLabel(validData[i].date);
            cr.moveTo(x, y);
            cr.showText(label);
        });

        // Title
        cr.setSourceRGBA(1, 1, 1, 1);
        cr.setFontSize(12);
        const title = `${validData[0].date} to ${validData[validData.length-1].date}`;
        const titleExt = cr.textExtents(title);
        cr.moveTo((width-titleExt.width)/2, padding.top-5);
        cr.showText(title);

        cr.$dispose();
    }

    updateData(data) {
        this._data = data;
        this.queue_repaint();
    }
}
);

const CurrencyIndicator = GObject.registerClass(
class CurrencyIndicator extends PanelMenu.Button {
    _init(extension) {
        super._init(0.0, 'Currency Converter');
        this._extension = extension;
        this._settings = extension.getSettings();

        const box = new St.BoxLayout({ style_class: 'panel-status-menu-box' });
        this.label = new St.Label({ text: 'Loading...', y_align: Clutter.ActorAlign.CENTER });
        this._differenceIcon = new St.Icon({ style_class:'system-status-icon', y_align: Clutter.ActorAlign.CENTER, style:'margin-left:5px;', visible:false });
        this._differenceLabel = new St.Label({ y_align:Clutter.ActorAlign.CENTER, style:'margin-left:2px;', visible:false });
        box.add_child(this.label);
        box.add_child(this._differenceIcon);
        box.add_child(this._differenceLabel);
        this.add_child(box);

        this._chartItem = new PopupMenuItem('', { reactive:false, can_focus:false });
        this._chartContainer = new St.BoxLayout({ vertical:true, style:'padding:10px;' });
        this._chartItem.add_child(this._chartContainer);
        this.menu.addMenuItem(this._chartItem);

        this._lineChart = new LineChart([], 500, 250);
        this._chartContainer.add_child(this._lineChart);
        this.menu.addMenuItem(new PopupSeparatorMenuItem());

        // Refresh
        const refresh = new PopupMenuItem('Refresh');
        refresh.connect('activate', ()=>this._updateExchangeRate());
        this.menu.addMenuItem(refresh);

        // Update currencies
        const updateCurrencies = new PopupMenuItem('Update Currency List');
        updateCurrencies.connect('activate', ()=>this._updateCurrencyList());
        this.menu.addMenuItem(updateCurrencies);

        // Preferences
        const prefsItem = new PopupMenuItem('Preferences');
        prefsItem.connect('activate', () => {
            const Gio = imports.gi.Gio;
            const AppInfo = Gio.AppInfo;
            const path = `${this._extension.path}/prefs.js`;
            try {
                const app = AppInfo.get_default_for_uri(`file://${path}`, false);
                if (app) app.launch([], null);
            } catch(e) {
                Main.notify('Currency Converter','Failed to open Preferences.');
                console.error(e);
            }
        });
        this.menu.addMenuItem(prefsItem);

        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 30*60, ()=>{this._updateExchangeRate(); return GLib.SOURCE_CONTINUE;});
        this._updateExchangeRate();
    }

    async _updateExchangeRate() {
        try {
            const base = this._settings.get_string('base-currency');
            const target = this._settings.get_string('target-currency');
            if (!base || !target) { this.label.set_text('Config Error'); return; }

            const dates = [];
            const today = GLib.DateTime.new_now_local();
            const steps = [0, 90, 180, 270, 360]; // 5 points, ~3 months apart
            for (let s of steps) dates.push(today.add_days(-s).format('%Y-%m-%d'));

            const promises = dates.map(d=>{
                const url = `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${d}/v1/currencies/${base}.min.json`;
                return fetchJSON(this._extension._httpSession, url);
            });
            const results = await Promise.all(promises);

            const todayRate = results[0]?.[base]?.[target];
            if (todayRate === undefined) { this.label.set_text('Not supported yet'); return; }

            // Difference over 360 days
            const prevRate = results[4]?.[base]?.[target];
            if (prevRate!==undefined) this._updateDifferenceIndicator(todayRate-prevRate);
            else { this._differenceIcon.visible=false; this._differenceLabel.visible=false; }

            const historicalRates = results.map((res,i)=>{
                const rate = res[base]?.[target];
                return { date: dates[i], rate: rate!==undefined ? parseFloat(rate.toFixed(2)) : null };
            }).reverse();

            // Set X-axis label formatting before updating chart
            this._lineChart._formatXAxisLabel = (dateStr) => {
                const dt = GLib.DateTime.new_from_iso8601(dateStr+'T00:00:00', null);
                return `${dt.format('%b')} ${dt.format('%Y')}`;
            };
            this._lineChart.updateData(historicalRates);

            this.label.set_text(`${base.toUpperCase()}/${target.toUpperCase()}: ${todayRate.toFixed(2)}`);
        } catch(e) {
            if (e.message!=='Request was cancelled.') {
                console.error(`[CurrencyConverter] Failed to update rate: ${e}`);
                this.label.set_text('Error');
                this._lineChart.updateData([]);
            }
        }
    }

    async _updateCurrencyList() {
        Main.notify('Currency Converter','Updating currency list...');
        try {
            const url='https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies.min.json';
            const data = await fetchJSON(this._extension._httpSession,url);
            saveJSON(`${this._extension.path}/currencies.min.json`,data);
            Main.notify('Currency Converter','Currency list updated successfully!');
        } catch(e) {
            console.error(`[CurrencyConverter] Failed to update currency list: ${e}`);
            Main.notify('Currency Converter','Failed to update currency list.');
        }
    }

    _updateDifferenceIndicator(diff) {
        this._differenceIcon.visible=true;
        this._differenceLabel.visible=true;
        if(diff>0.00001) { this._differenceIcon.icon_name='go-up-symbolic'; this._differenceIcon.style='color:#26A269;margin-left:5px;'; }
        else if(diff<-0.00001) { this._differenceIcon.icon_name='go-down-symbolic'; this._differenceIcon.style='color:#E01B24;margin-left:5px;'; }
        else { this._differenceIcon.icon_name='go-next-symbolic'; this._differenceIcon.style='color:#888;margin-left:5px;'; }
        this._differenceLabel.text=Math.abs(diff).toFixed(2);
    }

    destroy() {
        if(this._timerId){GLib.source_remove(this._timerId); this._timerId=null;}
        super.destroy();
    }
});

export default class CurrencyConverterExtension extends Extension {
    enable() {
        this._httpSession=new Soup.Session();
        this._indicator=new CurrencyIndicator(this);
        Main.panel.addToStatusArea(this.uuid,this._indicator);
    }
    disable() {
        if(this._indicator){this._indicator.destroy(); this._indicator=null;}
        this._httpSession=null;
    }
}

