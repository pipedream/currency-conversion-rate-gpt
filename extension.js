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

const HISTORY_FILE = 'historical-rates.json';
const POINTS = 5; // yearly: today and every 3 months back

// --- LineChart Widget ---
const LineChart = GObject.registerClass(
class LineChart extends St.DrawingArea {
    _init(data, width = 400, height = 200) {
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

        const validData = this._data.filter(d => d.rate !== null && d.rate !== undefined);
        if (validData.length < 2) return;

        const pad = { top: 20, right: 20, bottom: 60, left: 60 };
        const chartW = width - pad.left - pad.right;
        const chartH = height - pad.top - pad.bottom;

        const rates = validData.map(d => d.rate);
        const minRate = Math.min(...rates);
        const maxRate = Math.max(...rates);
        const range = maxRate - minRate;
        const padding = range * 0.1;

        // Draw axes
        cr.setSourceRGBA(1,1,1,1); // all labels white
        cr.setLineWidth(1);
        // Y axis
        cr.moveTo(pad.left, pad.top);
        cr.lineTo(pad.left, height - pad.bottom);
        // X axis
        cr.moveTo(pad.left, height - pad.bottom);
        cr.lineTo(width - pad.right, height - pad.bottom);
        cr.stroke();

        // Y-axis labels
        const steps = 5;
        for (let i=0;i<=steps;i++) {
            const y = pad.top + (i * chartH / steps);
            const val = maxRate + padding - i*(range+2*padding)/steps;
            cr.moveTo(5, y+4);
            cr.showText(val.toFixed(2));
            // optional: horizontal grid
            cr.setSourceRGBA(1,1,1,0.3);
            cr.setLineWidth(0.5);
            cr.moveTo(pad.left, y);
            cr.lineTo(width - pad.right, y);
            cr.stroke();
            cr.setSourceRGBA(1,1,1,1);
        }

        // Vertical grid & labels
        validData.forEach((point, idx)=>{
            const x = pad.left + idx*chartW/(validData.length-1);
            cr.setSourceRGBA(1,1,1,0.3);
            cr.moveTo(x,pad.top);
            cr.lineTo(x,height-pad.bottom);
            cr.stroke();

            // X label
            cr.setSourceRGBA(1,1,1,1);
            const dt = GLib.DateTime.new_from_iso8601(point.date+'T00:00:00', null);
            const label = `${dt.format('%b')} ${dt.format('%Y')}`;
            cr.moveTo(x-15, height-pad.bottom+15);
            cr.showText(label);
        });

        // Draw line
        cr.setSourceRGBA(0.5,0.8,1,1);
        cr.setLineWidth(2);
        validData.forEach((point, idx)=>{
            const x = pad.left + idx*chartW/(validData.length-1);
            const y = pad.top + ((maxRate+padding-point.rate)*chartH/(range+2*padding));
            if(idx===0) cr.moveTo(x,y); else cr.lineTo(x,y);
        });
        cr.stroke();

        // Draw points
        cr.setSourceRGBA(0.3,0.6,1,1);
        validData.forEach((point, idx)=>{
            const x = pad.left + idx*chartW/(validData.length-1);
            const y = pad.top + ((maxRate+padding-point.rate)*chartH/(range+2*padding));
            cr.arc(x,y,3,0,2*Math.PI);
            cr.fill();
        });

        cr.$dispose();
    }

    updateData(data) {
        this._data = data;
        this.queue_repaint();
    }
});

