import Adw from 'gi://Adw?version=1';
import GLib from 'gi://GLib?version=2.0';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango?version=1.0';

import {sanitizeBindings} from '../core/keybindingModel.js';
import {
    computeBindingDiff,
    type BackupImportPlan,
    type BackupImportRiskReport,
    type BackupImportSkip,
} from '../core/keybindingService.js';
import {_, format, ngettext, translateGroupTitle} from './i18n.js';

export type ImportConfirmDecision = 'cancel' | 'preview' | 'import';

export interface ImportConfirmAlertDialogLike {
    connect(signal: 'response', callback: (dlg: any, responseId: string) => void): unknown;
    connect(signal: 'closed', callback: () => void): unknown;
}

export interface PreviewDialogLike {
    connect(signal: 'closed', callback: () => void): unknown;
    close(): void;
}

export interface PreviewButtonLike {
    connect(signal: 'clicked', callback: () => void): unknown;
    set_sensitive(sensitive: boolean): void;
}

export interface PreviewDialogLifecycleCallbacks {
    canConfirm?: () => boolean;
    onConfirm: () => void;
    onClosed: () => void;
}

export interface BackupImportPreviewDialogOptions {
    window: any;
    plan: BackupImportPlan;
    riskReport?: BackupImportRiskReport;
    onConfirm: () => void;
    onClosed: () => void;
}

export function shouldRequirePreviewForBackup(plan: BackupImportPlan): boolean {
    return plan.customCreates.length > 0;
}

function escapeMarkup(text: string): string {
    return GLib.markup_escape_text(text ?? '', -1);
}

export function normalizeImportConfirmDecision(responseId: string): ImportConfirmDecision {
    if (responseId === 'import' || responseId === 'preview')
        return responseId;
    return 'cancel';
}

/**
 * Connect response lifecycle signals for the backup import confirmation
 * Adw.AlertDialog.
 *
 * Adw.AlertDialog emits `closed` before emitting `response` (including on
 * Escape, `close()`, `force_close()`, and parent window close), so the
 * decision must be delivered exclusively from `response` with a single-shot
 * guard.
 */
export function bindImportConfirmSignals(
    dialog: ImportConfirmAlertDialogLike,
    onDecision: (decision: ImportConfirmDecision) => void
): void {
    let decided = false;
    dialog.connect('response', (_dlg: any, responseId: string) => {
        if (decided)
            return;
        decided = true;
        onDecision(normalizeImportConfirmDecision(responseId));
    });
}

/**
 * Lock header-bar Cancel/Import button actions on first click so clicks during
 * the Adw.Dialog close animation cannot flip the decision before `closed` fires.
 */
export function bindPreviewDialogLifecycle(
    dialog: PreviewDialogLike,
    cancelButton: PreviewButtonLike,
    importButton: PreviewButtonLike,
    {canConfirm, onConfirm, onClosed}: PreviewDialogLifecycleCallbacks
): void {
    let closing = false;
    let confirmed = false;
    let closedHandled = false;

    const beginClose = (shouldConfirm: boolean): void => {
        if (closing || closedHandled)
            return;
        if (shouldConfirm && canConfirm && !canConfirm())
            return;
        closing = true;
        confirmed = shouldConfirm;
        cancelButton.set_sensitive(false);
        importButton.set_sensitive(false);
        dialog.close();
    };

    cancelButton.connect('clicked', () => {
        beginClose(false);
    });
    importButton.connect('clicked', () => {
        beginClose(true);
    });

    dialog.connect('closed', () => {
        if (closedHandled)
            return;
        closedHandled = true;
        try {
            if (confirmed)
                onConfirm();
        } finally {
            onClosed();
        }
    });
}

export function formatSkippedReason(reason: BackupImportSkip['reason']): string {
    if (reason === 'not-found')
        return _('Not available on this system');
    return _('Read-only or single-binding only');
}

