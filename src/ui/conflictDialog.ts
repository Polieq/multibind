import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';

import {CAPABILITIES, type ActionRecord} from '../core/keybindingModel.js';
import {_, format, translateGroupTitle} from './i18n.js';

export type ConflictDecision = 'cancel' | 'keep' | 'reassign';

export interface ConflictDialogOptions {
    window: any;
    targetAction: {readonly title: string};
    accelerator: string;
    conflictingActions: readonly ActionRecord[];
    onDecision: (decision: ConflictDecision) => void;
}

let conflictDialogOpen = false;

function isWritableConflict(action: ActionRecord): boolean {
    return (
        (action.capability === CAPABILITIES.MULTI && action.valueType === 'as') ||
        action.capability === CAPABILITIES.CUSTOM_MULTI
    );
}

function formatActionLabel(action: ActionRecord): string {
    const groupTitle = translateGroupTitle(action.groupTitle);
    if (action.capability === CAPABILITIES.STATIC_READONLY)
        return format(_('%1$s (%2$s, static hardware binding)'), action.title, groupTitle);
    if (action.capability === CAPABILITIES.SINGLE)
        return format(_('%1$s (%2$s, single-binding only)'), action.title, groupTitle);
    return format(_('%1$s (%2$s)'), action.title, groupTitle);
}

/**
 * Present an interactive Adw.AlertDialog warning the user before saving a
 * shortcut that already collides with one or more existing actions.
 *
 * Offers Cancel, Keep Both, and (when at least one colliding action is a
 * writable multi-binding action) Reassign.
 */
export function openConflictWarningDialog({
    window,
    targetAction,
    accelerator,
    conflictingActions,
    onDecision,
}: ConflictDialogOptions): boolean {
    if (conflictDialogOpen)
        return false;
    conflictDialogOpen = true;

    const writableConflicts = conflictingActions.filter(isWritableConflict);
    const readonlyConflicts = conflictingActions.filter(
        action => !isWritableConflict(action)
    );

    const lines: string[] = [
        _('This shortcut is already assigned to:'),
        ...conflictingActions.map(action => `• ${formatActionLabel(action)}`),
        '',
    ];

    if (writableConflicts.length > 0 && readonlyConflicts.length === 0) {
        lines.push(
            format(
                _(
                    'Choose "Reassign" to move it to "%s", or "Keep Both" to leave all assignments active.'
                ),
                targetAction.title
            )
        );
    } else if (writableConflicts.length > 0 && readonlyConflicts.length > 0) {
        lines.push(
            format(
                _(
                    'Choose "Reassign" to remove it from writable actions and add it to "%s" (read-only/single bindings will remain unchanged), or "Keep Both".'
                ),
                targetAction.title
            )
        );
    } else {
        lines.push(
            _(
                'The conflicting binding is read-only or single-binding only and cannot be reassigned automatically. You can cancel or keep both.'
            )
        );
    }

    const dialog = new Adw.AlertDialog({
        heading: _('Shortcut Conflict Detected'),
        body: lines.join('\n'),
        body_use_markup: false,
    });

    const shortcutPreview = new Adw.ShortcutLabel({
        accelerator,
        disabled_text: accelerator,
        halign: Gtk.Align.CENTER,
    });
    dialog.set_extra_child(shortcutPreview);

    dialog.add_response('cancel', _('Cancel'));
    dialog.add_response('keep', _('Keep Both'));
    if (writableConflicts.length > 0) {
        dialog.add_response('reassign', _('Reassign'));
        dialog.set_response_appearance('reassign', Adw.ResponseAppearance.DESTRUCTIVE);
    }

    dialog.set_default_response('cancel');
    dialog.set_close_response('cancel');

    let decided = false;
    dialog.connect('response', (_dlg: any, responseId: string) => {
        if (decided)
            return;
        decided = true;
        if (responseId === 'keep' || responseId === 'reassign')
            onDecision(responseId);
        else
            onDecision('cancel');
    });

    dialog.connect('closed', () => {
        conflictDialogOpen = false;
        if (!decided) {
            decided = true;
            onDecision('cancel');
        }
    });

    dialog.present(window);
    return true;
}
