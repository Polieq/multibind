import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio?version=2.0';
import GLib from 'gi://GLib?version=2.0';
import Gtk from 'gi://Gtk?version=4.0';

import {APP_ID, APP_NAME, SETTINGS_SCHEMA} from '../config.js';
import {MAX_BACKUP_FILE_BYTES, parseBackup, serializeBackup} from '../core/backupCodec.js';
import {GSettingsBackend} from '../core/gsettingsBackend.js';
import {CAPABILITIES, type ActionRecord} from '../core/keybindingModel.js';
import {
    KeybindingService,
    analyzeBackupImportRisks,
    type KeybindingSnapshot,
    type MutationResult,
} from '../core/keybindingService.js';
import {
    createShortcutPermissionClient,
    type ShortcutPermissionState,
} from '../core/shortcutPermission.js';
import {
    createActionRowController,
    shouldUseExpander,
    type ActionRowCallbacks,
    type ActionRowController,
} from './actionRow.js';
import {
    bindImportConfirmSignals,
    openBackupImportPreviewDialog,
    shouldRequirePreviewForBackup,
} from './backupImportPreviewDialog.js';
import {openConflictWarningDialog} from './conflictDialog.js';
import {
    createConflictsPage,
    type ConflictsPageController,
} from './conflictsPage.js';
import {openCustomCommandDialog} from './customCommandDialog.js';
import {_, format, ngettext, translateGroupTitle} from './i18n.js';
import {createScrollPreserver} from './scrollPreserver.js';
import {openShortcutCaptureDialog} from './shortcutCaptureDialog.js';

export interface MainWindowOptions {
    service?: KeybindingService;
}

interface CategoryOption {
    id: string;
    title: string;
}

interface OverviewStatLabels {
    totalActions: any;
    multiCapable: any;
    customCommands: any;
    staticReadonly: any;
    singleOnly: any;
    assignedMultiple: any;
    conflictingAccelerators: any;
}

interface ActionRowEntry {
    readonly controller: ActionRowController;
    visible: boolean;
}

interface ShortcutsPageController {
    readonly page: any;
    refresh(snapshot: KeybindingSnapshot): void;
    renderList(preserveScroll?: boolean): void;
    focusAction(action: ActionRecord): void;
    focusSearch(): void;
    dispose(): void;
}

interface AppSettingsAdapter {
    getShowStaticBindings(): boolean;
    setShowStaticBindings(value: boolean): void;
    bindShowStaticBindings(widget: any, property: string): void;
    onShowStaticBindingsChanged(callback: () => void): () => void;
    dispose(): void;
}

const IMMEDIATE_VISIBLE_LIMIT = 20;
const REVEAL_BATCH_SIZE = 12;
const REVEAL_INTERVAL_MS = 16;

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
    jsonFilter.set_name(_('JSON Backups (*.json)'));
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

function lookupAppSchema(): any | null {
    try {
        const schemaDir = GLib.getenv('MULTIBIND_SCHEMA_DIR');
        if (schemaDir && GLib.file_test(schemaDir, GLib.FileTest.IS_DIR)) {
            const dirSource = Gio.SettingsSchemaSource.new_from_directory(
                schemaDir,
                Gio.SettingsSchemaSource.get_default(),
                false
            );
            const fromDir = dirSource?.lookup(SETTINGS_SCHEMA, true) ?? null;
            if (fromDir)
                return fromDir;
        }
    } catch {
        // Fall through to default schema lookup or in-memory defaults
    }

    try {
        return Gio.SettingsSchemaSource.get_default()?.lookup(SETTINGS_SCHEMA, true) ?? null;
    } catch {
        return null;
    }
}

