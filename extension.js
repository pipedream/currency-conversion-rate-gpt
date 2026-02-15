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
        super._init({ width, height, style_class: 'currency-line-chart' });
        this._data = data;
        this._width = width;
        this._height = height;
        this._formatXAxisLabel = (d) => d; // default fallback
        this.connect('repaint', this._onRepaint.bind(this));
    }

    _onRepaint(area) {
        const cr = area.get_context();
        const [width, height] = area.get_surface_size();
        cr.setSourceRGBA(0.1, 0.1, 0.1, 0.9);
        cr.rectangle(0, 0, width, height);
        cr.fill();

        const validData = this._data.filter(d => d.rate !== null && d.rate !== undefined);
        if (validData.length < 2) return;

        const pad = { top: 20, right: 20, bottom: 60, left: 70 };
        const chartW = width - pad.left - pad.right;
        const chartH = height - pad.top - pad.bottom;

        const rates = validData.map(d => d.rate);
        const minRate = Math.min(...rates);
        const maxRate = Math.max(...rates);
        const range = maxRate - minRate;
        const padRate = range * 0.1;

        // Axes
        cr.setSourceRGBA(0.5,0.5,0.5,1); cr.setLineWidth(1);
        cr.moveTo(pad.left, pad.top); cr.lineTo(pad.left, height - pad.bottom);
        cr.moveTo(pad.left, height - pad.bottom); cr.lineTo(width - pad.right, height - pad.bottom);
        cr.stroke();

        // Grid + Y labels
        cr.setLineWidth(0.5); cr.setSourceRGBA(0.3,0.3,0.3,0.5);
        for (let i = 0; i <= 5; i++) {
            const y = pad.top + i*chartH/5;
            cr.moveTo(pad.left, y); cr.lineTo(width - pad.right, y); cr.stroke();
            const val = maxRate + padRate - i*(range + 2*padRate)/5;
            cr.setSourceRGBA(0.8,0.8,0.8,1); cr.moveTo(5, y+4); cr.showText(val.toFixed(2));
        }

        // Line chart
        cr.setSourceRGBA(0.5,0.8,1,1); cr.setLineWidth(2);
        validData.forEach((pt,i)=>{
            const x = pad.left + i*chartW/(validData.length-1);
            const y = pad.top + ((maxRate+padRate-pt.rate)*chartH/(range+2*padRate));
            if(i===0) cr.moveTo(x,y); else cr.lineTo(x,y);
        });
        cr.stroke();

        // Points
        cr.setSourceRGBA(0.3,0.6,1,1);
        validData.forEach((pt,i)=>{
            const x = pad.left + i*chartW/(validData.length-1);
            const y = pad.top + ((maxRate+padRate-pt.rate)*chartH/(range+2*padRate));
            cr.arc(x,y,3,0,2*Math.PI); cr.fill();
        });

        // X-axis labels
        cr.setSourceRGBA(0.8,0.8,0.8,1); cr.setFontSize(10);
        validData.forEach((pt,i)=>{
            const x = pad.left + i*chartW/(validData.length-1);
            const label = this._formatXAxisLabel(pt.date);
            cr.moveTo(x - 15, height - pad.bottom + 15); cr.showText(label);
        });

        // Title
        cr.setSourceRGBA(0.9,0.9,0.9,1); cr.setFontSize(12);
        const first = validData[0].date; const last = validData[validData.length-1].date;
        const title = `${first} to ${last}`;
        const ext = cr.textExtents(title);
        cr.moveTo((width - ext.width)/2, pad.top - 5); cr.showText(title);
        cr.$dispose();
    }

    updateData(data) { this._data = data; this.queue_repaint(); }
}
);