export function buildImportPreviewSummary(plan: BackupImportPlan): string {
    const parts: string[] = [];
    if (plan.changes.length > 0)
        parts.push(format(_('%d built-in updated'), plan.changes.length));
    if (plan.customCreates.length > 0)
        parts.push(format(_('%d custom created'), plan.customCreates.length));
    if (plan.customUpdates.length > 0)
        parts.push(format(_('%d custom updated'), plan.customUpdates.length));

    const totalUnchanged = plan.unchanged.length + plan.customUnchanged.length;
    parts.push(format(_('%d unchanged'), totalUnchanged));
    parts.push(format(_('%d skipped'), plan.skipped.length));
    return parts.join(' · ');
}

function createWrapContainer(): any {
    if (typeof Adw.WrapBox === 'function') {
        return new Adw.WrapBox({
            child_spacing: 8,
            line_spacing: 6,
            valign: Gtk.Align.CENTER,
        });
    }

    return new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 8,
        valign: Gtk.Align.CENTER,
    });
}

function createShortcutChip(kind: 'added' | 'removed' | 'kept', accel: string): any {
    const shortcutLabel = new Adw.ShortcutLabel({
        accelerator: accel,
        disabled_text: accel,
        valign: Gtk.Align.CENTER,
    });

    if (kind === 'kept') {
        shortcutLabel.add_css_class('dim-label');
        shortcutLabel.set_tooltip_text(_('Unchanged shortcut'));
        return shortcutLabel;
    }

    const chipBox = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 4,
        valign: Gtk.Align.CENTER,
    });

    const prefixLabel = new Gtk.Label({
        label: kind === 'added' ? '+' : '−',
        valign: Gtk.Align.CENTER,
    });
    prefixLabel.add_css_class(kind === 'added' ? 'success' : 'error');
    prefixLabel.add_css_class('heading');

    if (kind === 'removed')
        shortcutLabel.add_css_class('dim-label');

    chipBox.set_tooltip_text(
        kind === 'added' ? _('Added shortcut') : _('Removed shortcut')
    );
    chipBox.append(prefixLabel);
    chipBox.append(shortcutLabel);
    return chipBox;
}

function createDiffRowContainer(title: string, subtitle: string): {row: any; box: any} {
    const row = new Adw.PreferencesRow({
        activatable: false,
    });

    const box = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 6,
        margin_top: 10,
        margin_bottom: 10,
        margin_start: 12,
        margin_end: 12,
    });

    const titleLabel = new Gtk.Label({
        label: title,
        xalign: 0,
        wrap: true,
        wrap_mode: Pango.WrapMode.WORD_CHAR,
    });
    box.append(titleLabel);

    if (subtitle) {
        const subtitleLabel = new Gtk.Label({
            label: subtitle,
            xalign: 0,
            wrap: true,
            wrap_mode: Pango.WrapMode.WORD_CHAR,
        });
        subtitleLabel.add_css_class('dim-label');
        subtitleLabel.add_css_class('caption');
        box.append(subtitleLabel);
    }

    row.set_child(box);
    return {row, box};
}

function createBindingDiffRow(
    title: string,
    subtitle: string,
    currentBindings: readonly string[],
    nextBindings: readonly string[]
): any {
    const {row, box} = createDiffRowContainer(title, subtitle);
    const diff = computeBindingDiff(currentBindings, nextBindings);
    const chipsBox = createWrapContainer();

    for (const accel of diff.removed)
        chipsBox.append(createShortcutChip('removed', accel));
    for (const accel of diff.added)
        chipsBox.append(createShortcutChip('added', accel));
    for (const accel of diff.kept)
        chipsBox.append(createShortcutChip('kept', accel));

    if (diff.reorderedOnly) {
        const reorderedLabel = new Gtk.Label({
            label: _('Order changed'),
            valign: Gtk.Align.CENTER,
        });
        reorderedLabel.add_css_class('dim-label');
        reorderedLabel.add_css_class('caption');
        chipsBox.append(reorderedLabel);
    }

    const cleanNext = sanitizeBindings(nextBindings);
    if (cleanNext.length === 0) {
        const disabledLabel = new Gtk.Label({
            label: _('Will be disabled'),
            valign: Gtk.Align.CENTER,
        });
        disabledLabel.add_css_class('dim-label');
        disabledLabel.add_css_class('caption');
        chipsBox.append(disabledLabel);
    }

    box.append(chipsBox);
    return row;
}

