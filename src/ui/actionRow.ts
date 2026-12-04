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
import {isCustomActionComplete} from '../core/keybindingService.js';
import {_, format} from './i18n.js';

export interface ActionRowCallbacks {
    onAdd?: (action: ActionRecord) => void;
    onRemove?: (action: ActionRecord, accelerator: string) => void;
    onReset?: (action: ActionRecord) => void;
    onEditCustom?: (action: ActionRecord) => void;
    onDeleteCustom?: (action: ActionRecord) => void;
    onExpandedChange?: (actionId: string, expanded: boolean) => void;
}

export interface ActionRowOptions {
    expanded?: boolean;
    callbacks?: ActionRowCallbacks;
}

export interface ActionRowController {
    readonly widget: any;
    readonly actionId: string;
    readonly isExpander: boolean;
    update(action: ActionRecord, conflicts: readonly ActionConflict[]): void;
    setExpanded(expanded: boolean): void;
}

function escapeMarkup(text: string): string {
    return GLib.markup_escape_text(text ?? '', -1);
}

function capabilityBadgeText(capability: Capability): string | null {
    if (capability === CAPABILITIES.SINGLE)
        return _('Single-binding only');
    if (capability === CAPABILITIES.STATIC_READONLY)
        return _('Static hardware binding');
    return null;
}

function buildSubtitle(
    action: ActionRecord,
    conflicts: readonly ActionConflict[]
): string {
    const subtitleParts: string[] = [];

    if (action.capability === CAPABILITIES.CUSTOM_MULTI) {
        const commandText = action.command?.trim()
            ? action.command.trim()
            : _('Missing command');
        subtitleParts.push(commandText);
        if (!action.customName?.trim())
            subtitleParts.push(_('Missing name'));
    } else {
        subtitleParts.push(`${action.schemaId} · ${action.key}`);
        const capText = capabilityBadgeText(action.capability);
        if (capText)
            subtitleParts.push(capText);
    }

    if (conflicts.length > 0) {
        const names = conflicts
            .flatMap(c => c.conflictingActions.map(a => a.title))
            .slice(0, 2);
        subtitleParts.push(format(_('Conflict with %s'), names.join(', ')));
    }

    return subtitleParts.join(' — ');
}

function buildRenderSignature(
    action: ActionRecord,
    conflicts: readonly ActionConflict[]
): string {
    const conflictKey = conflicts
        .map(
            c =>
                `${c.normalized}:${c.conflictingActions.map(a => `${a.id}:${a.title}`).join(',')}`
        )
        .join('|');
    return JSON.stringify([
        action.title,
        action.description,
        action.capability,
        action.customName,
        action.command,
        action.customPaths,
        action.isModified,
        action.bindings,
        conflictKey,
    ]);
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
    warningIcon.set_tooltip_text(format(_('Shortcut conflict:\n%s'), conflictSummary));
    return warningIcon;
}

/**
 * Populate a compact header suffix bounded to at most one ShortcutLabel plus a
 * "+N" overflow badge so multi-binding rows never squeeze titles or stretch
 * the preferences window horizontally.
 */
