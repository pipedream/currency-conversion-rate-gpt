import GObject from 'gi://GObject';
import GLib from 'gi://GLib';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Soup from 'gi://Soup?version=3.0';
import * as Cairo from 'gi://cairo';

import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import { PopupMenuItem, PopupSeparatorMenuItem } from 'resource:///org/gnome/shell/ui/popupMenu.js';

import { fetchJSON, saveJSON } from './convenience.js';

const LineChart = GObject.registerClass(
class LineChart extends St.DrawingArea {
  _init(data, width = 400, height = 200) {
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

    if (this._data.length < 2) return;

    const pad = {top: 20, right: 20, bottom: 60, left: 70};
    const chartWidth = width - pad.left - pad.right;
    const chartHeight = height - pad.top - pad.bottom;

    const validData = this._data.filter(d => d.rate !== undefined);
    if (validData.length < 2) return;

    const rates = validData.map(d => d.rate);
    const minRate = Math.min(...rates);
    const maxRate = Math.max(...rates);
    const range = maxRate - minRate;
    const padding = range * 0.1;

    // Axes
    cr.setSourceRGBA(0.5,0.5,0.5,1);
    cr.setLineWidth(1);
    cr.moveTo(pad.left, pad.top);
    cr.lineTo(pad.left, height - pad.bottom);
    cr.moveTo(pad.left, height - pad.bottom);
    cr.lineTo(width - pad.right, height - pad.bottom);
    cr.stroke();

    // Y-axis labels
    cr.setSourceRGBA(0.8,0.8,0.8,1);
    cr.selectFontFace("Sans", Cairo.FONT_SLANT_NORMAL, Cairo.FONT_WEIGHT_NORMAL);
    cr.setFontSize(10);
    const ySteps = 5;
    for (let i=0; i<=ySteps; i++) {
      const y = pad.top + i*chartHeight/ySteps;
      const value = maxRate + padding - i*(range + 2*padding)/ySteps;
      cr.moveTo(5, y+4);
      cr.showText(value.toFixed(2));
      cr.setSourceRGBA(0.3,0.3,0.3,0.5);
      cr.setLineWidth(0.5);
      cr.moveTo(pad.left, y);
      cr.lineTo(width - pad.right, y);
      cr.stroke();
    }

    // Vertical grid lines
    validData.forEach((_, i)=>{
      const x = pad.left + i*chartWidth/(validData.length-1);
      cr.setSourceRGBA(0.3,0.3,0.3,0.3);
      cr.setLineWidth(0.5);
      cr.moveTo(x, pad.top);
      cr.lineTo(x, height - pad.bottom);
      cr.stroke();
    });

    // Line chart
    cr.setSourceRGBA(0.5,0.8,1,1);
    cr.setLineWidth(2);
    validData.forEach((p, i)=>{
      const x = pad.left + i*chartWidth/(validData.length-1);
      const y = pad.top + ((maxRate+padding - p.rate)*chartHeight/(range + 2*padding));
      if (i===0) cr.moveTo(x,y); else cr.lineTo(x,y);
    });
    cr.stroke();

    // Data points
    cr.setSourceRGBA(0.3,0.6,1,1);
    validData.forEach((p,i)=>{
      const x = pad.left + i*chartWidth/(validData.length-1);
      const y = pad.top + ((maxRate+padding - p.rate)*chartHeight/(range + 2*padding));
      cr.arc(x,y,3,0,2*Math.PI);
      cr.fill();
    });

    // X-axis labels
    cr.setSourceRGBA(0.8,0.8,0.8,1);
    cr.selectFontFace("Sans", Cairo.FONT_SLANT_NORMAL, Cairo.FONT_WEIGHT_NORMAL);
    cr.setFontSize(10);
    validData.forEach((p,i)=>{
      const x = pad.left + i*chartWidth/(validData.length-1);
      const label = this._formatXAxisLabel(p.date);
      cr.moveTo(x-15, height - pad.bottom + 20);
      cr.showText(label);
    });

    // Title
    cr.setSourceRGBA(0.9,0.9,0.9,1);
    cr.setFontSize(12);
    const title = `${validData[0].date} to ${validData[validData.length-1].date}`;
    const ext = cr.textExtents(title);
    cr.moveTo((width-ext.width)/2, pad.top-5);
    cr.showText(title);

    cr.$dispose();
  }

  updateData(data){
    this._data = data;
    this.queue_repaint();
  }

  _formatXAxisLabel(dateStr){
    const dt = GLib.DateTime.new_from_iso8601(dateStr+'T00:00:00', null);
    return dt.format('%b %Y');
  }
});