function createNewCustomCommandRow(
    name: string,
    command: string,
    bindings: readonly string[]
): any {
    const {row, box} = createDiffRowContainer(name, command);
    const chipsBox = createWrapContainer();
    const cleanBindings = sanitizeBindings(bindings);

    if (cleanBindings.length === 0) {
        const disabledLabel = new Gtk.Label({
            label: _('Disabled'),
            valign: Gtk.Align.CENTER,
        });
        disabledLabel.add_css_class('dim-label');
        disabledLabel.add_css_class('caption');
        chipsBox.append(disabledLabel);
    } else {
        for (const accel of cleanBindings)
            chipsBox.append(createShortcutChip('added', accel));
    }

    box.append(chipsBox);
    return row;
}

function createRiskWarningRow(title: string, subtitle: string, accelerator: string): any {
    const row = new Adw.ActionRow({
        title: escapeMarkup(title),
        subtitle: escapeMarkup(subtitle),
        title_lines: 2,
        subtitle_lines: 2,
        activatable: false,
    });

    const warningIcon = new Gtk.Image({
        icon_name: 'dialog-warning-symbolic',
        valign: Gtk.Align.CENTER,
    });
    warningIcon.add_css_class('warning');
    row.add_prefix(warningIcon);

    const shortcutLabel = new Adw.ShortcutLabel({
        accelerator,
        disabled_text: accelerator,
        valign: Gtk.Align.CENTER,
    });
    row.add_suffix(shortcutLabel);

    return row;
}

let previewDialogOpen = false;

/**
 * Present a scrollable Adw.Dialog displaying every built-in shortcut change,
 * custom command creation/update, and skipped entry from a dry-run backup
 * import plan, with direct Cancel and Import actions in the header bar.
 */
