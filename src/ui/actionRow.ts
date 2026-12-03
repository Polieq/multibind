import Adw from 'gi://Adw?version=1';
import GLib from 'gi://GLib?version=2.0';
import Gtk from 'gi://Gtk?version=4.0';

import type {ActionConflict} from '../core/conflictDetector.js';
import {
    CAPABILITIES,
    normalizeAccelerator,
    type ActionRecord,
    type Capability,
} from '../core/keybindingModel.js';

export interface ActionRowCallbacks {
    onAdd?: (action: ActionRecord) => void;
    onRemove?: (action: ActionRecord, accelerator: string) => void;
    onReset?: (action: ActionRecord) => void;
    onExpandedChange?: (actionId: string, expanded: boolean) => void;
}

export interface ActionRowOptions {
    expanded?: boolean;
    callbacks?: ActionRowCallbacks;
}

function escapeMarkup(text: string): string {
    return GLib.markup_escape_text(text ?? '', -1);
}

function capabilityBadgeText(capability: Capability): string | null {
    if (capability === CAPABILITIES.SINGLE)
        return 'Single-binding only';
    if (capability === CAPABILITIES.STATIC_READONLY)
        return 'Static hardware binding';
    return null;
}

function createConflictIcon(conflicts: readonly ActionConflict[]): any {
    const warningIcon = new Gtk.Image({
        icon_name: 'dialog-warning-symbolic',
        valign: Gtk.Align.CENTER,
    });
    warningIcon.add_css_class('warning');
    const conflictSummary = conflicts
        .map(c => `${c.accelerator}: ${c.conflictingActions.map(a => a.title).join(', ')}`)
        .join('\n');
    warningIcon.set_tooltip_text(`Shortcut conflict:\n${conflictSummary}`);
    return warningIcon;
}

/**
 * Build a compact header suffix bounded to at most one ShortcutLabel plus a
 * "+N" overflow badge so multi-binding rows never squeeze titles or stretch
 * the preferences window horizontally.
 */
function createHeaderSuffix(
    action: ActionRecord,
    conflicts: readonly ActionConflict[]
): any {
    const suffixBox = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 6,
        valign: Gtk.Align.CENTER,
    });

    if (conflicts.length > 0)
        suffixBox.append(createConflictIcon(conflicts));

    if (action.bindings.length === 0) {
        const disabledLabel = new Gtk.Label({
            label: 'Disabled',
            valign: Gtk.Align.CENTER,
        });
        disabledLabel.add_css_class('dim-label');
        suffixBox.append(disabledLabel);
    } else {
        const firstShortcut = new Adw.ShortcutLabel({
            accelerator: action.bindings[0],
            disabled_text: 'Disabled',
            valign: Gtk.Align.CENTER,
        });
        suffixBox.append(firstShortcut);

        if (action.bindings.length > 1) {
            const extraCount = action.bindings.length - 1;
            const moreLabel = new Gtk.Label({
                label: `+${extraCount}`,
                valign: Gtk.Align.CENTER,
                tooltip_text: action.bindings.join('\n'),
            });
            moreLabel.add_css_class('dim-label');
            moreLabel.add_css_class('caption');
            moreLabel.add_css_class('numeric');
            suffixBox.append(moreLabel);
        }
    }

    return suffixBox;
}

function createBindingChildRow(
    action: ActionRecord,
    accel: string,
    conflict: ActionConflict | undefined,
    isEditable: boolean,
    callbacks?: ActionRowCallbacks
): any {
    const childRow = new Adw.ActionRow({
        activatable: false,
        subtitle_lines: 2,
    });

    const shortcutLabel = new Adw.ShortcutLabel({
        accelerator: accel,
        disabled_text: 'Disabled',
        valign: Gtk.Align.CENTER,
        margin_top: 6,
        margin_bottom: 6,
    });
    childRow.add_prefix(shortcutLabel);

    if (conflict) {
        const names = conflict.conflictingActions.map(a => a.title).join(', ');
        childRow.set_subtitle(escapeMarkup(`Conflicts with ${names}`));
        childRow.add_suffix(createConflictIcon([conflict]));
    }

    if (isEditable) {
        const removeButton = new Gtk.Button({
            icon_name: 'list-remove-symbolic',
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Remove shortcut',
        });
        removeButton.add_css_class('flat');
        removeButton.connect('clicked', () => {
            callbacks?.onRemove?.(action, accel);
        });
        childRow.add_suffix(removeButton);
    }

    return childRow;
}

