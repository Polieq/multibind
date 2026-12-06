import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio?version=2.0';
import GLib from 'gi://GLib?version=2.0';
import Gtk from 'gi://Gtk?version=4.0';

import {APP_NAME, SETTINGS_SCHEMA} from '../config.js';
import {GSettingsBackend} from '../core/gsettingsBackend.js';
import {CAPABILITIES, type ActionRecord} from '../core/keybindingModel.js';
import {
    KeybindingService,
    type KeybindingSnapshot,
    type MutationResult,
} from '../core/keybindingService.js';
import {
    createActionRowController,
    shouldUseExpander,
    type ActionRowCallbacks,
    type ActionRowController,
} from './actionRow.js';
import {openConflictWarningDialog} from './conflictDialog.js';
import {
    createConflictsPage,
    type ConflictsPageController,
} from './conflictsPage.js';
import {openCustomCommandDialog} from './customCommandDialog.js';
import {_, format, ngettext, translateGroupTitle} from './i18n.js';
import {
    buildOverviewPage,
    updateOverviewStats,
    type AppSettingsAdapter,
    type OverviewStatLabels,
} from './overviewPage.js';
import {createScrollPreserver} from './scrollPreserver.js';
import {openShortcutCaptureDialog} from './shortcutCaptureDialog.js';

export interface MainWindowOptions {
    service?: KeybindingService;
}

interface CategoryOption {
    id: string;
    title: string;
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

const IMMEDIATE_VISIBLE_LIMIT = 20;
const REVEAL_BATCH_SIZE = 12;
const REVEAL_INTERVAL_MS = 16;

function escapeMarkup(text: string): string {
    return GLib.markup_escape_text(text ?? '', -1);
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

    const overview = buildOverviewPage({
        window,
        appSettings,
        service,
        snapshot: initialSnapshot,
        isClosed: () => windowClosed,
        cancellable: ioCancellable,
        isBusy: () => backupOperationActive,
        setBusy: (active: boolean) => {
            backupOperationActive = active;
        },
        applySnapshot,
        showToast,
    });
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
