import GObject from 'gi://GObject';
import GLib from 'gi://GLib';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Soup from 'gi://Soup?version=3.0';
import Gio from 'gi://Gio';

import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import { PopupMenuItem, PopupSeparatorMenuItem } from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Util from 'resource:///org/gnome/shell/misc/util.js';

import { fetchJSON, saveJSON } from './convenience.js';

const CACHE_FILE = 'historical-rates.json';

/* =========================
   Line Chart
========================= */

const LineChart = GObject.registerClass(
class LineChart extends St.DrawingArea {

    _init() {
        super._init({ width: 500, height: 250 });
        this._data = [];
        this.connect('repaint', this._onRepaint.bind(this));
    }

    updateData(data) {
        this._data = data;
        this.queue_repaint();
    }

    _formatLabel(dateStr) {
        const dt = GLib.DateTime.new_from_iso8601(dateStr + 'T00:00:00', null);
        return `${dt.format('%b')} ${dt.format('%Y')}`;
    }

    _onRepaint(area) {
        const cr = area.get_context();
        const [width, height] = area.get_surface_size();

        cr.setSourceRGBA(0.1, 0.1, 0.1, 0.9);
        cr.rectangle(0, 0, width, height);
        cr.fill();

        if (!this._data || this._data.length < 2)
            return;

        const padding = { top: 20, right: 20, bottom: 60, left: 70 };
        const chartWidth = width - padding.left - padding.right;
        const chartHeight = height - padding.top - padding.bottom;

        const rates = this._data.map(d => d.rate);
        const min = Math.min(...rates);
        const max = Math.max(...rates);
        const range = max - min || 1;

        /* Axes */
        cr.setSourceRGBA(1,1,1,1);
        cr.setLineWidth(1);
        cr.moveTo(padding.left, padding.top);
        cr.lineTo(padding.left, height - padding.bottom);
        cr.lineTo(width - padding.right, height - padding.bottom);
        cr.stroke();

        /* Y Labels */
        for (let i = 0; i <= 5; i++) {
            const y = padding.top + i * chartHeight / 5;
            const val = max - i * range / 5;
            cr.moveTo(5, y + 4);
            cr.showText(val.toFixed(2));
        }

        /* X Labels + Grid */
        this._data.forEach((p, i) => {
            const x = padding.left + i * chartWidth / (this._data.length - 1);

            cr.setSourceRGBA(1,1,1,0.3);
            cr.moveTo(x, padding.top);
            cr.lineTo(x, height - padding.bottom);
            cr.stroke();

            cr.setSourceRGBA(1,1,1,1);
            cr.moveTo(x - 20, height - padding.bottom + 20);
            cr.showText(this._formatLabel(p.date));
        });

        /* Line */
        cr.setSourceRGBA(0.4,0.8,1,1);
        cr.setLineWidth(2);

        this._data.forEach((p,i) => {
            const x = padding.left + i * chartWidth / (this._data.length - 1);
            const y = padding.top + (max - p.rate) * chartHeight / range;
            if (i === 0) cr.moveTo(x,y);
            else cr.lineTo(x,y);
        });
        cr.stroke();

        /* Points */
        cr.setSourceRGBA(0.2,0.6,1,1);
        this._data.forEach((p,i) => {
            const x = padding.left + i * chartWidth / (this._data.length - 1);
            const y = padding.top + (max - p.rate) * chartHeight / range;
            cr.arc(x,y,3,0,2*Math.PI);
            cr.fill();
        });

        cr.$dispose();
    }
});


/* =========================
   Indicator
========================= */

const CurrencyIndicator = GObject.registerClass(
class CurrencyIndicator extends PanelMenu.Button {

    _init(extension) {
        super._init(0.0, 'Currency Converter');

        this._extension = extension;
        this._settings = extension.getSettings();

        this._session = new Soup.Session();

        const box = new St.BoxLayout();
        this.label = new St.Label({ text: 'Loading...' });
        box.add_child(this.label);
        this.add_child(box);

        this._chartItem = new PopupMenuItem('', { reactive:false });
        this._chart = new LineChart();
        this._chartItem.add_child(this._chart);
        this.menu.addMenuItem(this._chartItem);

        this.menu.addMenuItem(new PopupSeparatorMenuItem());

        const refresh = new PopupMenuItem('Refresh');
        refresh.connect('activate', ()=>this._update());
        this.menu.addMenuItem(refresh);

        const prefs = new PopupMenuItem('Preferences');
        prefs.connect('activate', ()=>{
            Util.spawn(['gnome-extensions','prefs',this._extension.metadata.uuid]);
        });
        this.menu.addMenuItem(prefs);

        this._update();
    }

    _loadCache() {
        try {
            const file = Gio.File.new_for_path(`${this._extension.path}/${CACHE_FILE}`);
            const [ok, contents] = file.load_contents(null);
            if (!ok) return {};
            return JSON.parse(new TextDecoder().decode(contents));
        } catch {
            return {};
        }
    }

    _saveCache(data) {
        const path = `${this._extension.path}/${CACHE_FILE}`;
        saveJSON(path, data);
    }

    async _update() {

        const base = this._settings.get_string('base-currency');
        const target = this._settings.get_string('target-currency');

        if (!base || !target)
            return;

        const steps = [360,270,180,90,0];
        const today = GLib.DateTime.new_now_local();

        let cache = this._loadCache();
        let updated = false;
        let points = [];

        for (let s of steps) {

            const date = today.add_days(-s).format('%Y-%m-%d');

            if (!cache[date]) {
                try {
                    const url = `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${date}/v1/currencies/${base}.min.json`;
                    const result = await fetchJSON(this._session, url);
                    const rate = result?.[base]?.[target];
                    if (rate) {
                        cache[date] = { date, rate };
                        updated = true;
                    }
                } catch {
                    // silent fallback
                }
            }

            if (cache[date])
                points.push(cache[date]);
        }

        if (updated)
            this._saveCache(cache);

        if (points.length < 2)
            return;

        this._chart.updateData(points);

        const newest = points[points.length-1].rate;
        const oldest = points[0].rate;
        const pct = ((newest-oldest)/oldest)*100;

        this.label.set_text(`${base}/${target}: ${newest.toFixed(2)} (${pct.toFixed(2)}%)`);
    }
});


/* =========================
   Extension
========================= */

export default class CurrencyConverterExtension extends Extension {

    enable() {
        this._indicator = new CurrencyIndicator(this);
        Main.panel.addToStatusArea(this.uuid, this._indicator);
    }

    disable() {
        if (this._indicator) {
            this._indicator.destroy();
            this._indicator = null;
        }
    }
}