function createControlsChildRow(
    action: ActionRecord,
    callbacks?: ActionRowCallbacks
): any {
    const controlsRow = new Adw.ActionRow({
        activatable: false,
    });

    const buttonBox = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 8,
        valign: Gtk.Align.CENTER,
        margin_top: 6,
        margin_bottom: 6,
    });

    const addButton = new Gtk.Button({
        label: 'Add Shortcut…',
        valign: Gtk.Align.CENTER,
    });
    addButton.add_css_class('suggested-action');
    addButton.connect('clicked', () => {
        callbacks?.onAdd?.(action);
    });
    buttonBox.append(addButton);

    const resetButton = new Gtk.Button({
        label: 'Reset to Default',
        valign: Gtk.Align.CENTER,
        sensitive: action.isModified,
        tooltip_text: action.isModified
            ? 'Restore this action to its GSettings schema default'
            : 'Already using the GSettings schema default',
    });
    resetButton.connect('clicked', () => {
        callbacks?.onReset?.(action);
    });
    buttonBox.append(resetButton);

    controlsRow.add_prefix(buttonBox);
    return controlsRow;
}

/**
 * Create an Adw.ExpanderRow (for editable multi-binding actions or read-only
 * actions with 2+ bindings) or a compact Adw.ActionRow (for read-only single
 * actions) without ever causing horizontal overflow.
 */
export function createActionRow(
    action: ActionRecord,
    conflicts: readonly ActionConflict[] = [],
    options: ActionRowOptions = {}
): any {
    const subtitleParts = [`${action.schemaId} · ${action.key}`];

    const capText = capabilityBadgeText(action.capability);
    if (capText)
        subtitleParts.push(capText);

    if (conflicts.length > 0) {
        const names = conflicts
            .flatMap(c => c.conflictingActions.map(a => a.title))
            .slice(0, 2);
        subtitleParts.push(`Conflict with ${names.join(', ')}`);
    }

    const isEditable = action.capability === CAPABILITIES.MULTI;
    const useExpander = isEditable || action.bindings.length > 1;
    const headerSuffix = createHeaderSuffix(action, conflicts);

    if (!useExpander) {
        const row = new Adw.ActionRow({
            title: escapeMarkup(action.title),
            subtitle: escapeMarkup(subtitleParts.join(' — ')),
            title_lines: 2,
            subtitle_lines: 2,
            activatable: false,
        });

        if (action.description)
            row.set_tooltip_text(action.description);

        row.add_suffix(headerSuffix);
        return row;
    }

    const expander = new Adw.ExpanderRow({
        title: escapeMarkup(action.title),
        subtitle: escapeMarkup(subtitleParts.join(' — ')),
        title_lines: 2,
        subtitle_lines: 2,
        expanded: Boolean(options.expanded),
    });

    if (action.description)
        expander.set_tooltip_text(action.description);

    expander.add_suffix(headerSuffix);

    const conflictByNormalized = new Map<string, ActionConflict>();
    for (const conflict of conflicts)
        conflictByNormalized.set(conflict.normalized, conflict);

    if (action.bindings.length === 0) {
        const emptyRow = new Adw.ActionRow({
            title: 'No shortcuts assigned',
            activatable: false,
        });
        emptyRow.add_css_class('dim-label');
        expander.add_row(emptyRow);
    } else {
        for (const accel of action.bindings) {
            const conflict = conflictByNormalized.get(normalizeAccelerator(accel));
            expander.add_row(
                createBindingChildRow(action, accel, conflict, isEditable, options.callbacks)
            );
        }
    }

    if (isEditable)
        expander.add_row(createControlsChildRow(action, options.callbacks));

    if (options.callbacks?.onExpandedChange) {
        expander.connect('notify::expanded', () => {
            options.callbacks?.onExpandedChange?.(action.id, expander.get_expanded());
        });
    }

    return expander;
}
