import St from 'gi://St';

import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {APP_NAME} from './config.js';
import {GSettingsBackend} from './core/gsettingsBackend.js';
import {KeybindingService} from './core/keybindingService.js';

export default class MultiBindExtension extends Extension {
    private _settings: any = null;
    private _service: KeybindingService | null = null;
    private _indicator: PanelMenu.Button | null = null;
    private _indicatorSignalId: number | null = null;

    enable(): void {
        this._settings = this.getSettings();
        this._service = new KeybindingService(new GSettingsBackend());
        this._indicator = null;

        this._indicatorSignalId = this._settings.connect('changed::show-indicator', () => {
            this._syncIndicator();
        });

        this._syncIndicator();
    }

    disable(): void {
        if (this._indicatorSignalId !== null && this._settings) {
            this._settings.disconnect(this._indicatorSignalId);
            this._indicatorSignalId = null;
        }

        this._destroyIndicator();
        this._service = null;
        this._settings = null;
    }

    private _syncIndicator(): void {
        const visible: boolean = this._settings?.get_boolean('show-indicator') ?? true;
        if (visible)
            this._createIndicator();
        else
            this._destroyIndicator();
    }

    private _createIndicator(): void {
        if (this._indicator)
            return;

        const indicator = new PanelMenu.Button(0.0, APP_NAME, false);
        const icon = new St.Icon({
            icon_name: 'preferences-desktop-keyboard-shortcuts-symbolic',
            style_class: 'system-status-icon multibind-indicator-icon',
        });
        indicator.add_child(icon);

        const summaryItem = new PopupMenu.PopupMenuItem('', {
            reactive: false,
            can_focus: false,
        });
        indicator.menu.addMenuItem(summaryItem);
        indicator.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        const openPrefsItem = new PopupMenu.PopupMenuItem(_('Inspect Shortcuts…'));
        openPrefsItem.connect('activate', () => {
            this.openPreferences();
        });
        indicator.menu.addMenuItem(openPrefsItem);

        indicator.menu.connect('open-state-changed', (_menu: any, isOpen: boolean) => {
            if (!isOpen || !this._service)
                return;
            const {stats} = this._service.loadAll();
            summaryItem.label.text = _(
                `${stats.totalActions} actions · ${stats.assignedMultiple} multi-bound · ${stats.conflictingAccelerators} conflicts`
            );
        });

        Main.panel.addToStatusArea(this.uuid, indicator);
        this._indicator = indicator;
    }

    private _destroyIndicator(): void {
        if (!this._indicator)
            return;
        this._indicator.destroy();
        this._indicator = null;
    }
}
