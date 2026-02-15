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
    _init(data, width = 300, height = 150) {
      super._init({
        width: width,
        height: height,
        style_class: 'currency-line-chart',
      });

      this._data = data;
      this._width = width;
      this._height = height;

      this.connect('repaint', this._onRepaint.bind(this));
    }

    _onRepaint(area) {
      const cr = area.get_context();
      const [width, height] = area.get_surface_size();

      // Clear background
      cr.setSourceRGBA(0.1, 0.1, 0.1, 0.9);
      cr.rectangle(0, 0, width, height);
      cr.fill();

      if (this._data.length < 2) return;

      const padding = { top: 20, right: 20, bottom: 60, left: 70 };
      const chartWidth = width - padding.left - padding.right;
      const chartHeight = height - padding.top - padding.bottom;

      const validData = this._data.filter((d) => d.rate !== undefined);
      if (validData.length < 2) return;

      // Y-axis scaling
      const rates = validData.map((d) => d.rate);
      const minRate = Math.min(...rates);
      const maxRate = Math.max(...rates);
      const rateRange = maxRate - minRate;
      const ratePadding = rateRange * 0.1;

      // Draw axes
      cr.setSourceRGBA(0.5, 0.5, 0.5, 1);
      cr.setLineWidth(1);
      cr.moveTo(padding.left, padding.top);
      cr.lineTo(padding.left, height - padding.bottom);
      cr.moveTo(padding.left, height - padding.bottom);
      cr.lineTo(width - padding.right, height - padding.bottom);
      cr.stroke();

      // Draw grid lines and Y labels (all white)
      cr.setLineWidth(0.5);
      const ySteps = 5;
      for (let i = 0; i <= ySteps; i++) {
        const y = padding.top + (i * chartHeight) / ySteps;
        const value = maxRate + ratePadding - (i * (rateRange + 2 * ratePadding)) / ySteps;

        // Grid line
        cr.setSourceRGBA(0.3, 0.3, 0.3, 0.5);
        cr.moveTo(padding.left, y);
        cr.lineTo(width - padding.right, y);
        cr.stroke();

        // Label
        cr.setSourceRGBA(1, 1, 1, 1);
        cr.moveTo(5, y + 4);
        cr.showText(value.toFixed(2));
      }

      // Vertical grid lines
      cr.setSourceRGBA(0.3, 0.3, 0.3, 0.3);
      validData.forEach((_, index) => {
        const x = padding.left + (index * chartWidth) / (validData.length - 1);
        cr.moveTo(x, padding.top);
        cr.lineTo(x, height - padding.bottom);
        cr.stroke();
      });

      // Draw line chart
      cr.setSourceRGBA(0.5, 0.8, 1, 1);
      cr.setLineWidth(2);
      validData.forEach((point, index) => {
        const x = padding.left + (index * chartWidth) / (validData.length - 1);
        const y = padding.top + ((maxRate + ratePadding - point.rate) * chartHeight) / (rateRange + 2 * ratePadding);
        if (index === 0) cr.moveTo(x, y);
        else cr.lineTo(x, y);
      });
      cr.stroke();

      // Draw points
      cr.setSourceRGBA(0.3, 0.6, 1, 1);
      validData.forEach((point, index) => {
        const x = padding.left + (index * chartWidth) / (validData.length - 1);
        const y = padding.top + ((maxRate + ratePadding - point.rate) * chartHeight) / (rateRange + 2 * ratePadding);
        cr.arc(x, y, 3, 0, 2 * Math.PI);
        cr.fill();
      });

      // Draw X-axis labels
      cr.setSourceRGBA(1, 1, 1, 1);
      cr.setFontSize(10);
      validData.forEach((point, index) => {
        const x = padding.left + (index * chartWidth) / (validData.length - 1);
        cr.moveTo(x, height - padding.bottom);
        cr.lineTo(x, height - padding.bottom + 5);
        cr.stroke();

        const label = this._formatXAxisLabel(point.date);
        cr.save();
        cr.translate(x - 15, height - padding.bottom + 15); // shift for readability
        cr.showText(label);
        cr.restore();
      });

      // Title
      cr.setSourceRGBA(0.9, 0.9, 0.9, 1);
      cr.setFontSize(12);
      const firstDate = validData[0].date;
      const lastDate = validData[validData.length - 1].date;
      const title = `${firstDate} to ${lastDate}`;
      const titleExtents = cr.textExtents(title);
      cr.moveTo((width - titleExtents.width) / 2, padding.top - 5);
      cr.showText(title);

      cr.$dispose();
    }

    updateData(data) {
      this._data = data;
      this.queue_repaint();
    }

    _formatXAxisLabel(dateStr) {
      try {
        const dt = GLib.DateTime.new_from_iso8601(dateStr + 'T00:00:00', null);
        const month = dt.format('%b');
        const year = dt.format('%Y');
        return `${month} ${year}`;
      } catch {
        return dateStr;
      }
    }
  }
);

