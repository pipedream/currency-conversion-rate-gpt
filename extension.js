'use strict';

import St from 'gi://St';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Soup from 'gi://Soup';
import Gio from 'gi://Gio';
import Cairo from 'gi://cairo';

import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const CACHE_FILE = 'historical-rates.json';

class ChartArea {
    constructor() {
        this.area = new St.DrawingArea({ style_class: 'chart-area' });
        this.area.connect('repaint', this._onRepaint.bind(this));
        this._data = [];
    }

    setData(data) {
        this._data = data;
        this.area.queue_repaint();
    }

    _onRepaint(area) {
        const cr = area.get_context();
        const width = area.width;
        const height = area.height;

        cr.setSourceRGBA(0,0,0,0);
        cr.paint();

        cr.selectFontFace("Sans", Cairo.FontSlant.NORMAL, Cairo.FontWeight.NORMAL);
        cr.setFontSize(10);
        cr.setSourceRGBA(1,1,1,1);

        if (!this._data || this._data.length < 2) {
            this._data = [
                { date: '2025-02-20', rate: 1 },
                { date: '2026-02-15', rate: 1 }
            ];
        }

        const padding = 30;
        const chartWidth = width - padding*2;
        const chartHeight = height - padding*2;

        const rates = this._data.map(d => d.rate);
        const min = Math.min(...rates);
        const max = Math.max(...rates);
        const range = max - min || 1;

        const getX = i => padding + (i/(this._data.length-1))*chartWidth;
        const getY = r => padding + chartHeight - ((r-min)/range)*chartHeight;

        // Draw line
        cr.setLineWidth(2);
        cr.setSourceRGBA(0.3,0.8,1,1);
        cr.moveTo(getX(0), getY(this._data[0].rate));
        for (let i=1;i<this._data.length;i++)
            cr.lineTo(getX(i), getY(this._data[i].rate));
        cr.stroke();

        // Draw points
        for (let i=0;i<this._data.length;i++) {
            cr.arc(getX(i), getY(this._data[i].rate), 3, 0, 2*Math.PI);
            cr.fill();
        }

        // X Labels
        cr.setSourceRGBA(1,1,1,1);
        for (let i=0;i<this._data.length;i++) {
            const d = GLib.DateTime.new_from_iso8601(this._data[i].date, null);
            if (!d) continue;
            const label = d.format('%b %Y');
            const ext = cr.textExtents(label);
            cr.moveTo(getX(i)-ext.width/2, height-5);
            cr.showText(label);
        }

        // Y Labels (5 ticks)
        for (let i=0;i<5;i++) {
            const value = min + (i/4)*range;
            const y = padding + chartHeight - (i/4)*chartHeight;
            const label = value.toFixed(2);
            cr.moveTo(5,y);
            cr.showText(label);
        }
    }
}

const CurrencyIndicator = GObject.registerClass(
class CurrencyIndicator extends PanelMenu.Button {

    _init(extension) {
        super._init(0.0, 'Currency Indicator');

        this._extension = extension;
        this._settings = extension.getSettings();

        this.label = new St.Label({ text: 'Loading...' });
        this.add_child(this.label);

        this._chart = new ChartArea();
        const box = new St.BoxLayout({ vertical: true });
        box.add_child(this._chart.area);

        const chartItem = new PopupMenu.PopupBaseMenuItem({ reactive:false });
        chartItem.add_child(box);
        this.menu.addMenuItem(chartItem);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        const refreshItem = new PopupMenu.PopupMenuItem('Refresh');
        refreshItem.connect('activate', ()=>this._load());
        this.menu.addMenuItem(refreshItem);

        const updateCurrencies = new PopupMenu.PopupMenuItem('Update currency list');
        updateCurrencies.connect('activate', ()=>this._updateCurrencies());
        this.menu.addMenuItem(updateCurrencies);

        const prefsItem = new PopupMenu.PopupMenuItem('Preferences');
        prefsItem.connect('activate', ()=>this._extension.openPreferences());
        this.menu.addMenuItem(prefsItem);

        this._load();
    }

    _cachePath() {
        return GLib.build_filenamev([
            GLib.get_user_cache_dir(),
            this._extension.uuid,
            CACHE_FILE
        ]);
    }

    _readCache() {
        try {
            const file = Gio.File.new_for_path(this._cachePath());
            const [ok, contents] = file.load_contents(null);

            if (!ok)
                return {};

            const decoder = new TextDecoder();
            const text = decoder.decode(contents);

            return JSON.parse(text);

        } catch (e) {
            log(`Cache read error: ${e}`);
            return {};
        }
    }

    _writeCache(data) {
        const dir = GLib.build_filenamev([
            GLib.get_user_cache_dir(),
            this._extension.uuid
        ]);
        GLib.mkdir_with_parents(dir, 0o755);
        GLib.file_set_contents(this._cachePath(), JSON.stringify(data,null,2));
    }

    _load() {
       const base = this._settings.get_string('base-currency');
       const target = this._settings.get_string('target-currency');

       const cache = this._readCache();
       const dates = Object.keys(cache).sort();
       const data = dates.map(d => cache[d]);

       this._chart.setData(data);

       if (data.length < 2) {
           this.label.set_text(`${base}/${target}: no data`);
           return;
       }

       const newest = data[data.length-1].rate;
       const oldest = data[0].rate;

       const pct = ((oldest - newest)/newest)*100;

       let arrow = '';
       if (pct > 0) arrow = '▲';
       else if (pct < 0) arrow = '▼';

       this.label.set_text(
           `${base}/${target}: ${newest.toFixed(2)}  ${arrow} ${Math.abs(pct).toFixed(2)}%`
       );

       this.label.set_style(
           pct > 0 ? 'color:#26A269;' :
           pct < 0 ? 'color:#E01B24;' : ''
       );
    }



    _updateCurrencies() {
        // placeholder – loads local file already bundled
        this.label.set_text('Currency list updated');
    }
});

export default class CurrencyExtension extends Extension {
    enable() {
        this._indicator = new CurrencyIndicator(this);

        Main.panel.addToStatusArea(
            this.uuid,
            this._indicator,
            0,
            'right'
        );

        // Force it to index 0 after all extensions load
        Main.panel._rightBox.set_child_at_index(this._indicator, 0);
    }
    disable() {
        if (this._indicator) {
            this._indicator.destroy();
            this._indicator = null;
        }
    }
}
