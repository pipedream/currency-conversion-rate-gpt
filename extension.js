import GObject from 'gi://GObject';
import GLib from 'gi://GLib';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Soup from 'gi://Soup?version=3.0';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';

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
    this._width = width;
    this._height = height;
    this.connect('repaint', this._onRepaint.bind(this));
  }

  _onRepaint(area) {
    const cr = area.get_context();
    const [width, height] = area.get_surface_size();
    cr.setSourceRGBA(0.1, 0.1, 0.1, 0.9);
    cr.rectangle(0, 0, width, height);
    cr.fill();

    const padding = { top: 20, right: 20, bottom: 60, left: 70 };
    const chartWidth = width - padding.left - padding.right;
    const chartHeight = height - padding.top - padding.bottom;

    const validData = this._data.filter(d => d.rate !== undefined);
    if (validData.length < 2) return;

    const rates = validData.map(d => d.rate);
    const minRate = Math.min(...rates);
    const maxRate = Math.max(...rates);
    const rateRange = maxRate - minRate;
    const ratePadding = rateRange * 0.1;

    // Axes
    cr.setSourceRGBA(1, 1, 1, 1); // white
    cr.setLineWidth(1);
    // Y-axis
    cr.moveTo(padding.left, padding.top);
    cr.lineTo(padding.left, height - padding.bottom);
    // X-axis
    cr.moveTo(padding.left, height - padding.bottom);
    cr.lineTo(width - padding.right, height - padding.bottom);
    cr.stroke();

    // Y-axis grid and labels
    cr.setLineWidth(0.5);
    const ySteps = 5;
    const layout = new Pango.Layout(this.get_pango_context());
    layout.set_font_description(Pango.FontDescription.from_string('Sans 10'));
    for (let i = 0; i <= ySteps; i++) {
      const y = padding.top + (i * chartHeight / ySteps);
      const value = maxRate + ratePadding - (i * (rateRange + 2 * ratePadding) / ySteps);
      // grid line
      cr.setSourceRGBA(0.3, 0.3, 0.3, 0.5);
      cr.moveTo(padding.left, y);
      cr.lineTo(width - padding.right, y);
      cr.stroke();
      // label
      cr.setSourceRGBA(1, 1, 1, 1);
      layout.set_text(value.toFixed(2));
      const ext = layout.get_pixel_size();
      PangoCairo.show_layout(cr, layout);
      cr.translate(5, y + 4);
    }

    // Vertical grid
    cr.setSourceRGBA(0.3, 0.3, 0.3, 0.3);
    validData.forEach((_, idx) => {
      const x = padding.left + (idx * chartWidth / (validData.length - 1));
      cr.moveTo(x, padding.top);
      cr.lineTo(x, height - padding.bottom);
      cr.stroke();
    });

    // Line
    cr.setSourceRGBA(0.5, 0.8, 1, 1);
    cr.setLineWidth(2);
    validData.forEach((point, idx) => {
      const x = padding.left + (idx * chartWidth / (validData.length - 1));
      const y = padding.top + ((maxRate + ratePadding - point.rate) * chartHeight / (rateRange + 2 * ratePadding));
      if (idx === 0) cr.moveTo(x, y); else cr.lineTo(x, y);
    });
    cr.stroke();

    // Points
    cr.setSourceRGBA(0.3, 0.6, 1, 1);
    validData.forEach((point, idx) => {
      const x = padding.left + (idx * chartWidth / (validData.length - 1));
      const y = padding.top + ((maxRate + ratePadding - point.rate) * chartHeight / (rateRange + 2 * ratePadding));
      cr.arc(x, y, 3, 0, 2 * Math.PI);
      cr.fill();
    });

    // X-axis labels with Pango
    const labelWidth = 50;
    const availableLabels = Math.floor(chartWidth / labelWidth);
    let labelIndices = [];
    if (availableLabels >= validData.length) labelIndices = validData.map((_, i) => i);
    else {
      labelIndices.push(0, validData.length - 1);
      const step = (validData.length - 1) / (availableLabels - 1);
      for (let i = 1; i < availableLabels - 1; i++) labelIndices.push(Math.round(i * step));
      labelIndices = [...new Set(labelIndices)].sort((a, b) => a - b);
    }

    layout.set_font_description(Pango.FontDescription.from_string('Sans 10'));
    cr.setSourceRGBA(1, 1, 1, 1);
    labelIndices.forEach(idx => {
      const point = validData[idx];
      const x = padding.left + (idx * chartWidth / (validData.length - 1));
      const dt = GLib.DateTime.new_from_iso8601(point.date + 'T00:00:00', null);
      const label = `${dt.format('%b')} ${dt.format('%Y')}`;
      layout.set_text(label);
      const [lw, lh] = layout.get_pixel_size();
      cr.moveTo(x - lw / 2, height - padding.bottom + 15);
      PangoCairo.show_layout(cr, layout);
    });

    // Title
    cr.setSourceRGBA(1, 1, 1, 1);
    cr.setFontSize(12);
    const firstDate = validData[0].date;
    const lastDate = validData[validData.length - 1].date;
    layout.set_text(`${firstDate} to ${lastDate}`);
    const [tw, th] = layout.get_pixel_size();
    cr.moveTo((width - tw) / 2, padding.top - 5);
    PangoCairo.show_layout(cr, layout);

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
    this._differenceIcon = new St.Icon({ style_class: 'system-status-icon', y_align: Clutter.ActorAlign.CENTER, style: 'margin-left:5px;', visible: false });
    this._differenceLabel = new St.Label({ y_align: Clutter.ActorAlign.CENTER, style: 'margin-left:2px;', visible: false });
    indicatorLayout.add_child(this.label);
    indicatorLayout.add_child(this._differenceIcon);
    indicatorLayout.add_child(this._differenceLabel);
    this.add_child(indicatorLayout);

    this._chartItem = new PopupMenuItem('', { reactive: false, can_focus: false });
    this._chartContainer = new St.BoxLayout({ vertical: true, style: 'padding:10px;' });
    this._chartItem.add_child(this._chartContainer);
    this.menu.addMenuItem(this._chartItem);

    this._lineChart = new LineChart([], 500, 250);
    this._chartContainer.add_child(this._lineChart);

    // Menu items
    this.menu.addMenuItem(new PopupSeparatorMenuItem());

    const refreshItem = new PopupMenuItem('Refresh');
    refreshItem.connect('activate', () => this._updateExchangeRate());
    this.menu.addMenuItem(refreshItem);

    const updateCurrenciesItem = new PopupMenuItem('Update Currency List');
    updateCurrenciesItem.connect('activate', () => this._updateCurrencyList());
    this.menu.addMenuItem(updateCurrenciesItem);

    const prefsItem = new PopupMenuItem('Preferences');
    prefsItem.connect('activate', () => Main.notify('Currency Converter', 'Preferences menu is not fully functional.'));
    this.menu.addMenuItem(new PopupSeparatorMenuItem());
    this.menu.addMenuItem(prefsItem);

    this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 30*60, () => { this._updateExchangeRate(); return GLib.SOURCE_CONTINUE; });

    this._updateExchangeRate();
  }

  async _updateExchangeRate() {
    try {
      const base = this._settings.get_string('base-currency');
      const target = this._settings.get_string('target-currency');
      if (!base || !target) { this.label.set_text('Config Error'); return; }

      const dates = [];
      const today = GLib.DateTime.new_now_local();
      const steps = [0, 90, 180, 270, 360]; // ~3 months apart, 5 points
      for (let s of steps) dates.push(today.add_days(-s).format('%Y-%m-%d'));

      const promises = dates.map(d => fetchJSON(this._extension._httpSession, `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${d}/v1/currencies/${base}.min.json`));
      const results = await Promise.all(promises);

      const todayRate = results[0]?.[base]?.[target];
      if (todayRate === undefined) { this.label.set_text('Not supported yet'); return; }
      this.label.set_text(`${base.toUpperCase()}/${target.toUpperCase()}: ${todayRate.toFixed(2)}`);

      const prevRate = results[4]?.[base]?.[target];
      if (prevRate !== undefined) this._updateDifferenceIndicator(todayRate - prevRate);
      else { this._differenceIcon.visible = false; this._differenceLabel.visible = false; }

      const historicalRates = results.map((res, i) => {
        const rate = res[base]?.[target];
        return { date: dates[i], rate: rate !== undefined ? parseFloat(rate.toFixed(2)) : null };
      }).reverse();

      this._lineChart.updateData(historicalRates);

    } catch (e) {
      if (e.message !== 'Request was cancelled.') { console.error(`[CurrencyConverter] ${e}`); this.label.set_text('Error'); this._lineChart.updateData([]); }
    }
  }

  async _updateCurrencyList() {
    try {
      const url = 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies.min.json';
      const data = await fetchJSON(this._extension._httpSession, url);
      const filePath = `${this._extension.path}/currencies.min.json`;
      saveJSON(filePath, data);
      Main.notify('Currency Converter', 'Currency list updated successfully!');
    } catch (e) {
      console.error(`[CurrencyConverter] Failed to update currency list: ${e}`);
      Main.notify('Currency Converter', 'Failed to update currency list.');
    }
  }

  _updateDifferenceIndicator(diff) {
    this._differenceIcon.visible = true;
    this._differenceLabel.visible = true;
    if (diff > 0.00001) { this._differenceIcon.icon_name='go-up-symbolic'; this._differenceIcon.style='color:#26A269;margin-left:5px;'; }
    else if (diff < -0.00001) { this._differenceIcon.icon_name='go-down-symbolic'; this._differenceIcon.style='color:#E01B24;margin-left:5px;'; }
    else { this._differenceIcon.icon_name='go-next-symbolic'; this._differenceIcon.style='color:#888;margin-left:5px;'; }
    this._differenceLabel.text = Math.abs(diff).toFixed(2);
  }

  destroy() {
    if (this._timerId) { GLib.source_remove(this._timerId); this._timerId=null; }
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
    if (this._httpSession) this._httpSession=null;
    if (this._indicator) { this._indicator.destroy(); this._indicator=null; }
  }
}

