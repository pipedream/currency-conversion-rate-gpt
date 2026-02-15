'use strict';

import Gtk from 'gi://Gtk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class CurrencyPrefs extends ExtensionPreferences {

    fillPreferencesWindow(window) {

        const settings = this.getSettings();
        const extensionPath = this.path;

        const page = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 12,
            margin_top: 12,
            margin_bottom: 12,
            margin_start: 12,
            margin_end: 12
        });

        const baseRow = new Gtk.ComboBoxText();
        const targetRow = new Gtk.ComboBoxText();

        const filePath = GLib.build_filenamev([extensionPath,'currencies.min.json']);

        try {
            const file = Gio.File.new_for_path(filePath);
            const [, contents] = file.load_contents(null);
            const list = JSON.parse(new TextDecoder().decode(contents));

            list.forEach(c=>{
                baseRow.append(c.code,c.code);
                targetRow.append(c.code,c.code);
            });

        } catch(e) {
            baseRow.append('ERR','failed to load currency list');
            targetRow.append('ERR','extension might be broken');
        }

        baseRow.set_active_id(settings.get_string('base-currency'));
        targetRow.set_active_id(settings.get_string('target-currency'));

        baseRow.connect('changed', w=>{
            settings.set_string('base-currency', w.get_active_id());
        });

        targetRow.connect('changed', w=>{
            settings.set_string('target-currency', w.get_active_id());
        });

        page.append(new Gtk.Label({label:'Base Currency'}));
        page.append(baseRow);
        page.append(new Gtk.Label({label:'Target Currency'}));
        page.append(targetRow);

        window.add(page);
    }
}