function createAppSettings(): AppSettingsAdapter {
    const schema = lookupAppSchema();
    if (schema) {
        try {
            const settings = new Gio.Settings({settings_schema: schema});
            const signalIds: number[] = [];

            return {
                getShowStaticBindings(): boolean {
                    return Boolean(settings.get_boolean('show-static-bindings'));
                },
                setShowStaticBindings(value: boolean): void {
                    settings.set_boolean('show-static-bindings', Boolean(value));
                },
                bindShowStaticBindings(widget: any, property: string): void {
                    settings.bind(
                        'show-static-bindings',
                        widget,
                        property,
                        Gio.SettingsBindFlags.DEFAULT
                    );
                },
                onShowStaticBindingsChanged(callback: () => void): () => void {
                    const signalId: number = settings.connect(
                        'changed::show-static-bindings',
                        callback
                    );
                    signalIds.push(signalId);
                    return () => {
                        const idx = signalIds.indexOf(signalId);
                        if (idx !== -1) {
                            signalIds.splice(idx, 1);
                            settings.disconnect(signalId);
                        }
                    };
                },
                dispose(): void {
                    while (signalIds.length > 0) {
                        const signalId = signalIds.pop()!;
                        settings.disconnect(signalId);
                    }
                },
            };
        } catch {
            // Fall back cleanly to in-memory defaults
        }
    }

    let showStaticBindings = true;
    const listeners = new Set<() => void>();
    const widgetDisposers: Array<() => void> = [];

    const setShowStatic = (value: boolean): void => {
        const normalized = Boolean(value);
        if (showStaticBindings === normalized)
            return;
        showStaticBindings = normalized;
        for (const listener of listeners)
            listener();
    };

    return {
        getShowStaticBindings(): boolean {
            return showStaticBindings;
        },
        setShowStaticBindings(value: boolean): void {
            setShowStatic(value);
        },
        bindShowStaticBindings(widget: any, property: string): void {
            widget[property] = showStaticBindings;
            let syncing = false;
            const propSignalId: number = widget.connect(`notify::${property}`, () => {
                if (syncing)
                    return;
                setShowStatic(Boolean(widget[property]));
            });
            const listener = (): void => {
                if (Boolean(widget[property]) === showStaticBindings)
                    return;
                syncing = true;
                widget[property] = showStaticBindings;
                syncing = false;
            };
            listeners.add(listener);
            widgetDisposers.push(() => {
                listeners.delete(listener);
                widget.disconnect(propSignalId);
            });
        },
        onShowStaticBindingsChanged(callback: () => void): () => void {
            listeners.add(callback);
            return () => {
                listeners.delete(callback);
            };
        },
        dispose(): void {
            for (const disposeWidget of widgetDisposers)
                disposeWidget();
            widgetDisposers.length = 0;
            listeners.clear();
        },
    };
}

function buildCategories(snapshot: KeybindingSnapshot): CategoryOption[] {
    return [
        {id: 'all', title: `${_('All Shortcuts')} (${snapshot.stats.totalActions})`},
        {
            id: 'multi-assigned',
            title: `${_('Multiple Bindings')} (${snapshot.stats.assignedMultiple})`,
        },
        {id: 'conflicts', title: `${_('Conflicts')} (${snapshot.stats.affectedActions})`},
        ...snapshot.groups.map(g => ({
            id: g.groupId,
            title: `${translateGroupTitle(g.title)} (${g.count})`,
        })),
    ];
}

function updateOverviewStats(
    labels: OverviewStatLabels,
    snapshot: KeybindingSnapshot
): void {
    labels.totalActions.set_label(String(snapshot.stats.totalActions));
    labels.multiCapable.set_label(String(snapshot.stats.multiCapable));
    labels.customCommands.set_label(String(snapshot.stats.customCommands));
    labels.staticReadonly.set_label(String(snapshot.stats.staticReadonly));
    labels.singleOnly.set_label(String(snapshot.stats.singleOnly));
    labels.assignedMultiple.set_label(String(snapshot.stats.assignedMultiple));
    labels.conflictingAccelerators.set_label(
        String(snapshot.stats.conflictingAccelerators)
    );
}