// --- Panel Indicator ---
const CurrencyIndicator = GObject.registerClass(
class CurrencyIndicator extends PanelMenu.Button {
    _init(extension) {
        super._init(0.0,'CurrencyConverter');
        this._extension = extension;
        this._settings = extension.getSettings();

        const layout = new St.BoxLayout({ style_class: 'panel-status-menu-box' });
        this.label = new St.Label({ text:'Loading...', y_align: Clutter.ActorAlign.CENTER });
        this.diffIcon = new St.Icon({ style_class:'system-status-icon', y_align:Clutter.ActorAlign.CENTER, style:'margin-left:5px;', visible:false });
        this.diffLabel = new St.Label({ y_align:Clutter.ActorAlign.CENTER, style:'margin-left:2px;', visible:false });
        layout.add_child(this.label);
        layout.add_child(this.diffIcon);
        layout.add_child(this.diffLabel);
        this.add_child(layout);

        this._chartItem = new PopupMenuItem('', { reactive:false, can_focus:false });
        this._chartBox = new St.BoxLayout({ vertical:true, style:'padding:10px;' });
        this._chartItem.add_child(this._chartBox);
        this.menu.addMenuItem(this._chartItem);

        this._lineChart = new LineChart([],500,250);
        this._chartBox.add_child(this._lineChart);

        this.menu.addMenuItem(new PopupSeparatorMenuItem());

        const refreshItem = new PopupMenuItem('Refresh');
        refreshItem.connect('activate', ()=>this._updateExchangeRate());
        this.menu.addMenuItem(refreshItem);

        const updateCurrencies = new PopupMenuItem('Update Currency List');
        updateCurrencies.connect('activate', ()=>this._updateCurrencyList());
        this.menu.addMenuItem(updateCurrencies);

        const prefsItem = new PopupMenuItem('Preferences');
        prefsItem.connect('activate', ()=>{
            const Gio = imports.gi.Gio;
            const path = `${this._extension.path}/prefs.js`;
            try { Gio.AppInfo.launch_default_for_uri(`file://${path}`, null); }
            catch(e){ Main.notify('Currency Converter','Failed to open Preferences'); console.error(e); }
        });
        this.menu.addMenuItem(prefsItem);

        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 30*60, ()=>{
            this._updateExchangeRate(); return GLib.SOURCE_CONTINUE;
        });

        this._updateExchangeRate();
    }

    async _updateExchangeRate() {
        try {
            const base = this._settings.get_string('base-currency');
            const target = this._settings.get_string('target-currency');
            if(!base||!target){ this.label.set_text('Config Error'); return; }

            const today = GLib.DateTime.new_now_local();
            const steps = [0,90,180,270,360]; // 5 points ~3 months
            const dates = steps.map(s=>today.add_days(-s).format('%Y-%m-%d'));

            // Load or init local history
            const histPath = `${this._extension.path}/${HISTORY_FILE}`;
            let history = {};
            try{
                const file = imports.gi.Gio.File.new_for_path(histPath);
                const [ok, contents] = file.load_contents(null);
                if(ok) history = JSON.parse(new TextDecoder('utf-8').decode(contents));
            }catch(e){}

            const results = [];
            for(const date of dates){
                if(history[date]) results.push(history[date]);
                else{
                    const url = `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${date}/v1/currencies/${base}.min.json`;
                    try{
                        const res = await fetchJSON(this._extension._httpSession,url);
                        const rate = res[base]?.[target] ?? null;
                        history[date] = { date, rate };
                        results.push({ date, rate });
                    }catch(e){ results.push({ date, rate:null }); }
                }
            }

            // Save updated history
            try{ saveJSON(histPath, history); }catch(e){}

            const todayRate = results[0].rate;
            const prevRate = results[results.length-1].rate;

            if(todayRate!==null) this.label.set_text(`${base.toUpperCase()}/${target.toUpperCase()}: ${todayRate.toFixed(2)}`);
            if(todayRate!==null && prevRate!==null){
                const diff = todayRate-prevRate;
                this._diffIcon(diff);
            }else{ this.diffIcon.visible=false; this.diffLabel.visible=false; }

            this._lineChart.updateData(results);

        }catch(e){
            console.error('[CurrencyConverter] update failed',e);
            this.label.set_text('Error');
            this._lineChart.updateData([]);
        }
    }

    _diffIcon(diff){
        this.diffIcon.visible=true; this.diffLabel.visible=true;
        if(diff>0.0001){ this.diffIcon.icon_name='go-up-symbolic'; this.diffIcon.style='color:#26A269;margin-left:5px;'; }
        else if(diff<-0.0001){ this.diffIcon.icon_name='go-down-symbolic'; this.diffIcon.style='color:#E01B24;margin-left:5px;'; }
        else{ this.diffIcon.icon_name='go-next-symbolic'; this.diffIcon.style='color:#888;margin-left:5px;'; }
        this.diffLabel.text=Math.abs(diff).toFixed(2);
    }

    async _updateCurrencyList(){
        Main.notify('Currency Converter','Updating currency list...');
        try{
            const url='https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies.min.json';
            const data=await fetchJSON(this._extension._httpSession,url);
            const filePath=`${this._extension.path}/currencies.min.json`;
            saveJSON(filePath,data);
            Main.notify('Currency Converter','Currency list updated successfully!');
        }catch(e){
            console.error('[CurrencyConverter] Failed to update currency list',e);
            Main.notify('Currency Converter','Failed to update currency list.');
        }
    }

    destroy(){
        if(this._timerId){ GLib.source_remove(this._timerId); this._timerId=null; }
        super.destroy();
    }
});

export default class CurrencyConverterExtension extends Extension {
    enable(){
        this._httpSession = new Soup.Session();
        this._indicator = new CurrencyIndicator(this);
        Main.panel.addToStatusArea(this.uuid,this._indicator);
    }

    disable(){
        if(this._httpSession) this._httpSession=null;
        if(this._indicator){ this._indicator.destroy(); this._indicator=null; }
    }
}