const CurrencyIndicator = GObject.registerClass(
  class CurrencyIndicator extends PanelMenu.Button {
    _init(extension) {
      super._init(0.0, 'Currency Converter');
      this._extension = extension;
      this._settings = this._extension.getSettings();

      const indicatorLayout = new St.BoxLayout({ style_class: 'panel-status-menu-box' });
      this.label = new St.Label({ text: 'Loading...', y_align: Clutter.ActorAlign.CENTER });
      this._differenceIcon = new St.Icon({ style_class: 'system-status-icon', y_align: Clutter.ActorAlign.CENTER, visible: false, style: 'margin-left:5px;' });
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

      this.menu.addMenuItem(new PopupSeparatorMenuItem());

      // Refresh item
      const refreshItem = new PopupMenuItem('Refresh');
      refreshItem.connect('activate', () => this._updateExchangeRate());
      this.menu.addMenuItem(refreshItem);

      // Preferences menu item
      const prefsItem = new PopupMenuItem('Preferences');
      prefsItem.connect('activate', () => {
        Main.toggleExtensionPrefs(this._extension.metadata.uuid);
      });
      this.menu.addMenuItem(new PopupSeparatorMenuItem());
      this.menu.addMenuItem(prefsItem);

      // Timer
      this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 30 * 60, () => { this._updateExchangeRate(); return GLib.SOURCE_CONTINUE; });

      this._updateExchangeRate();
    }

    async _updateExchangeRate() {
      try {
        const base = this._settings.get_string('base-currency');
        const target = this._settings.get_string('target-currency');
        if (!base || !target) { this.label.set_text('Config Error'); return; }

        const dates = [];
        const today = GLib.DateTime.new_now_local();
        const steps = [0, 90, 180, 270, 360];
        for (let i = 0; i < steps.length; i++) dates.push(today.add_days(-steps[i]).format('%Y-%m-%d'));

        const promises = dates.map(date => {
          const url = `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${date}/v1/currencies/${base}.min.json`;
          return fetchJSON(this._extension._httpSession, url);
        });

        const results = await Promise.all(promises);
        const todayRate = results[0]?.[base]?.[target];
        if (todayRate === undefined) { this.label.set_text('Not supported yet'); return; }

        this.label.set_text(`${base.toUpperCase()}/${target.toUpperCase()}: ${todayRate.toFixed(2)}`);

        // Difference over ~1 year
        const firstRate = results[results.length - 1]?.[base]?.[target];
        if (firstRate !== undefined) this._updateDifferenceIndicator(todayRate - firstRate);
        else { this._differenceIcon.visible = false; this._differenceLabel.visible = false; }

        const historicalRates = results.map((res, index) => ({
          date: dates[index],
          rate: res[base]?.[target] !== undefined ? parseFloat(res[base][target].toFixed(2)) : null
        })).reverse();

        this._lineChart.updateData(historicalRates);

      } catch (e) {
        if (e.message !== 'Request was cancelled.') {
          console.error(`[CurrencyConverter] Failed to update rate: ${e}`);
          this.label.set_text('Error');
          this._lineChart.updateData([]);
        }
      }
    }

    _updateDifferenceIndicator(diff) {
      this._differenceIcon.visible = true;
      this._differenceLabel.visible = true;

      if (diff > 0.00001) { this._differenceIcon.icon_name = 'go-up-symbolic'; this._differenceIcon.style = 'color:#26A269;margin-left:5px;'; }
      else if (diff < -0.00001) { this._differenceIcon.icon_name = 'go-down-symbolic'; this._differenceIcon.style = 'color:#E01B24;margin-left:5px;'; }
      else { this._differenceIcon.icon_name = 'go-next-symbolic'; this._differenceIcon.style = 'color:#888;margin-left:5px;'; }

      this._differenceLabel.text = Math.abs(diff).toFixed(2);
    }

    destroy() {
      if (this._timerId) { GLib.source_remove(this._timerId); this._timerId = null; }
      if (this._settingsChangedId) { this._settings.disconnect(this._settingsChangedId); this._settingsChangedId = null; }
      super.destroy();
    }
  }
);

export default class CurrencyConverterExtension extends Extension {
  enable() {
    this._httpSession = new Soup.Session();
    this._indicator = new CurrencyIndicator(this);
    Main.panel.addToStatusArea(this.uuid, this._indicator);
  }

  disable() {
    if (this._indicator) { this._indicator.destroy(); this._indicator = null; }
    this._httpSession = null;
  }
}

