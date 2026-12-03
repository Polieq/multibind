import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio?version=2.0';
import GLib from 'gi://GLib?version=2.0';
import Gtk from 'gi://Gtk?version=4.0';

import {
    ExtensionPreferences,
    gettext as _,
} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {parseBackup, serializeBackup} from './core/backupCodec.js';
import {GSettingsBackend} from './core/gsettingsBackend.js';
import {CAPABILITIES, type ActionRecord} from './core/keybindingModel.js';
import {
    KeybindingService,
    type KeybindingSnapshot,
    type MutationResult,
} from './core/keybindingService.js';
import {
    createActionRowController,
    shouldUseExpander,
    type ActionRowCallbacks,
    type ActionRowController,
} from './ui/actionRow.js';
import {openConflictWarningDialog} from './ui/conflictDialog.js';
import {
    createConflictsPage,
    type ConflictsPageController,
} from './ui/conflictsPage.js';
import {createScrollPreserver} from './ui/scrollPreserver.js';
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

interface ActionRowEntry {
    readonly controller: ActionRowController;
    visible: boolean;
}

const IMMEDIATE_VISIBLE_LIMIT = 20;
const REVEAL_BATCH_SIZE = 12;
const REVEAL_INTERVAL_MS = 16;

interface ShortcutsPageController {
    readonly page: any;
    refresh(snapshot: KeybindingSnapshot): void;
    renderList(preserveScroll?: boolean): void;
    focusAction(action: ActionRecord): void;
    dispose(): void;
}

function escapeMarkup(text: string): string {
    return GLib.markup_escape_text(text ?? '', -1);
}

function isDialogDismissed(err: any): boolean {
    return Boolean(
        err &&
            typeof err.matches === 'function' &&
            (err.matches(Gtk.DialogError, Gtk.DialogError.DISMISSED) ||
                err.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
    );
}

function createJsonFileFilters(): {filters: any; defaultFilter: any} {
    const jsonFilter = new Gtk.FileFilter();
    jsonFilter.set_name('JSON Backups (*.json)');
    jsonFilter.add_suffix('json');
    jsonFilter.add_mime_type('application/json');

    const filters = new Gio.ListStore({item_type: Gtk.FileFilter.$gtype});
    filters.append(jsonFilter);

    return {filters, defaultFilter: jsonFilter};
}

function formatBackupFilename(): string {
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    return `multibind-backup-${yyyy}-${mm}-${dd}.json`;
}

export default class MultiBindPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window: any): void {
        window.set_default_size(900, 680);
        window.set_search_enabled(true);

        const settings = this.getSettings();
        const service = new KeybindingService(new GSettingsBackend());
        const initialSnapshot = service.loadAll();

        let windowClosed = false;
        const ioCancellable = new Gio.Cancellable();
        let backupOperationActive = false;
        let overviewStatLabels: OverviewStatLabels | null = null;
        let shortcutsController: ShortcutsPageController | null = null;
        let conflictsController: ConflictsPageController | null = null;

        const applySnapshot = (snapshot: KeybindingSnapshot): void => {
            if (windowClosed)
                return;
            shortcutsController?.refresh(snapshot);
            conflictsController?.refresh(snapshot);
            if (overviewStatLabels)
                this._updateOverviewStats(overviewStatLabels, snapshot);
        };

        const handleMutationResult = (
            result: MutationResult,
            successMessage?: string
        ): void => {
            if (windowClosed)
                return;
            if (!result.ok) {
                this._showToast(window, result.error ?? _('Failed to update shortcut.'));
                return;
            }
            if (successMessage)
                this._showToast(window, successMessage);
            applySnapshot(result.snapshot);
        };

        shortcutsController = this._buildShortcutsPage(
            window,
            settings,
            service,
            initialSnapshot,
            handleMutationResult
        );

        conflictsController = createConflictsPage(window, initialSnapshot, {
            onNavigateToAction: (action: ActionRecord) => {
                if (
                    action.capability === CAPABILITIES.STATIC_READONLY &&
                    !settings.get_boolean('show-static-bindings')
                ) {
                    settings.set_boolean('show-static-bindings', true);
                }
                shortcutsController?.focusAction(action);
                if (shortcutsController && typeof window.set_visible_page === 'function')
                    window.set_visible_page(shortcutsController.page);
            },
            onRemoveBinding: (action: ActionRecord, accel: string) => {
                const result = service.removeBinding(action.id, accel);
                handleMutationResult(
                    result,
                    `Removed shortcut from "${action.title}"`
                );
            },
        });
        window.add(conflictsController.page);