function populateHeaderSuffix(
    suffixBox: any,
    action: ActionRecord,
    conflicts: readonly ActionConflict[]
): void {
    let child = suffixBox.get_first_child();
    while (child) {
        const next = child.get_next_sibling();
        suffixBox.remove(child);
        child = next;
    }

    if (conflicts.length > 0)
        suffixBox.append(createConflictIcon(conflicts));

    if (action.bindings.length === 0) {
        const disabledLabel = new Gtk.Label({
            label: _('Disabled'),
            valign: Gtk.Align.CENTER,
        });
        disabledLabel.add_css_class('dim-label');
        suffixBox.append(disabledLabel);
    } else {
        const firstShortcut = new Adw.ShortcutLabel({
            accelerator: action.bindings[0],
            disabled_text: _('Disabled'),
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
        disabled_text: _('Disabled'),
        valign: Gtk.Align.CENTER,
        margin_top: 6,
        margin_bottom: 6,
    });
    childRow.add_prefix(shortcutLabel);

    if (conflict) {
        const names = conflict.conflictingActions.map(a => a.title).join(', ');
        childRow.set_subtitle(escapeMarkup(format(_('Conflicts with %s'), names)));
        childRow.add_suffix(createConflictIcon([conflict]));
    }

    if (isEditable) {
        const removeButton = new Gtk.Button({
            icon_name: 'list-remove-symbolic',
            valign: Gtk.Align.CENTER,
            tooltip_text: _('Remove shortcut'),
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
    getAction: () => ActionRecord,
    callbacks?: ActionRowCallbacks
): {row: any; sync: (action: ActionRecord) => void} {
    const controlsRow = new Adw.ActionRow({
        activatable: false,
    });

    const buttonBox =
        typeof Adw.WrapBox === 'function'
            ? new Adw.WrapBox({
                  child_spacing: 8,
                  line_spacing: 8,
                  valign: Gtk.Align.CENTER,
                  margin_top: 6,
                  margin_bottom: 6,
              })
            : new Gtk.Box({
                  orientation: Gtk.Orientation.HORIZONTAL,
                  spacing: 8,
                  valign: Gtk.Align.CENTER,
                  margin_top: 6,
                  margin_bottom: 6,
              });

    const addButton = new Gtk.Button({
        label: _('Add Shortcut…'),
        valign: Gtk.Align.CENTER,
    });
    addButton.add_css_class('suggested-action');
    addButton.connect('clicked', () => {
        callbacks?.onAdd?.(getAction());
    });
    buttonBox.append(addButton);

    const isCustom = getAction().capability === CAPABILITIES.CUSTOM_MULTI;
    let sync: (action: ActionRecord) => void;

    if (isCustom) {
        const editButton = new Gtk.Button({
            label: _('Edit Command…'),
            valign: Gtk.Align.CENTER,
        });
        editButton.connect('clicked', () => {
            callbacks?.onEditCustom?.(getAction());
        });
        buttonBox.append(editButton);

        const deleteButton = new Gtk.Button({
            label: _('Delete Command'),
            valign: Gtk.Align.CENTER,
        });
        deleteButton.add_css_class('destructive-action');
        deleteButton.connect('clicked', () => {
            callbacks?.onDeleteCustom?.(getAction());
        });
        buttonBox.append(deleteButton);

        sync = (action: ActionRecord): void => {
            const complete = isCustomActionComplete(action);
            if (!complete && typeof addButton.has_focus === 'function' && addButton.has_focus())
                editButton.grab_focus();
            addButton.set_sensitive(complete);
            addButton.set_tooltip_text(
                complete
                    ? _('Add an alternative shortcut')
                    : _('Set a name and command before adding shortcuts')
            );
        };
    } else {
        const resetButton = new Gtk.Button({
            label: _('Reset to Default'),
            valign: Gtk.Align.CENTER,
        });
        resetButton.connect('clicked', () => {
            callbacks?.onReset?.(getAction());
        });
        buttonBox.append(resetButton);

        sync = (action: ActionRecord): void => {
            if (!action.isModified && typeof resetButton.has_focus === 'function' && resetButton.has_focus())
                addButton.grab_focus();
            resetButton.set_sensitive(action.isModified);
            resetButton.set_tooltip_text(
                action.isModified
                    ? _('Restore this action to its GSettings schema default')
                    : _('Already using the GSettings schema default')
            );
        };
    }

    sync(getAction());
    controlsRow.add_prefix(buttonBox);
    return {row: controlsRow, sync};
}

export function shouldUseExpander(action: ActionRecord): boolean {
    return (
        action.capability === CAPABILITIES.MULTI ||
        action.capability === CAPABILITIES.CUSTOM_MULTI ||
        action.bindings.length > 1
    );
}

/**
 * Create an updatable controller wrapping an Adw.ExpanderRow or Adw.ActionRow
 * so shortcut edits can refresh a single row in place without rebuilding the
 * entire list or losing scroll position.
 */
export function createActionRowController(
    initialAction: ActionRecord,
    initialConflicts: readonly ActionConflict[] = [],
    options: ActionRowOptions = {}
): ActionRowController {
    const isEditable =
        initialAction.capability === CAPABILITIES.MULTI ||
        initialAction.capability === CAPABILITIES.CUSTOM_MULTI;
    const isExpander = shouldUseExpander(initialAction);

    const suffixBox = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 6,
        valign: Gtk.Align.CENTER,
    });
    populateHeaderSuffix(suffixBox, initialAction, initialConflicts);

    let lastSignature = buildRenderSignature(initialAction, initialConflicts);

    if (!isExpander) {
        const row = new Adw.ActionRow({
            title: escapeMarkup(initialAction.title),
            subtitle: escapeMarkup(buildSubtitle(initialAction, initialConflicts)),
            title_lines: 2,
            subtitle_lines: 2,
            activatable: false,
        });

        if (initialAction.description)
            row.set_tooltip_text(initialAction.description);

        row.add_suffix(suffixBox);

        return {
            widget: row,
            actionId: initialAction.id,
            isExpander: false,
            update(nextAction: ActionRecord, nextConflicts: readonly ActionConflict[]): void {
                const nextSignature = buildRenderSignature(nextAction, nextConflicts);
                if (nextSignature === lastSignature)
                    return;
                lastSignature = nextSignature;

                row.set_title(escapeMarkup(nextAction.title));
                row.set_subtitle(escapeMarkup(buildSubtitle(nextAction, nextConflicts)));
                row.set_tooltip_text(nextAction.description || null);
                populateHeaderSuffix(suffixBox, nextAction, nextConflicts);
            },
            setExpanded(_expanded: boolean): void {
                // Non-expander ActionRow has no expanded state.
            },
        };
    }

    const expander = new Adw.ExpanderRow({
        title: escapeMarkup(initialAction.title),
        subtitle: escapeMarkup(buildSubtitle(initialAction, initialConflicts)),
        title_lines: 2,
        subtitle_lines: 2,
        expanded: Boolean(options.expanded),
    });

    if (initialAction.description)
        expander.set_tooltip_text(initialAction.description);

    expander.add_suffix(suffixBox);

    let currentAction = initialAction;
    let currentConflicts: readonly ActionConflict[] = initialConflicts;
    let controls: ReturnType<typeof createControlsChildRow> | null = null;
    let childrenPopulated = false;
    let childrenDirty = false;
    const bindingRows: any[] = [];

    const populateBindingRows = (
        action: ActionRecord,
        conflicts: readonly ActionConflict[]
    ): void => {
        for (const child of bindingRows)
            expander.remove(child);
        bindingRows.length = 0;

        const conflictByNormalized = new Map<string, ActionConflict>();
        for (const conflict of conflicts)
            conflictByNormalized.set(conflict.normalized, conflict);

        if (action.bindings.length === 0) {
            const emptyRow = new Adw.ActionRow({
                title: _('No shortcuts assigned'),
                activatable: false,
            });
            emptyRow.add_css_class('dim-label');
            expander.add_row(emptyRow);
            bindingRows.push(emptyRow);
        } else {
            for (const accel of action.bindings) {
                const conflict = conflictByNormalized.get(normalizeAccelerator(accel));
                const childRow = createBindingChildRow(
                    action,
                    accel,
                    conflict,
                    isEditable,
                    options.callbacks
                );
                expander.add_row(childRow);
                bindingRows.push(childRow);
            }
        }
    };

    const ensureChildrenPopulated = (): void => {
        if (!childrenPopulated) {
            if (isEditable) {
                controls = createControlsChildRow(() => currentAction, options.callbacks);
                expander.add_row(controls.row);
            }
            populateBindingRows(currentAction, currentConflicts);
            childrenPopulated = true;
            childrenDirty = false;
            return;
        }

        if (childrenDirty) {
            controls?.sync(currentAction);
            populateBindingRows(currentAction, currentConflicts);
            childrenDirty = false;
        }
    };

    if (options.expanded)
        ensureChildrenPopulated();

    expander.connect('notify::expanded', () => {
        const isExpanded = Boolean(expander.get_expanded());
        if (isExpanded)
            ensureChildrenPopulated();
        options.callbacks?.onExpandedChange?.(initialAction.id, isExpanded);
    });

    return {
        widget: expander,
        actionId: initialAction.id,
        isExpander: true,
        update(nextAction: ActionRecord, nextConflicts: readonly ActionConflict[]): void {
            const nextSignature = buildRenderSignature(nextAction, nextConflicts);
            if (nextSignature === lastSignature)
                return;
            lastSignature = nextSignature;
            currentAction = nextAction;
            currentConflicts = nextConflicts;

            expander.set_title(escapeMarkup(nextAction.title));
            expander.set_subtitle(escapeMarkup(buildSubtitle(nextAction, nextConflicts)));
            expander.set_tooltip_text(nextAction.description || null);
            populateHeaderSuffix(suffixBox, nextAction, nextConflicts);

            if (expander.get_expanded()) {
                childrenDirty = true;
                ensureChildrenPopulated();
            } else {
                childrenDirty = true;
            }
        },
        setExpanded(expanded: boolean): void {
            if (expanded)
                ensureChildrenPopulated();
            if (Boolean(expander.get_expanded()) !== expanded)
                expander.set_expanded(expanded);
        },
    };
}

/**
 * Create an Adw.ExpanderRow or compact Adw.ActionRow widget.
 */
export function createActionRow(
    action: ActionRecord,
    conflicts: readonly ActionConflict[] = [],
    options: ActionRowOptions = {}
): any {
    return createActionRowController(action, conflicts, options).widget;
}