function buildShortcutsPage(
    window: any,
    appSettings: AppSettingsAdapter,
    service: KeybindingService,
    initialSnapshot: KeybindingSnapshot,
    isClosed: () => boolean,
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
            'Inspect and edit multi-binding GNOME shortcuts and custom commands. Expand any editable action to add, remove, or edit shortcuts.'
        ),
    });

    const newCustomButton = new Gtk.Button({
        label: _('New Custom Command…'),
        valign: Gtk.Align.CENTER,
    });
    newCustomButton.connect('clicked', () => {
        openCustomCommandDialog({
            mode: 'create',
            window,
            service,
            onResult: (result, successMessage) => {
                handleMutationResult(result, successMessage);
            },
        });
    });
    filterGroup.set_header_suffix(newCustomButton);

    let categories = buildCategories(initialSnapshot);
    let selectedCategoryId = categories[0].id;
    let suppressFilterSignals = false;
    const expandedActionIds = new Set<string>();

    const categoryRow = new Adw.ComboRow({
        title: _('Category'),
        model: Gtk.StringList.new(categories.map(c => c.title)),
    });
    filterGroup.add(categoryRow);

    const searchRow = new Adw.EntryRow({
        title: _('Filter by action, command, key, schema, or shortcut'),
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
    let deleteDialogOpen = false;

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
                            format(_('Added shortcut to "%s"'), action.title)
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
                                    format(
                                        _('Added shortcut to "%s" (kept existing bindings)'),
                                        action.title
                                    )
                                );
                            } else if (decision === 'reassign') {
                                const result = service.reassignBinding(action.id, accel);
                                handleMutationResult(
                                    result,
                                    format(_('Reassigned shortcut to "%s"'), action.title)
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
                format(_('Reset "%s" to default'), action.title)
            );
        },
        onEditCustom: (action: ActionRecord) => {
            openCustomCommandDialog({
                mode: 'edit',
                window,
                service,
                action,
                onResult: (result, successMessage) => {
                    handleMutationResult(result, successMessage);
                },
            });
        },
        onDeleteCustom: (action: ActionRecord) => {
            if (deleteDialogOpen)
                return;
            deleteDialogOpen = true;

            const body =
                action.bindings.length > 0
                    ? format(
                          ngettext(
                              'Delete "%1$s" and remove its %2$d assigned shortcut from GNOME settings?',
                              'Delete "%1$s" and remove its %2$d assigned shortcuts from GNOME settings?',
                              action.bindings.length
                          ),
                          action.title,
                          action.bindings.length
                      )
                    : format(_('Delete "%s" from GNOME settings?'), action.title);

            const confirmDialog = new Adw.AlertDialog({
                heading: _('Delete Custom Command?'),
                body,
                body_use_markup: false,
            });
            confirmDialog.add_response('cancel', _('Cancel'));
            confirmDialog.add_response('delete', _('Delete'));
            confirmDialog.set_response_appearance(
                'delete',
                Adw.ResponseAppearance.DESTRUCTIVE
            );
            confirmDialog.set_default_response('cancel');
            confirmDialog.set_close_response('cancel');

            confirmDialog.connect('response', (_dlg: any, responseId: string) => {
                if (responseId !== 'delete' || isClosed())
                    return;
                const result = service.deleteCustomCommand(action.id);
                handleMutationResult(
                    result,
                    format(_('Deleted custom command "%s"'), action.title)
                );
            });
            confirmDialog.connect('closed', () => {
                deleteDialogOpen = false;
            });

            confirmDialog.present(window);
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

        for (const id of [...expandedActionIds]) {
            if (!rowByActionId.has(id))
                expandedActionIds.delete(id);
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

            const includeStatic = appSettings.getShowStaticBindings();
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
                    : format(
                          ngettext(
                              '%d discovered action',
                              '%d discovered actions',
                              actions.length
                          ),
                          actions.length
                      )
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
            const nextCategories = buildCategories(snapshot);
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

    const focusSearch = (): void => {
        searchRow.grab_focus();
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

    return {
        page,
        refresh,
        renderList,
        focusAction,
        focusSearch,
        dispose: () => {
            cancelPendingReveal();
            scrollPreserver.dispose();
        },
    };
}

function startExportBackup(
    window: any,
    service: KeybindingService,
    isClosed: () => boolean,
    cancellable: any,
    isBusy: () => boolean,
    setBusy: (active: boolean) => void,
    showToast: (title: string) => void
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
                showToast(format(_('Export failed: %s'), msg));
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
                    showToast(format(_('Exported shortcuts backup to %s'), name));
                } catch (err) {
                    if (!isDialogDismissed(err)) {
                        const msg = err instanceof Error ? err.message : String(err);
                        showToast(format(_('Failed to write backup: %s'), msg));
                    }
                }
            }
        );
    });
}

