import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio?version=2.0';
import Gtk from 'gi://Gtk?version=4.0';

import {
    ExtensionPreferences,
    gettext as _,
} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {GSettingsBackend} from './core/gsettingsBackend.js';
import {KeybindingService, type KeybindingSnapshot} from './core/keybindingService.js';
import {createActionRow} from './ui/actionRow.js';

interface CategoryOption {
    id: string;
    title: string;
}

export default class MultiBindPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window: any): void {
        window.set_default_size(900, 680);
        window.set_search_enabled(true);

        const settings = this.getSettings();
        const service = new KeybindingService(new GSettingsBackend());
        const snapshot = service.loadAll();

        this._buildShortcutsPage(window, settings, service, snapshot);
        this._buildOverviewPage(window, settings, snapshot);
    }

    private _buildShortcutsPage(
        window: any,
        settings: any,
        service: KeybindingService,
        snapshot: KeybindingSnapshot
    ): void {
        const page = new Adw.PreferencesPage({
            title: _('Shortcuts'),
            icon_name: 'preferences-desktop-keyboard-shortcuts-symbolic',
        });

        const filterGroup = new Adw.PreferencesGroup({
            title: _('GNOME Keybindings (Read-Only Preview)'),
            description: _(
                'Inspects installed GNOME GSettings schemas without modifying any user shortcuts.'
            ),
        });

        const categories: CategoryOption[] = [
            {id: 'all', title: `${_('All Shortcuts')} (${snapshot.stats.totalActions})`},
            {
                id: 'multi-assigned',
                title: `${_('Multiple Bindings')} (${snapshot.stats.assignedMultiple})`,
            },
            {id: 'conflicts', title: `${_('Conflicts')} (${snapshot.stats.affectedActions})`},
            ...snapshot.groups.map(g => ({
                id: g.groupId,
                title: `${g.title} (${g.count})`,
            })),
        ];

        const categoryModel = Gtk.StringList.new(categories.map(c => c.title));
        const categoryRow = new Adw.ComboRow({
            title: _('Category'),
            model: categoryModel,
        });
        filterGroup.add(categoryRow);

        const searchRow = new Adw.EntryRow({
            title: _('Filter by action, key, schema, or shortcut'),
        });
        filterGroup.add(searchRow);
        page.add(filterGroup);

        let listGroup: any = null;

        const renderList = (): void => {
            if (listGroup) {
                page.remove(listGroup);
                listGroup = null;
            }

            const selectedIndex: number = categoryRow.get_selected();
            const selected = categories[selectedIndex] ?? categories[0];
            const includeStatic: boolean = settings.get_boolean('show-static-bindings');
            const actions = service.filterActions({
                groupId: selected.id,
                query: searchRow.get_text(),
                includeStatic,
            });

            listGroup = new Adw.PreferencesGroup({
                title: selected.title,
                description:
                    actions.length === 0
                        ? _('No matching shortcuts.')
                        : _(`${actions.length} discovered actions`),
            });

            for (const action of actions) {
                const conflicts = service.getConflictsForAction(action.id);
                listGroup.add(createActionRow(action, conflicts));
            }

            page.add(listGroup);
        };

        categoryRow.connect('notify::selected', renderList);
        searchRow.connect('changed', renderList);
        const staticSignalId: number = settings.connect(
            'changed::show-static-bindings',
            renderList
        );
        window.connect('close-request', () => {
            settings.disconnect(staticSignalId);
            return false;
        });

        renderList();
        window.add(page);
    }

    private _buildOverviewPage(
        window: any,
        settings: any,
        snapshot: KeybindingSnapshot
    ): void {
        const page = new Adw.PreferencesPage({
            title: _('Overview'),
            icon_name: 'preferences-system-symbolic',
        });

        const settingsGroup = new Adw.PreferencesGroup({
            title: _('Extension Settings'),
        });

        const indicatorRow = new Adw.SwitchRow({
            title: _('Show top bar indicator'),
            subtitle: _('Display a quick-access MultiBind menu in the GNOME top bar'),
        });
        settings.bind(
            'show-indicator',
            indicatorRow,
            'active',
            Gio.SettingsBindFlags.DEFAULT
        );
        settingsGroup.add(indicatorRow);

        const staticRow = new Adw.SwitchRow({
            title: _('Show static hardware bindings'),
            subtitle: _('Include read-only media-keys *-static bindings for conflict visibility'),
        });
        settings.bind(
            'show-static-bindings',
            staticRow,
            'active',
            Gio.SettingsBindFlags.DEFAULT
        );
        settingsGroup.add(staticRow);
        page.add(settingsGroup);

        const statsGroup = new Adw.PreferencesGroup({
            title: _('Discovery Summary'),
            description: _('Live read-only snapshot from installed GNOME GSettings schemas'),
        });

        const statsRows: Array<[string, string]> = [
            [_('Total discovered actions'), String(snapshot.stats.totalActions)],
            [_('Multi-binding capable (as)'), String(snapshot.stats.multiCapable)],
            [_('Static hardware bindings'), String(snapshot.stats.staticReadonly)],
            [_('Single-binding only (s)'), String(snapshot.stats.singleOnly)],
            [_('Actions with 2+ bindings'), String(snapshot.stats.assignedMultiple)],
            [_('Conflicting accelerators'), String(snapshot.stats.conflictingAccelerators)],
        ];

        for (const [title, value] of statsRows) {
            const row = new Adw.ActionRow({title});
            const valueLabel = new Gtk.Label({
                label: value,
                valign: Gtk.Align.CENTER,
            });
            valueLabel.add_css_class('dim-label');
            row.add_suffix(valueLabel);
            statsGroup.add(row);
        }
        page.add(statsGroup);

        const limitsGroup = new Adw.PreferencesGroup({
            title: _('Known GNOME Schema Limitations'),
        });
        const limitations: Array<[string, string]> = [
            [
                _('Custom shortcuts'),
                _('custom-keybinding uses a single string (s) and cannot store multiple bindings per entry.'),
            ],
            [
                _('Mutter single-key bindings'),
                _('overlay-key and locate-pointer-key use a single string (s) in org.gnome.mutter.'),
            ],
            [
                _('Global Shortcuts Portal'),
                _('org.gnome.settings-daemon.global-shortcuts is managed by xdg-desktop-portal.'),
            ],
        ];
        for (const [title, subtitle] of limitations) {
            limitsGroup.add(new Adw.ActionRow({title, subtitle}));
        }
        page.add(limitsGroup);

        window.add(page);
    }
}