        overviewStatLabels = this._buildOverviewPage(
            window,
            settings,
            service,
            initialSnapshot,
            () => windowClosed,
            ioCancellable,
            () => backupOperationActive,
            (active: boolean) => {
                backupOperationActive = active;
            },
            applySnapshot
        );

        let refreshTimerId: number | null = null;
        const scheduleRefresh = (): void => {
            if (windowClosed)
                return;
            if (refreshTimerId !== null)
                GLib.Source.remove(refreshTimerId);

            refreshTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => {
                refreshTimerId = null;
                if (!windowClosed)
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
                if (!windowClosed)
                    shortcutsController?.renderList(true);
            }
        );

        window.connect('close-request', () => {
            windowClosed = true;
            ioCancellable.cancel();
            settings.disconnect(staticSignalId);
            disposeWatch();
            shortcutsController?.dispose();
            conflictsController?.dispose();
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
        handleMutationResult: (result: MutationResult, successMessage?: string) => void
    ): ShortcutsPageController {
        const page = new Adw.PreferencesPage({
            title: _('Shortcuts'),
            icon_name: 'preferences-desktop-keyboard-shortcuts-symbolic',
        });

        const scrollPreserver = createScrollPreserver(page, window);

        const filterGroup = new Adw.PreferencesGroup({
            title: _('GNOME Keybindings'),
            description: _(
                'Inspect and edit multi-binding GNOME shortcuts. Expand any editable action to add, remove, or reset shortcuts.'
            ),
        });

        let categories = this._buildCategories(initialSnapshot);
        let selectedCategoryId = categories[0].id;
        let suppressFilterSignals = false;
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

        const listGroup = new Adw.PreferencesGroup();
        page.add(listGroup);
        let allRows: ActionRowEntry[] = [];
        const rowByActionId = new Map<string, ActionRowEntry>();
        let lastListTitle: string | null = null;
        let lastListDescription: string | null = null;
        let revealTimerId: number | null = null;
        let pendingReveal: ActionRowEntry[] = [];
        let pendingRevealIndex = 0;

        const cancelPendingReveal = (): void => {
            if (revealTimerId !== null) {
                GLib.Source.remove(revealTimerId);
                revealTimerId = null;
            }
            pendingReveal = [];
            pendingRevealIndex = 0;
        };

        const schedulePendingReveal = (): void => {
            if (pendingRevealIndex >= pendingReveal.length || revealTimerId !== null)
                return;

            revealTimerId = GLib.timeout_add(
                GLib.PRIORITY_LOW,
                REVEAL_INTERVAL_MS,
                () => {
                    const end = Math.min(
                        pendingRevealIndex + REVEAL_BATCH_SIZE,
                        pendingReveal.length
                    );
                    for (; pendingRevealIndex < end; pendingRevealIndex++) {
                        const entry = pendingReveal[pendingRevealIndex];
                        if (!entry.visible) {
                            entry.visible = true;
                            entry.controller.widget.set_visible(true);
                        }
                    }

                    if (pendingRevealIndex >= pendingReveal.length) {
                        revealTimerId = null;
                        pendingReveal = [];
                        pendingRevealIndex = 0;
                        return GLib.SOURCE_REMOVE;
                    }

                    return GLib.SOURCE_CONTINUE;
                }
            );
        };

        const rowCallbacks: ActionRowCallbacks = {
            onAdd: (action: ActionRecord) => {
                openShortcutCaptureDialog({
                    window,
                    action,
                    onCapture: (accel: string) => {
                        const conflicts = service.findConflictsForAccelerator(
                            accel,
                            action.id
                        );
                        if (conflicts.length === 0) {
                            const result = service.addBinding(action.id, accel);
                            handleMutationResult(
                                result,
                                `Added shortcut to "${action.title}"`
                            );
                            return;
                        }

                        openConflictWarningDialog({
                            window,
                            targetAction: action,
                            accelerator: accel,
                            conflictingActions: conflicts,
                            onDecision: decision => {
                                if (decision === 'keep') {
                                    const result = service.addBinding(action.id, accel);
                                    handleMutationResult(
                                        result,
                                        `Added shortcut to "${action.title}" (kept existing bindings)`
                                    );
                                } else if (decision === 'reassign') {
                                    const result = service.reassignBinding(action.id, accel);
                                    handleMutationResult(
                                        result,
                                        `Reassigned shortcut to "${action.title}"`
                                    );
                                }
                            },
                        });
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

        const syncRows = (snapshot: KeybindingSnapshot): void => {
            const actions = snapshot.actions;
            const sameStructure =
                actions.length === allRows.length &&
                actions.every(
                    (action, idx) =>
                        allRows[idx].controller.actionId === action.id &&
                        allRows[idx].controller.isExpander === shouldUseExpander(action)
                );

            if (sameStructure) {
                for (let i = 0; i < actions.length; i++) {
                    const action = actions[i];
                    const conflicts = service.getConflictsForAction(action.id);
                    allRows[i].controller.update(action, conflicts);
                }
                return;
            }

            for (const entry of allRows)
                listGroup.remove(entry.controller.widget);
            allRows = [];
            rowByActionId.clear();

            for (const action of actions) {
                const conflicts = service.getConflictsForAction(action.id);
                const controller = createActionRowController(action, conflicts, {
                    expanded: expandedActionIds.has(action.id),
                    callbacks: rowCallbacks,
                });
                controller.widget.set_visible(false);
                listGroup.add(controller.widget);
                const entry: ActionRowEntry = {controller, visible: false};
                allRows.push(entry);
                rowByActionId.set(action.id, entry);
            }
        };

        const applyFilter = (
            preserveScroll = false,
            progressive = !preserveScroll
        ): void => {
            cancelPendingReveal();

            const doUpdate = (): void => {
                const selectedIndex: number = categoryRow.get_selected();
                const selected = categories[selectedIndex] ?? categories[0];
                selectedCategoryId = selected.id;

                const includeStatic: boolean = settings.get_boolean('show-static-bindings');
                const actions = service.filterActions({
                    groupId: selected.id,
                    query: searchRow.get_text(),
                    includeStatic,
                });

                const nextTitle = escapeMarkup(selected.title);
                if (nextTitle !== lastListTitle) {
                    lastListTitle = nextTitle;
                    listGroup.set_title(nextTitle);
                }

                const nextDescription = escapeMarkup(
                    actions.length === 0
                        ? _('No matching shortcuts.')
                        : `${actions.length} discovered actions`
                );
                if (nextDescription !== lastListDescription) {
                    lastListDescription = nextDescription;
                    listGroup.set_description(nextDescription);
                }

                const matchingIds = new Set<string>();
                for (const action of actions)
                    matchingIds.add(action.id);

                const deferred: ActionRowEntry[] = [];
                let matchIndex = 0;

                for (const entry of allRows) {
                    const matches = matchingIds.has(entry.controller.actionId);
                    if (!matches) {
                        if (entry.visible) {
                            entry.visible = false;
                            entry.controller.widget.set_visible(false);
                        }
                        continue;
                    }

                    const showImmediately =
                        !progressive || matchIndex < IMMEDIATE_VISIBLE_LIMIT;
                    matchIndex++;

                    if (entry.visible)
                        continue;

                    if (showImmediately) {
                        entry.visible = true;
                        entry.controller.widget.set_visible(true);
                    } else {
                        deferred.push(entry);
                    }
                }

                if (deferred.length > 0) {
                    pendingReveal = deferred;
                    pendingRevealIndex = 0;
                    schedulePendingReveal();
                }
            };

            if (preserveScroll)
                scrollPreserver.preserveDuring(doUpdate, listGroup);
            else
                doUpdate();
        };

        const renderList = (preserveScroll = false): void => {
            applyFilter(preserveScroll, !preserveScroll);
        };

        const refresh = (snapshot: KeybindingSnapshot): void => {
            cancelPendingReveal();
            scrollPreserver.preserveDuring(() => {
                const nextCategories = this._buildCategories(snapshot);
                const categoriesChanged =
                    nextCategories.length !== categories.length ||
                    nextCategories.some(
                        (cat, idx) =>
                            cat.id !== categories[idx].id ||
                            cat.title !== categories[idx].title
                    );

                categories = nextCategories;

                if (categoriesChanged) {
                    suppressFilterSignals = true;
                    const nextIndex = Math.max(
                        0,
                        categories.findIndex(c => c.id === selectedCategoryId)
                    );
                    categoryRow.set_model(
                        Gtk.StringList.new(categories.map(c => c.title))
                    );
                    categoryRow.set_selected(nextIndex);
                    suppressFilterSignals = false;
                }

                syncRows(snapshot);
                applyFilter(false, false);
            }, listGroup);
        };

        const focusAction = (action: ActionRecord): void => {
            cancelPendingReveal();
            suppressFilterSignals = true;
            const targetIndex = categories.findIndex(c => c.id === action.groupId);
            categoryRow.set_selected(targetIndex >= 0 ? targetIndex : 0);
            searchRow.set_text(action.path ? action.title : action.key);
            expandedActionIds.add(action.id);
            rowByActionId.get(action.id)?.controller.setExpanded(true);
            suppressFilterSignals = false;
            applyFilter(false, false);
        };

        categoryRow.connect('notify::selected', () => {
            if (suppressFilterSignals)
                return;
            applyFilter(false, true);
        });
        searchRow.connect('changed', () => {
            if (suppressFilterSignals)
                return;
            applyFilter(false, true);
        });

        syncRows(initialSnapshot);
        applyFilter(false, true);
        window.add(page);

        return {
            page,
            refresh,
            renderList,
            focusAction,
            dispose: () => {
                cancelPendingReveal();
                scrollPreserver.dispose();
            },
        };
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

    private _startExportBackup(
        window: any,
        service: KeybindingService,
        isClosed: () => boolean,
        cancellable: any,
        isBusy: () => boolean,
        setBusy: (active: boolean) => void
    ): void {
        if (isBusy())
            return;
        setBusy(true);

        const {filters, defaultFilter} = createJsonFileFilters();
        const fileDialog = new Gtk.FileDialog({
            title: _('Export Shortcuts Backup'),
            initial_name: formatBackupFilename(),
            filters,
            default_filter: defaultFilter,
        });

        fileDialog.save(window, cancellable, (_dlg: any, res: any) => {
            let file: any;
            try {
                file = fileDialog.save_finish(res);
            } catch (err) {
                setBusy(false);
                if (!isDialogDismissed(err) && !isClosed()) {
                    const msg = err instanceof Error ? err.message : String(err);
                    this._showToast(window, `Export failed: ${msg}`);
                }
                return;
            }

            if (!file || isClosed()) {
                setBusy(false);
                return;
            }

            const jsonText = serializeBackup(service.getSnapshot());
            const bytes = new GLib.Bytes(new TextEncoder().encode(jsonText));

            file.replace_contents_bytes_async(
                bytes,
                null,
                false,
                Gio.FileCreateFlags.REPLACE_DESTINATION,
                cancellable,
                (_f: any, writeRes: any) => {
                    setBusy(false);
                    if (isClosed())
                        return;
                    try {
                        file.replace_contents_finish(writeRes);
                        const name = file.get_basename() ?? 'backup.json';
                        this._showToast(window, `Exported shortcuts backup to ${name}`);
                    } catch (err) {
                        if (!isDialogDismissed(err)) {
                            const msg = err instanceof Error ? err.message : String(err);
                            this._showToast(window, `Failed to write backup: ${msg}`);
                        }
                    }
                }
            );
        });
    }

    private _startImportBackup(
        window: any,
        service: KeybindingService,
        isClosed: () => boolean,
        cancellable: any,
        isBusy: () => boolean,
        setBusy: (active: boolean) => void,
        applySnapshot: (snapshot: KeybindingSnapshot) => void
    ): void {
        if (isBusy())
            return;
        setBusy(true);

        const {filters, defaultFilter} = createJsonFileFilters();
        const fileDialog = new Gtk.FileDialog({
            title: _('Import Shortcuts Backup'),
            filters,
            default_filter: defaultFilter,
        });

        fileDialog.open(window, cancellable, (_dlg: any, res: any) => {
            let file: any;
            try {
                file = fileDialog.open_finish(res);
            } catch (err) {
                setBusy(false);
                if (!isDialogDismissed(err) && !isClosed()) {
                    const msg = err instanceof Error ? err.message : String(err);
                    this._showToast(window, `Import failed: ${msg}`);
                }
                return;
            }

            if (!file || isClosed()) {
                setBusy(false);
                return;
            }

            file.load_contents_async(cancellable, (_f: any, loadRes: any) => {
                if (isClosed()) {
                    setBusy(false);
                    return;
                }

                let text: string;
                try {
                    const [, contents] = file.load_contents_finish(loadRes);
                    text = new TextDecoder('utf-8').decode(contents);
                } catch (err) {
                    setBusy(false);
                    if (!isDialogDismissed(err)) {
                        const msg = err instanceof Error ? err.message : String(err);
                        this._showToast(window, `Failed to read backup file: ${msg}`);
                    }
                    return;
                }

                const parsed = parseBackup(text);
                if (!parsed.ok) {
                    setBusy(false);
                    this._showToast(window, parsed.error);
                    return;
                }

                const plan = service.planBackupImport(parsed.backup);
                if (plan.changes.length === 0) {
                    setBusy(false);
                    this._showToast(
                        window,
                        `Backup matches current shortcuts (${plan.unchanged.length} unchanged, ${plan.skipped.length} skipped)`
                    );
                    return;
                }

                const confirmDialog = new Adw.AlertDialog({
                    heading: _('Import Shortcuts Backup?'),
                    body: `This backup will update ${plan.changes.length} shortcut action(s). ${plan.unchanged.length} action(s) already match and ${plan.skipped.length} unavailable or read-only entries will be skipped.`,
                    body_use_markup: false,
                });
                confirmDialog.add_response('cancel', _('Cancel'));
                confirmDialog.add_response('import', _('Import'));
                confirmDialog.set_response_appearance(
                    'import',
                    Adw.ResponseAppearance.SUGGESTED
                );
                confirmDialog.set_default_response('cancel');
                confirmDialog.set_close_response('cancel');

                confirmDialog.connect('response', (_alert: any, responseId: string) => {
                    if (responseId !== 'import' || isClosed())
                        return;
                    const result = service.applyBackupImport(parsed.backup);
                    applySnapshot(result.snapshot);
                    if (result.ok) {
                        this._showToast(
                            window,
                            `Imported ${result.applied} shortcut action(s) (${result.skipped} skipped)`
                        );
                    } else {
                        this._showToast(
                            window,
                            `Imported ${result.applied} action(s) with ${result.errors.length} error(s)`
                        );
                    }
                });

                confirmDialog.connect('closed', () => {
                    setBusy(false);
                });

                confirmDialog.present(window);
            });
        });
    }

    private _buildOverviewPage(
        window: any,
        settings: any,
        service: KeybindingService,
        snapshot: KeybindingSnapshot,
        isClosed: () => boolean,
        cancellable: any,
        isBusy: () => boolean,
        setBusy: (active: boolean) => void,
        applySnapshot: (snapshot: KeybindingSnapshot) => void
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

        const backupGroup = new Adw.PreferencesGroup({
            title: escapeMarkup(_('Backup & Recovery')),
            description: escapeMarkup(
                _(
                    'Export or restore all multi-binding GNOME shortcuts as JSON before making bulk changes.'
                )
            ),
        });

        const exportRow = new Adw.ActionRow({
            title: _('Export Shortcuts Backup'),
            subtitle: _('Save all multi-binding shortcuts to a versioned JSON file'),
            activatable: true,
        });
        const exportButton = new Gtk.Button({
            label: _('Export…'),
            valign: Gtk.Align.CENTER,
        });
        const triggerExport = (): void => {
            this._startExportBackup(
                window,
                service,
                isClosed,
                cancellable,
                isBusy,
                setBusy
            );
        };
        exportButton.connect('clicked', triggerExport);
        exportRow.connect('activated', triggerExport);
        exportRow.add_suffix(exportButton);
        backupGroup.add(exportRow);

        const importRow = new Adw.ActionRow({
            title: _('Import Shortcuts Backup'),
            subtitle: _('Preview and restore multi-binding shortcuts from a JSON backup file'),
            activatable: true,
        });
        const importButton = new Gtk.Button({
            label: _('Import…'),
            valign: Gtk.Align.CENTER,
        });
        const triggerImport = (): void => {
            this._startImportBackup(
                window,
                service,
                isClosed,
                cancellable,
                isBusy,
                setBusy,
                applySnapshot
            );
        };
        importButton.connect('clicked', triggerImport);
        importRow.connect('activated', triggerImport);
        importRow.add_suffix(importButton);
        backupGroup.add(importRow);
        page.add(backupGroup);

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
