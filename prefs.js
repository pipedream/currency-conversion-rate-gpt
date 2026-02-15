import Gtk from 'gi://Gtk';
import Adw from 'gi://Adw';
import GObject from 'gi://GObject';
import Gio from 'gi://Gio';

const CurrencyPrefsPage = GObject.registerClass(
class CurrencyPrefsPage extends Adw.PreferencesPage {
    _init(settings, extensionPath) {
        super._init({
            title: 'Currency Settings',
            icon_name: 'dialog-information-symbolic',
        });

        this._settings = settings;
        this._extensionPath = extensionPath;

        const group = new Adw.PreferencesGroup({
            title: 'Currency Selection',
            description: 'Choose your base and target currencies',
        });
        this.add(group);

        this._baseRow = new Adw.ComboRow({
            title: 'Base Currency',
            subtitle: 'E.g. USD',
        });
        group.add(this._baseRow);

        this._targetRow = new Adw.ComboRow({
            title: 'Target Currency',
            subtitle: 'E.g. ZAR',
        });
        group.add(this._targetRow);

        this._loadCurrencies();
    }

    _loadCurrencies() {
        const filePath = `${this._extensionPath}/currencies.min.json`;
        let data;

        try {
            const file = Gio.File.new_for_path(filePath);
            const [ok, contents] = file.load_contents(null);
            if (ok) {
                const decoder = new TextDecoder('utf-8');
                data = JSON.parse(decoder.decode(contents));
            } else {
                throw new Error('Local file not found');
            }
        } catch (e) {
            console.warn(`[CurrencyConverter] ${e}. Fetching latest currencies from CDN...`);
            try {
                const xhr = new XMLHttpRequest();
                xhr.open('GET', 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies.min.json', false);
                xhr.send();
                if (xhr.status === 200) {
                    data = JSON.parse(xhr.responseText);
                    // Save locally for next time
                    const file = Gio.File.new_for_path(filePath);
                    file.replace_contents(xhr.responseText, null, false, Gio.FileCreateFlags.NONE, null);
                } else {
                    throw new Error(`HTTP ${xhr.status}`);
                }
            } catch (err) {
                console.error('[CurrencyConverter] Failed to fetch currency list', err);
                this._baseRow.set_sensitive(false);
                this._targetRow.set_sensitive(false);
                this._baseRow.set_subtitle('Failed to load currency list.');
                this._targetRow.set_subtitle('Extension might be broken.');
                return;
            }
        }

        // Populate dropdowns
        const currencies = Object.keys(data).sort();
        const model = Gtk.StringList.new(currencies.map(c => c.toUpperCase()));
        this._baseRow.set_model(model);
        this._targetRow.set_model(model);

        const currentBase = this._settings.get_string('base-currency');
        const currentTarget = this._settings.get_string('target-currency');

        const baseIndex = currencies.indexOf(currentBase.toLowerCase());
        if (baseIndex >= 0) this._baseRow.set_selected(baseIndex);

        const targetIndex = currencies.indexOf(currentTarget.toLowerCase());
        if (targetIndex >= 0) this._targetRow.set_selected(targetIndex);

        this._baseRow.connect('notify::selected', () => {
            const selected = currencies[this._baseRow.get_selected()];
            if (selected) this._settings.set_string('base-currency', selected);
        });

        this._targetRow.connect('notify::selected', () => {
            const selected = currencies[this._targetRow.get_selected()];
            if (selected) this._settings.set_string('target-currency', selected);
        });
    }
});

export default class CurrencyConverterPreferences {
    fillPreferencesWindow(window) {
        try {
            const settings = new Gio.Settings({ schema_id: 'org.gnome.shell.extensions.currency-conversion-rate' });
            const page = new CurrencyPrefsPage(settings, window._extensionPath || '');
            window.add(page);
        } catch (e) {
            console.error('[CurrencyConverter] Failed to load preferences', e);
        }
    }
}

