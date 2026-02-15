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

// Custom Cairo-based line chart widget
const LineChart = GObject.registerClass(
class LineChart extends St.DrawingArea {
  _init(data, width = 500, height = 250) {
    super._init({ width, height, style_class: 'currency-line-chart' });
    this._data = data;
    this._width = width;
    this._height = height;
    this.connect('repaint', this._onRepaint.bind(this));
  }

  _formatXAxisLabel(dateStr) {
    // Default: Month Year
    const dt = GLib.DateTime.new_from_iso8601(dateStr + 'T00:00:00', null);
    const month = dt.format('%b'); // Jan, Feb
    const year = dt.format('%Y');
    return `${month} ${year}`;
  }

  _onRepaint(area) {
    const cr = area.get_context();
    const [width, height] = area.get_surface_size();

    cr.setSourceRGBA(0.1, 0.1, 0.1, 0.9);
    cr.rectangle(0, 0, width, height);
    cr.fill();

    if (!this._data || this._data.length < 2) return;

    const padding = { top: 20, right: 20, bottom: 60, left: 70 };
    const chartWidth = width - padding.left - padding.right;
    const chartHeight = height - padding.top - padding.bottom;

    const validData = this._data.filter(d => d.rate !== undefined && d.rate !== null);
    if (validData.length < 2) return;

    const rates = validData.map(d => d.rate);
    const minRate = Math.min(...rates);
    const maxRate = Math.max(...rates);
    const range = maxRate - minRate;
    const pad = range * 0.1;

    // Draw axes
    cr.setSourceRGBA(1, 1, 1, 1); // white axes
    cr.setLineWidth(1);
    cr.moveTo(padding.left, padding.top);
    cr.lineTo(padding.left, height - padding.bottom);
    cr.lineTo(width - padding.right, height - padding.bottom);
    cr.stroke();

    // Y-axis labels
    const ySteps = 5;
    for (let i = 0; i <= ySteps; i++) {
      const y = padding.top + (i * chartHeight / ySteps);
      const value = maxRate + pad - (i * (range + 2 * pad) / ySteps);

      cr.setSourceRGBA(1, 1, 1, 1); // white
      cr.setFontSize(10);
      cr.moveTo(5, y + 4);
      cr.showText(value.toFixed(2));

      cr.setSourceRGBA(1, 1, 1, 0.3); // grid line
      cr.setLineWidth(0.5);
      cr.moveTo(padding.left, y);
      cr.lineTo(width - padding.right, y);
      cr.stroke();
    }

    // Vertical grid & X-axis labels
    validData.forEach((p, i) => {
      const x = padding.left + (i * chartWidth / (validData.length - 1));
      cr.setSourceRGBA(1, 1, 1, 0.3);
      cr.moveTo(x, padding.top);
      cr.lineTo(x, height - padding.bottom);
      cr.stroke();

      const label = this._formatXAxisLabel(p.date);
      cr.setSourceRGBA(1, 1, 1, 1);
      cr.setFontSize(10);
      cr.moveTo(x - 15, height - padding.bottom + 15);
      cr.showText(label);
    });

    // Draw line
    cr.setSourceRGBA(0.5, 0.8, 1, 1);
    cr.setLineWidth(2);
    validData.forEach((p, i) => {
      const x = padding.left + (i * chartWidth / (validData.length - 1));
      const y = padding.top + ((maxRate + pad - p.rate) * chartHeight / (range + 2 * pad));
      if (i === 0) cr.moveTo(x, y); else cr.lineTo(x, y);
    });
    cr.stroke();

    // Draw points
    cr.setSourceRGBA(0.3, 0.6, 1, 1);
    validData.forEach((p, i) => {
      const x = padding.left + (i * chartWidth / (validData.length - 1));
      const y = padding.top + ((maxRate + pad - p.rate) * chartHeight / (range + 2 * pad));
      cr.arc(x, y, 3, 0, 2 * Math.PI);
      cr.fill();
    });

    // Title
    cr.setSourceRGBA(1, 1, 1, 1);
    cr.setFontSize(12);
    const title = `${validData[0].date} to ${validData[validData.length-1].date}`;
    const ext = cr.textExtents(title);
    cr.moveTo((width - ext.width)/2, padding.top - 5);
    cr.showText(title);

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

    const layout = new St.BoxLayout({ style_class: 'panel-status-menu-box' });
    this.label = new St.Label({ text: 'Loading...', y_align: Clutter.ActorAlign.CENTER });
    this._differenceIcon = new St.Icon({ style_class: 'system-status-icon', y_align: Clutter.ActorAlign.CENTER, visible: false });
    this._differenceLabel = new St.Label({ y_align: Clutter.ActorAlign.CENTER, style: 'margin-left: 2px;', visible: false });
    layout.add_child(this.label);
    layout.add_child(this._differenceIcon);
    layout.add_child(this._differenceLabel);
    this.add_child(layout);

    this._chartItem = new PopupMenuItem('', { reactive: false, can_focus: false });
    this._chartContainer = new St.BoxLayout({ vertical: true, style: 'padding: 10px;' });
    this._chartItem.add_child(this._chartContainer);
    this.menu.addMenuItem(this._chartItem);

    this._lineChart = new LineChart([], 500, 250);
    this._chartContainer.add_child(this._lineChart);
    this.menu.addMenuItem(new PopupSeparatorMenuItem());

    // Refresh
    const refreshItem = new PopupMenuItem('Refresh');
    refreshItem.connect('activate', () => this._updateExchangeRate());
    this.menu.addMenuItem(refreshItem);

    // Update currency list
    const updateItem = new PopupMenuItem('Update Currency List');
    updateItem.connect('activate', () => this._updateCurrencyList());
    this.menu.addMenuItem(updateItem);

    // Preferences
    const prefsItem = new PopupMenuItem('Preferences');
    prefsItem.connect('activate', () => {
      const { Util } = imports.misc;
      Util.spawn(['gnome-extensions', 'prefs', this._extension.metadata.uuid]);
    });
    this.menu.addMenuItem(new PopupSeparatorMenuItem());
    this.menu.addMenuItem(prefsItem);

    this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 30*60, () => {
      this._updateExchangeRate(); return GLib.SOURCE_CONTINUE;
    });

    this._updateExchangeRate();
  }

  async _updateExchangeRate() {
    try {
      const base = this._settings.get_string('base-currency');
      const target = this._settings.get_string('target-currency');
      if (!base || !target) { this.label.set_text('Config Error'); return; }

      const dates = [];
      const today = GLib.DateTime.new_now_local();
      const steps = [0, 90, 180, 270, 360]; // 5 points ~3 months apart
      steps.forEach(s => dates.push(today.add_days(-s).format('%Y-%m-%d')));

      const promises = dates.map(date => {
        const url = `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${date}/v1/currencies/${base}.min.json`;
        return fetchJSON(this._extension._httpSession, url);
      });

      const results = await Promise.all(promises);

      const todayRate = results[0]?.[base]?.[target];
      if (todayRate === undefined) { this.label.set_text('Not supported yet'); return; }

      this.label.set_text(`${base.toUpperCase()}/${target.toUpperCase()}: ${todayRate.toFixed(2)}`);

      // Percentage change over 1 year (360 days)
      const prevRate = results[4]?.[base]?.[target];
      if (prevRate !== undefined) {
        const diff = todayRate - prevRate;
        const percent = (diff / prevRate) * 100;
        this._differenceIcon.visible = true;
        this._differenceLabel.visible = true;
        this._differenceLabel.text = percent.toFixed(2) + '%';
        this._differenceIcon.icon_name = diff>0 ? 'go-up-symbolic' : diff<0 ? 'go-down-symbolic' : 'go-next-symbolic';
        this._differenceIcon.style = diff>0 ? 'color: #26A269' : diff<0 ? 'color: #E01B24' : 'color: #888';
      } else { this._differenceIcon.visible = false; this._differenceLabel.visible = false; }

      const historicalRates = results.map((r,i) => ({
        date: dates[i],
        rate: r[base]?.[target]!==undefined ? parseFloat(r[base][target].toFixed(2)) : null
      })).reverse(); // oldest -> newest

      this._lineChart.updateData(historicalRates);

      // X-axis labels format
      this._lineChart._formatXAxisLabel = dateStr => {
        const dt = GLib.DateTime.new_from_iso8601(dateStr+'T00:00:00', null);
        return `${dt.format('%b')} ${dt.format('%Y')}`;
      };

    } catch(e) {
      if(e.message!=='Request was cancelled.') {
        console.error(`[CurrencyConverter] Failed to update rate: ${e}`);
        this.label.set_text('Error');
        this._lineChart.updateData([]);
      }
    }
  }

  async _updateCurrencyList() {
    Main.notify('Currency Converter', 'Updating currency list...');
    try {
      const url = 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies.min.json';
      const data = await fetchJSON(this._extension._httpSession, url);
      const filePath = `${this._extension.path}/currencies.min.json`;
      saveJSON(filePath, data);
      Main.notify('Currency Converter', 'Currency list updated!');
    } catch(e) {
      console.error(e);
      Main.notify('Currency Converter', 'Failed to update currency list.');
    }
  }

  destroy() {
    if(this._timerId) GLib.source_remove(this._timerId);
    super.destroy();
  }
});

export default class CurrencyConverterExtension extends Extension {
  enable() {
    this._httpSession = new Soup.Session();
    this._indicator = new CurrencyIndicator(this);
    Main.panel.addToStatusArea(this.uuid, this._indicator);
  }

  disable() {
    if(this._httpSession) this._httpSession = null;
    if(this._indicator) { this._indicator.destroy(); this._indicator=null; }
  }
}

