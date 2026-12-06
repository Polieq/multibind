import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio?version=2.0';
import GLib from 'gi://GLib?version=2.0';
import Gtk from 'gi://Gtk?version=4.0';

import {
    MAX_BACKUP_FILE_BYTES,
    parseBackup,
    serializeBackup,
} from '../core/backupCodec.js';
import {
    analyzeBackupImportRisks,
    type KeybindingService,
    type KeybindingSnapshot,
} from '../core/keybindingService.js';
import {
    bindImportConfirmSignals,
    openBackupImportPreviewDialog,
    shouldRequirePreviewForBackup,
} from './backupImportPreviewDialog.js';
import {_, format, ngettext} from './i18n.js';

export interface ExportBackupFlowOptions {
    window: any;
    service: KeybindingService;
    isClosed: () => boolean;
    cancellable: any;
    isBusy: () => boolean;
    setBusy: (active: boolean) => void;
    showToast: (title: string) => void;
}

export interface ImportBackupFlowOptions extends ExportBackupFlowOptions {
    applySnapshot: (snapshot: KeybindingSnapshot) => void;
}

export function isDialogDismissed(err: any): boolean {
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

/**
 * Open an async `Gtk.FileDialog` to export all multi-binding GNOME shortcuts
 * and custom commands as a versioned JSON backup file.
 */
export function startExportBackup({
    window,
    service,
    isClosed,
    cancellable,
    isBusy,
    setBusy,
    showToast,
}: ExportBackupFlowOptions): void {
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

/**
 * Open an async `Gtk.FileDialog` to load, validate, dry-run preview, and apply
 * a versioned JSON shortcut backup.
 */
export function startImportBackup({
    window,
    service,
    isClosed,
    cancellable,
    isBusy,
    setBusy,
    applySnapshot,
    showToast,
}: ImportBackupFlowOptions): void {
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
                const result = service.applyBackupImport(plan);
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