const CurrencyIndicator = GObject.registerClass(
class CurrencyIndicator extends PanelMenu.Button {
    _init(extension) {
        super._init(0.0,'Currency Converter');
        this._extension = extension;
        this._settings = this._extension.getSettings();

        const layout = new St.BoxLayout({ style_class:'panel-status-menu-box' });
        this.label = new St.Label({ text:'Loading...', y_align:Clutter.ActorAlign.CENTER });
        this._differenceIcon = new St.Icon({ y_align:Clutter.ActorAlign.CENTER, visible:false, style:'margin-left:5px;' });
        this._differenceLabel = new St.Label({ y_align:Clutter.ActorAlign.CENTER, visible:false, style:'margin-left:2px;' });

        layout.add_child(this.label); layout.add_child(this._differenceIcon); layout.add_child(this._differenceLabel);
        this.add_child(layout);

        this._chartItem = new PopupMenuItem('', { reactive:false, can_focus:false });
        this._chartContainer = new St.BoxLayout({ vertical:true, style:'padding:10px;' });
        this._chartItem.add_child(this._chartContainer);
        this.menu.addMenuItem(this._chartItem);

        this._lineChart = new LineChart([], 500, 250);
        this._chartContainer.add_child(this._lineChart);

        this.menu.addMenuItem(new PopupSeparatorMenuItem());

        const refreshItem = new PopupMenuItem('Refresh');
        refreshItem.connect('activate', ()=>this._updateExchangeRate());
        this.menu.addMenuItem(refreshItem);

        const updateItem = new PopupMenuItem('Update Currency List');
        updateItem.connect('activate', ()=>this._updateCurrencyList());
        this.menu.addMenuItem(updateItem);

        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 30*60, ()=>{ this._updateExchangeRate(); return GLib.SOURCE_CONTINUE; });

        // Apply X-axis label formatting before first update
        this._lineChart._formatXAxisLabel = (dateStr)=>{
            const dt = GLib.DateTime.new_from_iso8601(dateStr+'T00:00:00', null);
            return dt.format('%b %Y'); // e.g., Feb 2026
        };

        this._updateExchangeRate();
    }

    async _updateExchangeRate() {
        try {
            const base = this._settings.get_string('base-currency');
            const target = this._settings.get_string('target-currency');
            if(!base||!target){ this.label.set_text('Config Error'); return; }

            const today = GLib.DateTime.new_now_local();
            const steps=[0,90,180,270,360]; // 5 points, ~3 months apart
            const dates = steps.map(d=>today.add_days(-d).format('%Y-%m-%d'));

            const results = await Promise.all(dates.map(date=>{
                const url = `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${date}/v1/currencies/${base}.min.json`;
                return fetchJSON(this._extension._httpSession,url);
            }));

            const todayRate = results[0]?.[base]?.[target];
            if(todayRate===undefined){ this.label.set_text('Not supported yet'); return; }
            this.label.set_text(`${base.toUpperCase()}/${target.toUpperCase()}: ${todayRate.toFixed(2)}`);

            const prevRate = results[1]?.[base]?.[target];
            if(prevRate!==undefined) this._updateDifferenceIndicator(todayRate-prevRate);
            else { this._differenceIcon.visible=false; this._differenceLabel.visible=false; }

            const historicalRates = results.map((res,i)=>({
                date: dates[i],
                rate: res[base]?.[target]!==undefined?parseFloat(res[base][target].toFixed(2)):null
            })).reverse();

            this._lineChart.updateData(historicalRates);

        } catch(e) {
            if(e.message!=='Request was cancelled.'){ console.error(`[CurrencyConverter] Failed: ${e}`); this.label.set_text('Error'); this._lineChart.updateData([]); }
        }
    }

    async _updateCurrencyList() {
        Main.notify('Currency Converter','Updating currency list...');
        try {
            const url='https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies.min.json';
            const data = await fetchJSON(this._extension._httpSession,url);
            saveJSON(`${this._extension.path}/currencies.min.json`,data);
            Main.notify('Currency Converter','Currency list updated successfully!');
        } catch(e){ console.error(`[CurrencyConverter] Failed to update currency list: ${e}`); Main.notify('Currency Converter','Failed to update currency list.'); }
    }

    _updateDifferenceIndicator(diff) {
        this._differenceIcon.visible=true; this._differenceLabel.visible=true;
        if(diff>0.00001){ this._differenceIcon.icon_name='go-up-symbolic'; this._differenceIcon.style='color:#26A269;margin-left:5px;'; }
        else if(diff<-0.00001){ this._differenceIcon.icon_name='go-down-symbolic'; this._differenceIcon.style='color:#E01B24;margin-left:5px;'; }
        else { this._differenceIcon.icon_name='go-next-symbolic'; this._differenceIcon.style='color:#888;margin-left:5px;'; }
        this._differenceLabel.text=Math.abs(diff).toFixed(2);
    }

    destroy() {
        if(this._timerId){ GLib.source_remove(this._timerId); this._timerId=null; }
        super.destroy();
    }
});

export default class CurrencyConverterExtension extends Extension {
    enable() {
        this._httpSession = new Soup.Session();
        this._indicator = new CurrencyIndicator(this);
        Main.panel.addToStatusArea(this.uuid,this._indicator);
    }

    disable() {
        if(this._indicator){ this._indicator.destroy(); this._indicator=null; }
        this._httpSession=null;
    }
}

