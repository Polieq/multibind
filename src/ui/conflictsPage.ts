import Adw from 'gi://Adw?version=1';
import GLib from 'gi://GLib?version=2.0';
import Gtk from 'gi://Gtk?version=4.0';

import {
    CAPABILITIES,
    normalizeAccelerator,
    type ActionRecord,
} from '../core/keybindingModel.js';
import type {KeybindingSnapshot} from '../core/keybindingService.js';
import {createShortcutLabel} from './compat.js';
import {createScrollPreserver} from './scrollPreserver.js';
import {_, format, ngettext, translateGroupTitle} from './i18n.js';

export interface ConflictsPageCallbacks {
    onNavigateToAction: (action: ActionRecord) => void;
    onRemoveBinding: (action: ActionRecord, accelerator: string) => void;
}

export interface ConflictsPageController {
    readonly page: any;
    refresh(snapshot: KeybindingSnapshot): void;
    dispose(): void;
}

function escapeMarkup(text: string): string {
    return GLib.markup_escape_text(text ?? '', -1);
}

function findMatchingBinding(action: ActionRecord, normalizedTarget: string): string {
    for (const binding of action.bindings) {
        if (normalizeAccelerator(binding) === normalizedTarget)
            return binding;
    }
    return normalizedTarget;
}

function capabilityNote(action: ActionRecord): string | null {
    if (action.capability === CAPABILITIES.STATIC_READONLY)
        return _('Static hardware binding');
    if (action.capability === CAPABILITIES.SINGLE)
        return _('Single-binding only');
    return null;
}

/**
 * Create the dedicated Conflicts Adw.PreferencesPage grouping collisions by
 * normalized accelerator with one-click navigation and quick removal.
 */
export function createConflictsPage(
    window: any,
    initialSnapshot: KeybindingSnapshot,
    callbacks: ConflictsPageCallbacks
): ConflictsPageController {
    const page = new Adw.PreferencesPage({
        title: _('Conflicts'),
        icon_name: 'dialog-warning-symbolic',
    });

    const scrollPreserver = createScrollPreserver(page, window);
    const activeGroups: any[] = [];

    const clearGroups = (): void => {
        for (const group of activeGroups)
            page.remove(group);
        activeGroups.length = 0;
    };

    const addGroup = (group: any): void => {
        page.add(group);
        activeGroups.push(group);
    };

    const render = (snapshot: KeybindingSnapshot): void => {
        clearGroups();

        const entries = [...snapshot.conflicts.byAccelerator.entries()].sort((a, b) =>
            a[0].localeCompare(b[0])
        );

        if (entries.length === 0) {
            const emptyGroup = new Adw.PreferencesGroup();
            const statusPage = new Adw.StatusPage({
                icon_name: 'emblem-ok-symbolic',
                title: _('No Shortcut Conflicts'),
                description: _(
                    'Every assigned keyboard shortcut is unique across all discovered GNOME schemas.'
                ),
            });
            emptyGroup.add(statusPage);
            addGroup(emptyGroup);
            return;
        }

        const totalAccels = snapshot.conflicts.totalConflictingAccelerators;
        const totalActions = snapshot.conflicts.totalAffectedActions;
        const shortcutCountText = format(
            ngettext('%d conflicting shortcut', '%d conflicting shortcuts', totalAccels),
            totalAccels
        );
        const actionCountText = format(
            ngettext('%d action', '%d actions', totalActions),
            totalActions
        );
        const summaryGroup = new Adw.PreferencesGroup({
            title: _('Active Shortcut Conflicts'),
            description: format(
                _(
                    '%1$s across %2$s. Select any action to inspect and edit it in Shortcuts.'
                ),
                shortcutCountText,
                actionCountText
            ),
        });
        addGroup(summaryGroup);

        for (const [normalizedAccel, actions] of entries) {
            const displayAccel =
                actions.length > 0
                    ? findMatchingBinding(actions[0], normalizedAccel)
                    : normalizedAccel;

            const conflictGroup = new Adw.PreferencesGroup({
                title: escapeMarkup(
                    format(
                        ngettext(
                            '%d action shares this shortcut',
                            '%d actions share this shortcut',
                            actions.length
                        ),
                        actions.length
                    )
                ),
                description: escapeMarkup(displayAccel),
            });

            const headerShortcut = createShortcutLabel({
                accelerator: displayAccel,
                disabledText: displayAccel,
                valign: Gtk.Align.CENTER,
            });
            conflictGroup.set_header_suffix(headerShortcut);

            for (const action of actions) {
                const rawBinding = findMatchingBinding(action, normalizedAccel);
                const locationLabel =
                    action.capability === CAPABILITIES.CUSTOM_MULTI
                        ? action.command || action.path || action.key
                        : action.key;
                const subtitleParts = [
                    `${translateGroupTitle(action.groupTitle)} · ${locationLabel}`,
                ];
                const note = capabilityNote(action);
                if (note)
                    subtitleParts.push(note);

                const row = new Adw.ActionRow({
                    title: escapeMarkup(action.title),
                    subtitle: escapeMarkup(subtitleParts.join(' — ')),
                    title_lines: 2,
                    subtitle_lines: 2,
                    activatable: true,
                });

                row.connect('activated', () => {
                    callbacks.onNavigateToAction(action);
                });

                if (
                    action.capability === CAPABILITIES.MULTI ||
                    action.capability === CAPABILITIES.CUSTOM_MULTI
                ) {
                    const removeButton = new Gtk.Button({
                        icon_name: 'list-remove-symbolic',
                        valign: Gtk.Align.CENTER,
                        tooltip_text: _('Remove conflicting shortcut from this action'),
                    });
                    removeButton.add_css_class('flat');
                    removeButton.connect('clicked', () => {
                        callbacks.onRemoveBinding(action, rawBinding);
                    });
                    row.add_suffix(removeButton);
                }

                const jumpButton = new Gtk.Button({
                    icon_name: 'go-next-symbolic',
                    valign: Gtk.Align.CENTER,
                    tooltip_text: _('Go to action in Shortcuts'),
                });
                jumpButton.add_css_class('flat');
                jumpButton.connect('clicked', () => {
                    callbacks.onNavigateToAction(action);
                });
                row.add_suffix(jumpButton);

                conflictGroup.add(row);
            }

            addGroup(conflictGroup);
        }
    };

    render(initialSnapshot);

    return {
        page,
        refresh(snapshot: KeybindingSnapshot): void {
            scrollPreserver.preserveDuring(() => {
                render(snapshot);
            }, page);
        },
        dispose(): void {
            scrollPreserver.dispose();
        },
    };
}
