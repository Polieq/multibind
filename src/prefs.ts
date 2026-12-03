import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio?version=2.0';
import GLib from 'gi://GLib?version=2.0';
import Gtk from 'gi://Gtk?version=4.0';

import {
    ExtensionPreferences,
    gettext as _,
} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {GSettingsBackend} from './core/gsettingsBackend.js';
import type {ActionRecord} from './core/keybindingModel.js';
import {
    KeybindingService,
    type KeybindingSnapshot,
    type MutationResult,
} from './core/keybindingService.js';
import {createActionRow, type ActionRowCallbacks} from './ui/actionRow.js';
import {openShortcutCaptureDialog} from './ui/shortcutCaptureDialog.js';

interface CategoryOption {
    id: string;
    title: string;
}

interface OverviewStatLabels {
    totalActions: any;
    multiCapable: any;
    staticReadonly: any;
    singleOnly: any;
    assignedMultiple: any;
    conflictingAccelerators: any;
}

export default class MultiBindPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window: any): void {
        window.set_default_size(900, 680);
        window.set_search_enabled(true);

        const settings = this.getSettings();
        const service = new KeybindingService(new GSettingsBackend());
        const initialSnapshot = service.loadAll();

        let overviewStatLabels: OverviewStatLabels | null = null;
        let shortcutsController: {
            refresh: (snapshot: KeybindingSnapshot) => void;
            renderList: () => void;
        } | null = null;

        const applySnapshot = (snapshot: KeybindingSnapshot): void => {
            shortcutsController?.refresh(snapshot);
            if (overviewStatLabels)
                this._updateOverviewStats(overviewStatLabels, snapshot);
        };

        shortcutsController = this._buildShortcutsPage(
            window,
            settings,
            service,
            initialSnapshot,
            applySnapshot
        );
        overviewStatLabels = this._buildOverviewPage(
            window,
            settings,
            initialSnapshot
        );

