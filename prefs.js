'use strict';

import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class CurrencyPrefs extends ExtensionPreferences {

    fillPreferencesWindow(window) {

        const settings = this.getSettings();
        const extensionPath = this.path;

        const page = new Adw.PreferencesPage();
        const group = new Adw.PreferencesGroup({
            title: 'Currencies'
        });

        const baseRow = new Adw.ComboRow({
            title: 'Base Currency'
        });

        const targetRow = new Adw.ComboRow({
            title: 'Target Currency'
        });

        const baseModel = new Gtk.StringList();
        const targetModel = new Gtk.StringList();

        const filePath = GLib.build_filenamev([extensionPath, 'currencies.min.json']);

        try {
            const file = Gio.File.new_for_path(filePath);
            const [, contents] = file.load_contents(null);
            const list = JSON.parse(new TextDecoder().decode(contents));

            list.forEach(c => {
                baseModel.append(c.code);
                targetModel.append(c.code);
            });

        } catch (e) {
            baseModel.append('Failed to load currency list');
            targetModel.append('Extension might be broken');
        }

        baseRow.model = baseModel;
        targetRow.model = targetModel;

        const baseIndex = [...Array(baseModel.get_n_items()).keys()]
            .find(i => baseModel.get_string(i) === settings.get_string('base-currency'));

        const targetIndex = [...Array(targetModel.get_n_items()).keys()]
            .find(i => targetModel.get_string(i) === settings.get_string('target-currency'));

        if (baseIndex >= 0)
            baseRow.selected = baseIndex;

        if (targetIndex >= 0)
            targetRow.selected = targetIndex;

        baseRow.connect('notify::selected', row => {
            settings.set_string('base-currency',
                baseModel.get_string(row.selected));
        });

        targetRow.connect('notify::selected', row => {
            settings.set_string('target-currency',
                targetModel.get_string(row.selected));
        });

        group.add(baseRow);
        group.add(targetRow);
        page.add(group);
        window.add(page);
    }
}

