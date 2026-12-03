import Adw from 'gi://Adw?version=1';
import GLib from 'gi://GLib?version=2.0';
import Gtk from 'gi://Gtk?version=4.0';

import type {ActionConflict} from '../core/conflictDetector.js';
import {CAPABILITIES, type ActionRecord, type Capability} from '../core/keybindingModel.js';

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

/**
 * Create an Adw.ActionRow displaying a GNOME keybinding action, all of its
 * assigned shortcuts via Adw.ShortcutLabel, capability notes, and conflicts.
 */
export function createActionRow(
    action: ActionRecord,
    conflicts: readonly ActionConflict[] = []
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

    const row = new Adw.ActionRow({
        title: escapeMarkup(action.title),
        subtitle: escapeMarkup(subtitleParts.join(' — ')),
        activatable: false,
    });

    if (action.description)
        row.set_tooltip_text(action.description);

    const suffixBox = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 6,
        valign: Gtk.Align.CENTER,
    });

    if (conflicts.length > 0) {
        const warningIcon = new Gtk.Image({
            icon_name: 'dialog-warning-symbolic',
            valign: Gtk.Align.CENTER,
        });
        warningIcon.add_css_class('warning');
        const conflictSummary = conflicts
            .map(c => `${c.accelerator}: ${c.conflictingActions.map(a => a.title).join(', ')}`)
            .join('\n');
        warningIcon.set_tooltip_text(`Shortcut conflict:\n${conflictSummary}`);
        suffixBox.append(warningIcon);
    }

    if (action.bindings.length === 0) {
        const disabledLabel = new Gtk.Label({
            label: 'Disabled',
            valign: Gtk.Align.CENTER,
        });
        disabledLabel.add_css_class('dim-label');
        suffixBox.append(disabledLabel);
    } else {
        for (const accel of action.bindings) {
            const shortcutLabel = new Adw.ShortcutLabel({
                accelerator: accel,
                disabled_text: 'Disabled',
                valign: Gtk.Align.CENTER,
            });
            suffixBox.append(shortcutLabel);
        }
    }

    row.add_suffix(suffixBox);
    return row;
}