        let refreshTimerId: number | null = null;
        const scheduleRefresh = (): void => {
            if (refreshTimerId !== null)
                GLib.Source.remove(refreshTimerId);

            refreshTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => {
                refreshTimerId = null;
                applySnapshot(service.loadAll());
                return GLib.SOURCE_REMOVE;
            });
        };

        const disposeWatch = service.watch(() => {
            scheduleRefresh();
        });

        const staticSignalId: number = settings.connect(
            'changed::show-static-bindings',
            () => {
                shortcutsController.renderList();
            }
        );

        window.connect('close-request', () => {
            settings.disconnect(staticSignalId);
            disposeWatch();
            if (refreshTimerId !== null) {
                GLib.Source.remove(refreshTimerId);
                refreshTimerId = null;
            }
            return false;
        });
    }

    private _buildCategories(snapshot: KeybindingSnapshot): CategoryOption[] {
        return [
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
    }

    private _showToast(window: any, title: string): void {
        if (typeof window.add_toast === 'function')
            window.add_toast(new Adw.Toast({title, timeout: 3, use_markup: false}));
    }

    private _buildShortcutsPage(
        window: any,
        settings: any,
        service: KeybindingService,
        initialSnapshot: KeybindingSnapshot,
        onSnapshotUpdated: (snapshot: KeybindingSnapshot) => void
    ): {refresh: (snapshot: KeybindingSnapshot) => void; renderList: () => void} {
        const page = new Adw.PreferencesPage({
            title: _('Shortcuts'),
            icon_name: 'preferences-desktop-keyboard-shortcuts-symbolic',
        });

        const filterGroup = new Adw.PreferencesGroup({
            title: _('GNOME Keybindings'),
            description: _(
                'Inspect and edit multi-binding GNOME shortcuts. Expand any editable action to add, remove, or reset shortcuts.'
            ),
        });

        let categories = this._buildCategories(initialSnapshot);
        let selectedCategoryId = categories[0].id;
        let isUpdatingCategories = false;
        const expandedActionIds = new Set<string>();

        const categoryRow = new Adw.ComboRow({
            title: _('Category'),
            model: Gtk.StringList.new(categories.map(c => c.title)),
        });
        filterGroup.add(categoryRow);

        const searchRow = new Adw.EntryRow({
            title: _('Filter by action, key, schema, or shortcut'),
        });
        filterGroup.add(searchRow);
        page.add(filterGroup);

        let listGroup: any = null;

        const handleMutationResult = (
            result: MutationResult,
            successMessage?: string
        ): void => {
            if (!result.ok) {
                this._showToast(window, result.error ?? _('Failed to update shortcut.'));
                return;
            }
            if (successMessage)
                this._showToast(window, successMessage);
            onSnapshotUpdated(result.snapshot);
        };

        const rowCallbacks: ActionRowCallbacks = {
            onAdd: (action: ActionRecord) => {
                openShortcutCaptureDialog({
                    window,
                    action,
                    onCapture: (accel: string) => {
                        const result = service.addBinding(action.id, accel);
                        handleMutationResult(
                            result,
                            `Added shortcut to "${action.title}"`
                        );
                    },
                });
            },
            onRemove: (action: ActionRecord, accel: string) => {
                const result = service.removeBinding(action.id, accel);
                handleMutationResult(result);
            },
            onReset: (action: ActionRecord) => {
                const result = service.resetAction(action.id);
                handleMutationResult(
                    result,
                    `Reset "${action.title}" to default`
                );
            },
            onExpandedChange: (actionId: string, expanded: boolean) => {
                if (expanded)
                    expandedActionIds.add(actionId);
                else
                    expandedActionIds.delete(actionId);
            },
        };

        const renderList = (): void => {
            if (listGroup) {
                page.remove(listGroup);
                listGroup = null;
            }

            const selectedIndex: number = categoryRow.get_selected();
            const selected = categories[selectedIndex] ?? categories[0];
            selectedCategoryId = selected.id;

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
                listGroup.add(
                    createActionRow(action, conflicts, {
                        expanded: expandedActionIds.has(action.id),
                        callbacks: rowCallbacks,
                    })
                );
            }

            page.add(listGroup);
        };

        const refresh = (snapshot: KeybindingSnapshot): void => {
            isUpdatingCategories = true;
            categories = this._buildCategories(snapshot);
            const nextIndex = Math.max(
                0,
                categories.findIndex(c => c.id === selectedCategoryId)
            );
            categoryRow.set_model(Gtk.StringList.new(categories.map(c => c.title)));
            categoryRow.set_selected(nextIndex);
            isUpdatingCategories = false;
            renderList();
        };

        categoryRow.connect('notify::selected', () => {
            if (isUpdatingCategories)
                return;
            renderList();
        });
        searchRow.connect('changed', renderList);

        renderList();
        window.add(page);

        return {refresh, renderList};
    }

    private _updateOverviewStats(
        labels: OverviewStatLabels,
        snapshot: KeybindingSnapshot
    ): void {
        labels.totalActions.set_label(String(snapshot.stats.totalActions));
        labels.multiCapable.set_label(String(snapshot.stats.multiCapable));
        labels.staticReadonly.set_label(String(snapshot.stats.staticReadonly));
        labels.singleOnly.set_label(String(snapshot.stats.singleOnly));
        labels.assignedMultiple.set_label(String(snapshot.stats.assignedMultiple));
        labels.conflictingAccelerators.set_label(
            String(snapshot.stats.conflictingAccelerators)
        );
    }

    private _buildOverviewPage(
        window: any,
        settings: any,
        snapshot: KeybindingSnapshot
    ): OverviewStatLabels {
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
            description: _('Live snapshot from installed GNOME GSettings schemas'),
        });

        const createStatRow = (title: string, value: string): any => {
            const row = new Adw.ActionRow({title});
            const valueLabel = new Gtk.Label({
                label: value,
                valign: Gtk.Align.CENTER,
            });
            valueLabel.add_css_class('dim-label');
            row.add_suffix(valueLabel);
            statsGroup.add(row);
            return valueLabel;
        };

        const labels: OverviewStatLabels = {
            totalActions: createStatRow(
                _('Total discovered actions'),
                String(snapshot.stats.totalActions)
            ),
            multiCapable: createStatRow(
                _('Multi-binding capable (as)'),
                String(snapshot.stats.multiCapable)
            ),
            staticReadonly: createStatRow(
                _('Static hardware bindings'),
                String(snapshot.stats.staticReadonly)
            ),
            singleOnly: createStatRow(
                _('Single-binding only (s)'),
                String(snapshot.stats.singleOnly)
            ),
            assignedMultiple: createStatRow(
                _('Actions with 2+ bindings'),
                String(snapshot.stats.assignedMultiple)
            ),
            conflictingAccelerators: createStatRow(
                _('Conflicting accelerators'),
                String(snapshot.stats.conflictingAccelerators)
            ),
        };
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
        return labels;
    }
}