export function openBackupImportPreviewDialog({
    window,
    plan,
    riskReport,
    onConfirm,
    onClosed,
}: BackupImportPreviewDialogOptions): boolean {
    if (previewDialogOpen)
        return false;
    previewDialogOpen = true;

    const requiresTrustConfirmation = shouldRequirePreviewForBackup(plan);

    const dialog = new Adw.Dialog({
        title: _('Import Preview'),
        content_width: 600,
        content_height: 520,
        can_close: true,
    });

    const toolbarView = new Adw.ToolbarView();
    const headerBar = new Adw.HeaderBar({
        show_start_title_buttons: false,
        show_end_title_buttons: false,
    });

    const cancelButton = new Gtk.Button({
        label: _('Cancel'),
    });
    headerBar.pack_start(cancelButton);

    const importButton = new Gtk.Button({
        label: _('Import'),
        sensitive: !requiresTrustConfirmation,
    });
    importButton.add_css_class('suggested-action');
    headerBar.pack_end(importButton);

    toolbarView.add_top_bar(headerBar);

    if (requiresTrustConfirmation) {
        const warningBanner = new Adw.Banner({
            title: _(
                'This backup registers new custom shell commands. Review every command carefully before importing.'
            ),
            revealed: true,
            use_markup: false,
        });
        toolbarView.add_top_bar(warningBanner);
    }

    const page = new Adw.PreferencesPage();

    const summaryGroup = new Adw.PreferencesGroup({
        title: escapeMarkup(_('Import Summary')),
        description: escapeMarkup(buildImportPreviewSummary(plan)),
    });
    page.add(summaryGroup);

    const riskyBare = riskReport?.riskyBareBindings ?? [];
    const incomingCollisions = riskReport?.incomingCollisions ?? [];
    if (riskyBare.length > 0 || incomingCollisions.length > 0) {
        const risksGroup = new Adw.PreferencesGroup({
            title: escapeMarkup(_('Potential Risks')),
            description: escapeMarkup(
                _('Review these shortcuts before importing to avoid accidental triggers or conflicts.')
            ),
        });

        for (const item of riskyBare) {
            risksGroup.add(
                createRiskWarningRow(
                    item.actionTitle,
                    _('Unmodified typing key may intercept normal typing'),
                    item.accelerator
                )
            );
        }

        for (const collision of incomingCollisions) {
            risksGroup.add(
                createRiskWarningRow(
                    format(_('Shortcut conflict: %s'), collision.actionTitles.join(', ')),
                    _('Multiple actions will share this shortcut after import'),
                    collision.accelerator
                )
            );
        }

        page.add(risksGroup);
    }

    if (plan.changes.length > 0) {
        const builtInGroup = new Adw.PreferencesGroup({
            title: escapeMarkup(
                format(_('Built-in Shortcuts (%d)'), plan.changes.length)
            ),
        });
        for (const change of plan.changes) {
            const subtitle = `${translateGroupTitle(change.action.groupTitle)} · ${change.action.key}`;
            builtInGroup.add(
                createBindingDiffRow(
                    change.action.title,
                    subtitle,
                    change.action.bindings,
                    change.nextBindings
                )
            );
        }
        page.add(builtInGroup);
    }

    let trustConfirmed = !requiresTrustConfirmation;
    if (plan.customCreates.length > 0) {
        const customCreateGroup = new Adw.PreferencesGroup({
            title: escapeMarkup(
                format(_('New Custom Commands (%d)'), plan.customCreates.length)
            ),
            description: escapeMarkup(
                _('These commands will run when their assigned shortcuts are pressed.')
            ),
        });
        for (const create of plan.customCreates) {
            customCreateGroup.add(
                createNewCustomCommandRow(create.name, create.command, create.bindings)
            );
        }

        const trustRow = new Adw.SwitchRow({
            title: escapeMarkup(_('Trust new custom commands')),
            subtitle: escapeMarkup(
                _('Allow MultiBind to register these shell commands as GNOME shortcuts')
            ),
            active: false,
        });
        trustRow.connect('notify::active', () => {
            trustConfirmed = Boolean(trustRow.get_active());
            importButton.set_sensitive(trustConfirmed);
        });
        customCreateGroup.add(trustRow);

        page.add(customCreateGroup);
    }

    if (plan.customUpdates.length > 0) {
        const customUpdateGroup = new Adw.PreferencesGroup({
            title: escapeMarkup(
                format(_('Updated Custom Commands (%d)'), plan.customUpdates.length)
            ),
        });
        for (const update of plan.customUpdates) {
            customUpdateGroup.add(
                createBindingDiffRow(
                    update.action.title,
                    update.action.command ?? '',
                    update.action.bindings,
                    update.nextBindings
                )
            );
        }
        page.add(customUpdateGroup);
    }

    if (plan.skipped.length > 0) {
        const skippedGroup = new Adw.PreferencesGroup();
        const skippedExpander = new Adw.ExpanderRow({
            title: escapeMarkup(
                format(
                    ngettext('%d Skipped Entry', '%d Skipped Entries', plan.skipped.length),
                    plan.skipped.length
                )
            ),
            subtitle: escapeMarkup(
                _('Unavailable or read-only shortcuts that will not be modified')
            ),
            expanded: false,
        });

        for (const item of plan.skipped) {
            const row = new Adw.ActionRow({
                title: escapeMarkup(`${item.schemaId} · ${item.key}`),
                title_lines: 2,
                activatable: false,
            });
            const reasonLabel = new Gtk.Label({
                label: formatSkippedReason(item.reason),
                valign: Gtk.Align.CENTER,
            });
            reasonLabel.add_css_class('dim-label');
            reasonLabel.add_css_class('caption');
            row.add_suffix(reasonLabel);
            skippedExpander.add_row(row);
        }

        skippedGroup.add(skippedExpander);
        page.add(skippedGroup);
    }

    toolbarView.set_content(page);
    dialog.set_child(toolbarView);

    bindPreviewDialogLifecycle(dialog, cancelButton, importButton, {
        canConfirm: () => trustConfirmed,
        onConfirm,
        onClosed: () => {
            previewDialogOpen = false;
            onClosed();
        },
    });

    dialog.present(window);
    return true;
}