const CurrencyIndicator = GObject.registerClass(
class CurrencyIndicator extends PanelMenu.Button {
  _init(ext){
    super._init(0.0,'Currency Converter');
    this._extension = ext;
    this._settings = this._extension.getSettings();

    const box = new St.BoxLayout({ style_class:'panel-status-menu-box'});
    this.label = new St.Label({ text:'Loading...', y_align:Clutter.ActorAlign.CENTER });
    this._diffIcon = new St.Icon({ style_class:'system-status-icon', y_align:Clutter.ActorAlign.CENTER, style:'margin-left:5px;', visible:false });
    this._diffLabel = new St.Label({ y_align:Clutter.ActorAlign.CENTER, style:'margin-left:2px;', visible:false });
    box.add_child(this.label);
    box.add_child(this._diffIcon);
    box.add_child(this._diffLabel);
    this.add_child(box);

    this._chartItem = new PopupMenuItem('', {reactive:false, can_focus:false});
    this._chartContainer = new St.BoxLayout({ vertical:true, style:'padding:10px;' });
    this._chartItem.add_child(this._chartContainer);
    this.menu.addMenuItem(this._chartItem);

    this._lineChart = new LineChart([],500,250);
    this._chartContainer.add_child(this._lineChart);

    this.menu.addMenuItem(new PopupSeparatorMenuItem());

    const refresh = new PopupMenuItem('Refresh');
    refresh.connect('activate',()=>this._updateExchangeRate());
    this.menu.addMenuItem(refresh);

    const updateCurrencies = new PopupMenuItem('Update Currency List');
    updateCurrencies.connect('activate',()=>this._updateCurrencyList());
    this.menu.addMenuItem(updateCurrencies);

    // Preferences menu item
    const prefsItem = new PopupMenuItem('Preferences');
    prefsItem.connect('activate', () => {
      const Gio = imports.gi.Gio;
      const AppInfo = Gio.AppInfo;
      const path = `${this._extension.path}/prefs.js`;
      try {
        const app = AppInfo.get_default_for_uri(`file://${path}`, false);
        if(app) app.launch([], null);
      } catch(e){
        Main.notify('Currency Converter','Failed to open Preferences.');
        console.error(e);
      }
    });
    this.menu.addMenuItem(new PopupSeparatorMenuItem());
    this.menu.addMenuItem(prefsItem);

    this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT,30*60,()=>{this._updateExchangeRate(); return GLib.SOURCE_CONTINUE;});
    this._updateExchangeRate();
  }

  async _updateExchangeRate(){
    try{
      const base = this._settings.get_string('base-currency');
      const target = this._settings.get_string('target-currency');
      if(!base||!target){ this.label.set_text('Config Error'); return; }

      const dates = [];
      const today = GLib.DateTime.new_now_local();
      const steps = [0,90,180,270,360];
      for(const s of steps){ const d=today.add_days(-s); dates.push(d.format('%Y-%m-%d')); }

      const results = await Promise.all(dates.map(date=>{
        const url = `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${date}/v1/currencies/${base}.min.json`;
        return fetchJSON(this._extension._httpSession,url);
      }));

      const todayRate = results[0]?.[base]?.[target];
      if(todayRate===undefined){ this.label.set_text('Not supported yet'); return; }
      this.label.set_text(`${base.toUpperCase()}/${target.toUpperCase()}: ${todayRate.toFixed(2)}`);

      const prevRate = results[1]?.[base]?.[target];
      if(prevRate!==undefined) this._updateDifferenceIndicator(todayRate-prevRate);
      else { this._diffIcon.visible=false; this._diffLabel.visible=false; }

      const historicalRates = results.map((res,i)=>{
        const r=res[base]?.[target]; 
        return {date:dates[i], rate:r!==undefined ? parseFloat(r.toFixed(2)) : null};
      }).reverse();
      this._lineChart.updateData(historicalRates);

    }catch(e){
      if(e.message!=='Request was cancelled.'){ console.error(e); this.label.set_text('Error'); this._lineChart.updateData([]);}
    }
  }

  async _updateCurrencyList(){
    Main.notify('Currency Converter','Updating currency list...');
    try{
      const url='https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies.min.json';
      const data=await fetchJSON(this._extension._httpSession,url);
      saveJSON(`${this._extension.path}/currencies.min.json`,data);
      Main.notify('Currency Converter','Currency list updated successfully!');
    }catch(e){ console.error(e); Main.notify('Currency Converter','Failed to update currency list.'); }
  }

  _updateDifferenceIndicator(diff){
    this._diffIcon.visible=true; this._diffLabel.visible=true;
    if(diff>0.00001){ this._diffIcon.icon_name='go-up-symbolic'; this._diffIcon.style='color:#26A269;margin-left:5px;'; }
    else if(diff<-0.00001){ this._diffIcon.icon_name='go-down-symbolic'; this._diffIcon.style='color:#E01B24;margin-left:5px;'; }
    else{ this._diffIcon.icon_name='go-next-symbolic'; this._diffIcon.style='color:#888;margin-left:5px;'; }
    this._diffLabel.text=Math.abs(diff).toFixed(2);
  }

  destroy(){
    if(this._timerId){ GLib.source_remove(this._timerId); this._timerId=null; }
    super.destroy();
  }
});

export default class CurrencyConverterExtension extends Extension{
  enable(){
    this._httpSession=new Soup.Session();
    this._indicator=new CurrencyIndicator(this);
    Main.panel.addToStatusArea(this.uuid,this._indicator);
  }

  disable(){
    if(this._indicator){ this._indicator.destroy(); this._indicator=null; }
    this._httpSession=null;
  }
}