function startImportBackup(
    window: any,
    service: KeybindingService,
    isClosed: () => boolean,
    cancellable: any,
    isBusy: () => boolean,
    setBusy: (active: boolean) => void,
    applySnapshot: (snapshot: KeybindingSnapshot) => void,
    showToast: (title: string) => void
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
                showToast(format(_('Import failed: %s'), msg));
            }
            return;
        }

        if (!file || isClosed()) {
            setBusy(false);
            return;
        }

        const handleBackupText = (text: string): void => {
            const parsed = parseBackup(text);
            if (!parsed.ok) {
                setBusy(false);
                showToast(parsed.error);
                return;
            }

            const plan = service.planBackupImport(parsed.backup);
            const totalUpdates =
                plan.changes.length +
                plan.customCreates.length +
                plan.customUpdates.length;
            const totalUnchanged =
                plan.unchanged.length + plan.customUnchanged.length;

            if (totalUpdates === 0) {
                setBusy(false);
                showToast(
                    format(
                        _(
                            'Backup matches current shortcuts (%1$d unchanged, %2$d skipped)'
                        ),
                        totalUnchanged,
                        plan.skipped.length
                    )
                );
                return;
            }

            const riskReport = analyzeBackupImportRisks(plan, service.getActions());
            const requiresPreview = shouldRequirePreviewForBackup(plan);

            const summaryParts: string[] = [];
            if (plan.changes.length > 0) {
                summaryParts.push(
                    format(
                        ngettext(
                            '%d built-in shortcut action updated',
                            '%d built-in shortcut actions updated',
                            plan.changes.length
                        ),
                        plan.changes.length
                    )
                );
            }
            if (plan.customCreates.length > 0) {
                summaryParts.push(
                    format(
                        ngettext(
                            '%d custom command created',
                            '%d custom commands created',
                            plan.customCreates.length
                        ),
                        plan.customCreates.length
                    )
                );
            }
            if (plan.customUpdates.length > 0) {
                summaryParts.push(
                    format(
                        ngettext(
                            '%d custom command updated',
                            '%d custom commands updated',
                            plan.customUpdates.length
                        ),
                        plan.customUpdates.length
                    )
                );
            }

            const bodyLines: string[] = [
                format(
                    _(
                        'This backup will apply: %1$s. %2$d already match and %3$d unavailable or read-only will be skipped.'
                    ),
                    summaryParts.join(', '),
                    totalUnchanged,
                    plan.skipped.length
                ),
            ];
            if (requiresPreview) {
                bodyLines.push(
                    _(
                        'This backup adds new custom commands that will run shell commands when triggered. Review them before importing.'
                    )
                );
            } else if (
                riskReport.riskyBareBindings.length > 0 ||
                riskReport.incomingCollisions.length > 0
            ) {
                bodyLines.push(
                    _(
                        'Warning: This backup includes unmodified typing keys or shortcut conflicts. Preview changes before importing.'
                    )
                );
            }

            const confirmDialog = new Adw.AlertDialog({
                heading: _('Import Shortcuts Backup?'),
                body: bodyLines.join('\n\n'),
                body_use_markup: false,
            });
            confirmDialog.add_response('cancel', _('Cancel'));
            if (requiresPreview) {
                confirmDialog.add_response('preview', _('Review Changes…'));
                confirmDialog.set_response_appearance(
                    'preview',
                    Adw.ResponseAppearance.SUGGESTED
                );
            } else {
                confirmDialog.add_response('preview', _('Preview Changes…'));
                confirmDialog.add_response('import', _('Import'));
                confirmDialog.set_response_appearance(
                    'import',
                    Adw.ResponseAppearance.SUGGESTED
                );
            }
            confirmDialog.set_default_response('cancel');
            confirmDialog.set_close_response('cancel');

            const applyImportedBackup = (): void => {
                if (isClosed())
                    return;
                const result = service.applyBackupImport(parsed.backup);
                applySnapshot(result.snapshot);

                const resultParts: string[] = [];
                if (result.applied > 0)
                    resultParts.push(format(_('%d built-in updated'), result.applied));
                if (result.customCreated > 0)
                    resultParts.push(format(_('%d custom created'), result.customCreated));
                if (result.customUpdated > 0)
                    resultParts.push(format(_('%d custom updated'), result.customUpdated));
                const appliedSummary =
                    resultParts.length > 0 ? resultParts.join(', ') : _('0 changes');

                if (result.ok) {
                    showToast(
                        format(
                            _('Imported backup: %1$s (%2$d skipped)'),
                            appliedSummary,
                            result.skipped
                        )
                    );
                } else {
                    showToast(
                        format(
                            ngettext(
                                'Imported backup (%1$s) with %2$d error',
                                'Imported backup (%1$s) with %2$d errors',
                                result.errors.length
                            ),
                            appliedSummary,
                            result.errors.length
                        )
                    );
                }
            };

            bindImportConfirmSignals(confirmDialog, decision => {
                if (isClosed()) {
                    setBusy(false);
                    return;
                }

                if (decision === 'import' && !requiresPreview) {
                    try {
                        applyImportedBackup();
                    } finally {
                        setBusy(false);
                    }
                    return;
                }

                if (decision === 'preview') {
                    const opened = openBackupImportPreviewDialog({
                        window,
                        plan,
                        riskReport,
                        onConfirm: applyImportedBackup,
                        onClosed: () => {
                            setBusy(false);
                        },
                    });
                    if (!opened)
                        setBusy(false);
                    return;
                }

                setBusy(false);
            });

            confirmDialog.present(window);
        };

        file.query_info_async(
            'standard::type,standard::size',
            Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT,
            cancellable,
            (_f: any, infoRes: any) => {
                if (isClosed()) {
                    setBusy(false);
                    return;
                }

                try {
                    const fileInfo = file.query_info_finish(infoRes);
                    const fileType = fileInfo.get_file_type();
                    if (fileType !== Gio.FileType.REGULAR) {
                        setBusy(false);
                        showToast(_('Selected backup must be a regular file.'));
                        return;
                    }
                    const fileSize: number = fileInfo.get_size();
                    if (fileSize > MAX_BACKUP_FILE_BYTES) {
                        setBusy(false);
                        showToast(_('Backup file is too large (maximum 2 MB).'));
                        return;
                    }
                } catch (err) {
                    setBusy(false);
                    if (!isDialogDismissed(err)) {
                        const msg = err instanceof Error ? err.message : String(err);
                        showToast(format(_('Failed to read backup file: %s'), msg));
                    }
                    return;
                }

                file.load_contents_async(cancellable, (_f2: any, loadRes: any) => {
                    if (isClosed()) {
                        setBusy(false);
                        return;
                    }

                    let text: string;
                    try {
                        const [, contents] = file.load_contents_finish(loadRes);
                        if (contents.byteLength > MAX_BACKUP_FILE_BYTES) {
                            setBusy(false);
                            showToast(_('Backup file is too large (maximum 2 MB).'));
                            return;
                        }
                        text = new TextDecoder('utf-8').decode(contents);
                    } catch (err) {
                        setBusy(false);
                        if (!isDialogDismissed(err)) {
                            const msg = err instanceof Error ? err.message : String(err);
                            showToast(format(_('Failed to read backup file: %s'), msg));
                        }
                        return;
                    }

                    handleBackupText(text);
                });
            }
        );
    });
}

