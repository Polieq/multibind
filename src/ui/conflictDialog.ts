import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';

import {CAPABILITIES, type ActionRecord} from '../core/keybindingModel.js';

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
    if (action.capability === CAPABILITIES.STATIC_READONLY)
        return `${action.title} (${action.groupTitle}, static hardware binding)`;
    if (action.capability === CAPABILITIES.SINGLE)
        return `${action.title} (${action.groupTitle}, single-binding only)`;
    return `${action.title} (${action.groupTitle})`;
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
        `This shortcut is already assigned to:`,
        ...conflictingActions.map(action => `• ${formatActionLabel(action)}`),
        '',
    ];

    if (writableConflicts.length > 0 && readonlyConflicts.length === 0) {
        lines.push(
            `Choose "Reassign" to move it to "${targetAction.title}", or "Keep Both" to leave all assignments active.`
        );
    } else if (writableConflicts.length > 0 && readonlyConflicts.length > 0) {
        lines.push(
            `Choose "Reassign" to remove it from writable actions and add it to "${targetAction.title}" (read-only/single bindings will remain unchanged), or "Keep Both".`
        );
    } else {
        lines.push(
            `The conflicting binding is read-only or single-binding only and cannot be reassigned automatically. You can cancel or keep both.`
        );
    }

    const dialog = new Adw.AlertDialog({
        heading: 'Shortcut Conflict Detected',
        body: lines.join('\n'),
        body_use_markup: false,
    });

    const shortcutPreview = new Adw.ShortcutLabel({
        accelerator,
        disabled_text: accelerator,
        halign: Gtk.Align.CENTER,
    });
    dialog.set_extra_child(shortcutPreview);

    dialog.add_response('cancel', 'Cancel');
    dialog.add_response('keep', 'Keep Both');
    if (writableConflicts.length > 0) {
        dialog.add_response('reassign', 'Reassign');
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
