import Adw from 'gi://Adw?version=1';
import GLib from 'gi://GLib?version=2.0';
import Gtk from 'gi://Gtk?version=4.0';

import {APP_ID} from '../config.js';
import type {
    KeybindingService,
    KeybindingSnapshot,
} from '../core/keybindingService.js';
import {
    createShortcutPermissionClient,
    type ShortcutPermissionState,
} from '../core/shortcutPermission.js';
import {
    isDialogDismissed,
    startExportBackup,
    startImportBackup,
} from './backupFlow.js';
import {_, format} from './i18n.js';

export interface AppSettingsAdapter {
    getShowStaticBindings(): boolean;
    setShowStaticBindings(value: boolean): void;
    bindShowStaticBindings(widget: any, property: string): void;
    onShowStaticBindingsChanged(callback: () => void): () => void;
    dispose(): void;
}

export interface OverviewStatLabels {
    totalActions: any;
    multiCapable: any;
    customCommands: any;
    staticReadonly: any;
    singleOnly: any;
    assignedMultiple: any;
    conflictingAccelerators: any;
}

export interface OverviewPageOptions {
    window: any;
    appSettings: AppSettingsAdapter;
    service: KeybindingService;
    snapshot: KeybindingSnapshot;
    isClosed: () => boolean;
    cancellable: any;
    isBusy: () => boolean;
    setBusy: (active: boolean) => void;
    applySnapshot: (snapshot: KeybindingSnapshot) => void;
    showToast: (title: string) => void;
}

export interface OverviewPageController {
    readonly page: any;
    readonly labels: OverviewStatLabels;
    dispose(): void;
}

function escapeMarkup(text: string): string {
    return GLib.markup_escape_text(text ?? '', -1);
}

/**
 * Synchronize all Discovery Summary count labels on the Overview page with the
 * latest `KeybindingSnapshot`.
 */
export function updateOverviewStats(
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

/**
 * Build the Overview `Adw.PreferencesPage` containing app preferences,
 * `PermissionStore` shortcut-capture status & recovery, Backup & Recovery
 * actions, and live discovery metrics.
 */
export function buildOverviewPage({
    window,
    appSettings,
    service,
    snapshot,
    isClosed,
    cancellable,
    isBusy,
    setBusy,
    applySnapshot,
    showToast,
}: OverviewPageOptions): OverviewPageController {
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
        startExportBackup({
            window,
            service,
            isClosed,
            cancellable,
            isBusy,
            setBusy,
            showToast,
        });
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
        startImportBackup({
            window,
            service,
            isClosed,
            cancellable,
            isBusy,
            setBusy,
            applySnapshot,
            showToast,
        });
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