function buildOverviewPage(
    window: any,
    appSettings: AppSettingsAdapter,
    service: KeybindingService,
    snapshot: KeybindingSnapshot,
    isClosed: () => boolean,
    cancellable: any,
    isBusy: () => boolean,
    setBusy: (active: boolean) => void,
    applySnapshot: (snapshot: KeybindingSnapshot) => void,
    showToast: (title: string) => void
): {page: any; labels: OverviewStatLabels; dispose: () => void} {
    const page = new Adw.PreferencesPage({
        title: _('Overview'),
        icon_name: 'preferences-system-symbolic',
    });

    const settingsGroup = new Adw.PreferencesGroup({
        title: _('Preferences'),
    });

    const staticRow = new Adw.SwitchRow({
        title: _('Show static hardware bindings'),
        subtitle: _('Include read-only media-keys *-static bindings for conflict visibility'),
    });
    appSettings.bindShowStaticBindings(staticRow, 'active');
    settingsGroup.add(staticRow);

    const permissionClient = createShortcutPermissionClient(APP_ID);
    let permissionState: ShortcutPermissionState = {
        status: 'unavailable',
        matchedKey: null,
    };
    let requestingPermission = false;
    let pendingSurface: any = null;
    let pendingSurfaceSignalId: number | null = null;
    let pendingRequestTimerId: number | null = null;

    const inhibitRow = new Adw.ActionRow({
        title: _('System shortcut capture'),
        subtitle: _('Checking GNOME permission status…'),
        activatable: false,
    });

    const inhibitSuffixBox = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 8,
        valign: Gtk.Align.CENTER,
    });

    const inhibitStatusLabel = new Gtk.Label({
        label: '',
        valign: Gtk.Align.CENTER,
    });
    inhibitSuffixBox.append(inhibitStatusLabel);

    const requestAccessButton = new Gtk.Button({
        label: _('Request Access…'),
        valign: Gtk.Align.CENTER,
        visible: false,
    });
    requestAccessButton.add_css_class('suggested-action');
    inhibitSuffixBox.append(requestAccessButton);

    inhibitRow.add_suffix(inhibitSuffixBox);
    settingsGroup.add(inhibitRow);

    const clearPendingInhibitRequest = (restoreSurface: boolean): void => {
        if (pendingRequestTimerId !== null) {
            GLib.Source.remove(pendingRequestTimerId);
            pendingRequestTimerId = null;
        }
        if (pendingSurface) {
            const surface = pendingSurface;
            const sigId = pendingSurfaceSignalId;
            pendingSurface = null;
            pendingSurfaceSignalId = null;
            if (sigId !== null) {
                try {
                    surface.disconnect(sigId);
                } catch {
                    // Ignore disconnect errors during teardown
                }
            }
            if (
                restoreSurface &&
                !(typeof surface.is_destroyed === 'function' && surface.is_destroyed()) &&
                typeof surface.restore_system_shortcuts === 'function'
            ) {
                try {
                    surface.restore_system_shortcuts();
                } catch {
                    // Ignore restore errors during teardown
                }
            }
        }
    };

    const syncPermissionRow = (state: ShortcutPermissionState): void => {
        permissionState = state;
        inhibitStatusLabel.remove_css_class('success');
        inhibitStatusLabel.remove_css_class('warning');
        inhibitStatusLabel.remove_css_class('dim-label');

        if (state.status === 'granted') {
            inhibitRow.set_subtitle(
                _('Allowed: MultiBind can capture shortcuts reserved by GNOME')
            );
            inhibitStatusLabel.set_label(_('Allowed'));
            inhibitStatusLabel.add_css_class('success');
            requestAccessButton.set_visible(false);
        } else if (state.status === 'denied') {
            inhibitRow.set_subtitle(
                _(
                    'Denied: GNOME blocks system shortcuts (such as Super combinations) during capture'
                )
            );
            inhibitStatusLabel.set_label(_('Denied'));
            inhibitStatusLabel.add_css_class('warning');
            requestAccessButton.set_visible(true);
            requestAccessButton.set_sensitive(!requestingPermission);
        } else if (state.status === 'not-set') {
            inhibitRow.set_subtitle(
                _(
                    'Not requested yet: GNOME will ask for permission when capturing a shortcut'
                )
            );
            inhibitStatusLabel.set_label(_('Not Set'));
            inhibitStatusLabel.add_css_class('dim-label');
            requestAccessButton.set_visible(true);
            requestAccessButton.set_sensitive(!requestingPermission);
        } else {
            inhibitRow.set_subtitle(_('Permission status unavailable on this session'));
            inhibitStatusLabel.set_label(_('Unavailable'));
            inhibitStatusLabel.add_css_class('dim-label');
            requestAccessButton.set_visible(false);
        }
    };

    const refreshPermissionStatus = (): void => {
        permissionClient.lookupAsync(cancellable).then(state => {
            if (!isClosed())
                syncPermissionRow(state);
        });
    };

    const disposePermissionWatch = permissionClient.watch(state => {
        if (isClosed())
            return;
        const wasRequesting = requestingPermission;
        if (wasRequesting && (state.status === 'granted' || state.status === 'denied')) {
            clearPendingInhibitRequest(true);
            requestingPermission = false;
            syncPermissionRow(state);
            showToast(
                state.status === 'granted'
                    ? _('System shortcut capture allowed.')
                    : _('System shortcut capture was denied.')
            );
            return;
        }
        syncPermissionRow(state);
    });

    requestAccessButton.connect('clicked', () => {
        if (requestingPermission || isClosed())
            return;
        requestingPermission = true;
        requestAccessButton.set_sensitive(false);

        const prepareReset =
            permissionState.status === 'denied'
                ? permissionClient.resetPermissionAsync(
                      permissionState.matchedKey,
                      cancellable
                  )
                : Promise.resolve();

        prepareReset
            .then(() => {
                if (isClosed())
                    return;

                const surface =
                    typeof window.get_surface === 'function'
                        ? window.get_surface()
                        : null;
                if (!surface || typeof surface.inhibit_system_shortcuts !== 'function') {
                    requestingPermission = false;
                    refreshPermissionStatus();
                    showToast(
                        _(
                            'Permission reset. Open Add Shortcut to trigger the GNOME prompt.'
                        )
                    );
                    return;
                }

                clearPendingInhibitRequest(true);
                pendingSurface = surface;
                pendingSurfaceSignalId = surface.connect(
                    'notify::shortcuts-inhibited',
                    () => {
                        if (!surface.shortcuts_inhibited)
                            return;
                        clearPendingInhibitRequest(true);
                        if (!requestingPermission || isClosed())
                            return;
                        requestingPermission = false;
                        syncPermissionRow({
                            status: 'granted',
                            matchedKey:
                                permissionState.matchedKey ?? `${APP_ID}.desktop`,
                        });
                        showToast(_('System shortcut capture allowed.'));
                    }
                );

                pendingRequestTimerId = GLib.timeout_add_seconds(
                    GLib.PRIORITY_DEFAULT,
                    60,
                    () => {
                        pendingRequestTimerId = null;
                        clearPendingInhibitRequest(true);
                        if (requestingPermission && !isClosed()) {
                            requestingPermission = false;
                            refreshPermissionStatus();
                        }
                        return GLib.SOURCE_REMOVE;
                    }
                );

                try {
                    surface.inhibit_system_shortcuts(null);
                } catch (err) {
                    clearPendingInhibitRequest(false);
                    requestingPermission = false;
                    refreshPermissionStatus();
                    const msg = err instanceof Error ? err.message : String(err);
                    showToast(format(_('Failed to request permission: %s'), msg));
                }
            })
            .catch(err => {
                if (isClosed())
                    return;
                requestingPermission = false;
                refreshPermissionStatus();
                if (!isDialogDismissed(err)) {
                    const msg = err instanceof Error ? err.message : String(err);
                    showToast(format(_('Failed to reset permission: %s'), msg));
                }
            });
    });

    refreshPermissionStatus();
    page.add(settingsGroup);

    const backupGroup = new Adw.PreferencesGroup({
        title: escapeMarkup(_('Backup & Recovery')),
        description: escapeMarkup(
            _(
                'Export or restore all multi-binding GNOME shortcuts and custom commands as JSON before making bulk changes.'
            )
        ),
    });

    const exportRow = new Adw.ActionRow({
        title: _('Export Shortcuts Backup'),
        subtitle: _(
            'Save all multi-binding shortcuts and custom commands to a versioned JSON file'
        ),
        activatable: true,
    });
    const exportButton = new Gtk.Button({
        label: _('Export…'),
        valign: Gtk.Align.CENTER,
    });
    const triggerExport = (): void => {
        startExportBackup(
            window,
            service,
            isClosed,
            cancellable,
            isBusy,
            setBusy,
            showToast
        );
    };
    exportButton.connect('clicked', triggerExport);
    exportRow.connect('activated', triggerExport);
    exportRow.add_suffix(exportButton);
    backupGroup.add(exportRow);

    const importRow = new Adw.ActionRow({
        title: _('Import Shortcuts Backup'),
        subtitle: _(
            'Preview and restore multi-binding shortcuts and custom commands from a JSON backup file'
        ),
        activatable: true,
    });
    const importButton = new Gtk.Button({
        label: _('Import…'),
        valign: Gtk.Align.CENTER,
    });
    const triggerImport = (): void => {
        startImportBackup(
            window,
            service,
            isClosed,
            cancellable,
            isBusy,
            setBusy,
            applySnapshot,
            showToast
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
        customCommands: createStatRow(
            _('Custom commands'),
            String(snapshot.stats.customCommands)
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

    return {
        page,
        labels,
        dispose: () => {
            clearPendingInhibitRequest(true);
            disposePermissionWatch();
        },
    };
}

/**
 * Create and wire MultiBind's primary Adw.ApplicationWindow with Shortcuts,
 * Conflicts, and Overview views, responsive bottom switcher bar, toast
 * overlay, and live GSettings synchronization.
 */
export function createMainWindow(app: any, options: MainWindowOptions = {}): any {
    const window = new Adw.ApplicationWindow({
        application: app,
        title: APP_NAME,
        default_width: 920,
        default_height: 680,
        width_request: 360,
        height_request: 360,
    });

    const appSettings = createAppSettings();
    const service = options.service ?? new KeybindingService(new GSettingsBackend());
    const initialSnapshot = service.loadAll();

    let windowClosed = false;
    const ioCancellable = new Gio.Cancellable();
    let backupOperationActive = false;

    const viewStack = new Adw.ViewStack();
    const toastOverlay = new Adw.ToastOverlay();
    toastOverlay.set_child(viewStack);

    const showToast = (title: string): void => {
        if (windowClosed)
            return;
        toastOverlay.add_toast(new Adw.Toast({title, timeout: 3, use_markup: false}));
    };

    let overviewStatLabels: OverviewStatLabels | null = null;
    let shortcutsController: ShortcutsPageController | null = null;
    let conflictsController: ConflictsPageController | null = null;
    let conflictsStackPage: any = null;

    const syncConflictsBadge = (snapshot: KeybindingSnapshot): void => {
        if (!conflictsStackPage)
            return;
        const count = snapshot.stats.conflictingAccelerators;
        conflictsStackPage.set_badge_number(count);
        conflictsStackPage.set_needs_attention(count > 0);
    };

    const applySnapshot = (snapshot: KeybindingSnapshot): void => {
        if (windowClosed)
            return;
        shortcutsController?.refresh(snapshot);
        conflictsController?.refresh(snapshot);
        syncConflictsBadge(snapshot);
        if (overviewStatLabels)
            updateOverviewStats(overviewStatLabels, snapshot);
    };

    const handleMutationResult = (
        result: MutationResult,
        successMessage?: string
    ): void => {
        if (windowClosed)
            return;
        if (!result.ok) {
            showToast(result.error ?? _('Failed to update shortcut.'));
            return;
        }
        if (successMessage)
            showToast(successMessage);
        applySnapshot(result.snapshot);
    };

    shortcutsController = buildShortcutsPage(
        window,
        appSettings,
        service,
        initialSnapshot,
        () => windowClosed,
        handleMutationResult
    );
    viewStack.add_titled_with_icon(
        shortcutsController.page,
        'shortcuts',
        _('Shortcuts'),
        'preferences-desktop-keyboard-shortcuts-symbolic'
    );

    conflictsController = createConflictsPage(window, initialSnapshot, {
        onNavigateToAction: (action: ActionRecord) => {
            if (
                action.capability === CAPABILITIES.STATIC_READONLY &&
                !appSettings.getShowStaticBindings()
            ) {
                appSettings.setShowStaticBindings(true);
            }
            shortcutsController?.focusAction(action);
            viewStack.set_visible_child_name('shortcuts');
        },
        onRemoveBinding: (action: ActionRecord, accel: string) => {
            const result = service.removeBinding(action.id, accel);
            handleMutationResult(
                result,
                format(_('Removed shortcut from "%s"'), action.title)
            );
        },
    });
    conflictsStackPage = viewStack.add_titled_with_icon(
        conflictsController.page,
        'conflicts',
        _('Conflicts'),
        'dialog-warning-symbolic'
    );
    syncConflictsBadge(initialSnapshot);

    const overview = buildOverviewPage(
        window,
        appSettings,
        service,
        initialSnapshot,
        () => windowClosed,
        ioCancellable,
        () => backupOperationActive,
        (active: boolean) => {
            backupOperationActive = active;
        },
        applySnapshot,
        showToast
    );
    overviewStatLabels = overview.labels;
    viewStack.add_titled_with_icon(
        overview.page,
        'overview',
        _('Overview'),
        'preferences-system-symbolic'
    );

    const viewSwitcher = new Adw.ViewSwitcher({
        stack: viewStack,
        policy: Adw.ViewSwitcherPolicy.WIDE,
    });
    const windowTitle = new Adw.WindowTitle({
        title: APP_NAME,
    });
    const titleStack = new Gtk.Stack({
        hhomogeneous: false,
        vhomogeneous: false,
    });
    titleStack.add_named(viewSwitcher, 'switcher');
    titleStack.add_named(windowTitle, 'title');
    titleStack.set_visible_child_name('switcher');

    const headerBar = new Adw.HeaderBar({
        title_widget: titleStack,
    });

    const primaryMenu = new Gio.Menu();
    primaryMenu.append(_('About MultiBind'), 'app.about');
    primaryMenu.append(_('Quit'), 'app.quit');

    const menuButton = new Gtk.MenuButton({
        icon_name: 'open-menu-symbolic',
        menu_model: primaryMenu,
        tooltip_text: _('Main Menu'),
        primary: true,
    });
    headerBar.pack_end(menuButton);

    const viewSwitcherBar = new Adw.ViewSwitcherBar({
        stack: viewStack,
        reveal: false,
    });

    const toolbarView = new Adw.ToolbarView();
    toolbarView.add_top_bar(headerBar);
    toolbarView.add_bottom_bar(viewSwitcherBar);
    toolbarView.set_content(toastOverlay);
    window.set_content(toolbarView);

    const narrowBreakpoint = new Adw.Breakpoint({
        condition: Adw.BreakpointCondition.parse('max-width: 600sp'),
    });
    narrowBreakpoint.add_setter(titleStack, 'visible-child-name', 'title');
    narrowBreakpoint.add_setter(viewSwitcherBar, 'reveal', true);
    window.add_breakpoint(narrowBreakpoint);

    const shortcutController = new Gtk.ShortcutController();
    shortcutController.set_scope(Gtk.ShortcutScope.MANAGED);
    shortcutController.add_shortcut(
        new Gtk.Shortcut({
            trigger: Gtk.ShortcutTrigger.parse_string('<Primary>f'),
            action: Gtk.CallbackAction.new(() => {
                if (
                    typeof window.get_visible_dialog === 'function' &&
                    window.get_visible_dialog()
                ) {
                    return false;
                }
                viewStack.set_visible_child_name('shortcuts');
                shortcutsController?.focusSearch();
                return true;
            }),
        })
    );
    window.add_controller(shortcutController);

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

    const disposeStaticSignal = appSettings.onShowStaticBindingsChanged(() => {
        if (!windowClosed)
            shortcutsController?.renderList(true);
    });

    window.connect('close-request', () => {
        windowClosed = true;
        ioCancellable.cancel();
        disposeStaticSignal();
        appSettings.dispose();
        disposeWatch();
        shortcutsController?.dispose();
        conflictsController?.dispose();
        overview.dispose();
        if (refreshTimerId !== null) {
            GLib.Source.remove(refreshTimerId);
            refreshTimerId = null;
        }
        return false;
    });

    return window;
}
