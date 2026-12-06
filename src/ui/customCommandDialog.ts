import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';

import {CAPABILITIES, type ActionRecord} from '../core/keybindingModel.js';
import type {KeybindingService, MutationResult} from '../core/keybindingService.js';
import {createBanner, createShortcutLabel, setBannerTitle} from './compat.js';
import {openConflictWarningDialog} from './conflictDialog.js';
import {_, format} from './i18n.js';
import {openShortcutCaptureDialog} from './shortcutCaptureDialog.js';

export type CustomCommandDialogMode = 'create' | 'edit';

export interface CustomCommandDialogOptions {
    mode: CustomCommandDialogMode;
    window: any;
    service: KeybindingService;
    action?: ActionRecord;
    onResult: (result: MutationResult, successMessage: string) => void;
}

let customCommandDialogOpen = false;

function hasDuplicateCustomIdentity(
    service: KeybindingService,
    name: string,
    command: string
): boolean {
    return service.getActions().some(
        existing =>
            existing.capability === CAPABILITIES.CUSTOM_MULTI &&
            (existing.customName ?? '').trim() === name &&
            (existing.command ?? '').trim() === command
    );
}

/**
 * Open a modal Adw.Dialog to create a new custom command (with an optional
 * initial shortcut and conflict check) or edit an existing custom command's
 * name and shell command.
 */
export function openCustomCommandDialog({
    mode,
    window,
    service,
    action,
    onResult,
}: CustomCommandDialogOptions): void {
    if (customCommandDialogOpen)
        return;
    if (mode === 'edit' && !action)
        return;

    customCommandDialogOpen = true;
    const isCreate = mode === 'create';

    const dialog = new Adw.Dialog({
        title: isCreate ? _('New Custom Command') : _('Edit Custom Command'),
        content_width: 460,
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

    const saveButton = new Gtk.Button({
        label: _('Save'),
    });
    saveButton.add_css_class('suggested-action');
    headerBar.pack_end(saveButton);

    toolbarView.add_top_bar(headerBar);

    const errorBanner = createBanner({
        title: '',
        revealed: false,
    });
    toolbarView.add_top_bar(errorBanner);

    const showError = (message: string): void => {
        setBannerTitle(errorBanner, message);
        errorBanner.set_revealed(true);
    };

    const hideError = (): void => {
        if (errorBanner.get_revealed()) {
            errorBanner.set_revealed(false);
            setBannerTitle(errorBanner, '');
        }
    };

    const contentBox = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 18,
        margin_top: 18,
        margin_bottom: 18,
        margin_start: 18,
        margin_end: 18,
    });

    const detailsGroup = new Adw.PreferencesGroup({
        title: _('Command Details'),
    });

    const nameRow = new Adw.EntryRow({
        title: _('Name'),
        text: isCreate ? '' : (action?.customName ?? ''),
    });
    nameRow.connect('changed', hideError);
    detailsGroup.add(nameRow);

    const commandRow = new Adw.EntryRow({
        title: _('Command'),
        text: isCreate ? '' : (action?.command ?? ''),
    });
    commandRow.connect('changed', hideError);
    detailsGroup.add(commandRow);

    contentBox.append(detailsGroup);

    let initialShortcut: string | null = null;
    if (isCreate) {
        const shortcutGroup = new Adw.PreferencesGroup({
            title: _('Initial Shortcut (Optional)'),
        });

        const shortcutRow = new Adw.ActionRow({
            title: _('Shortcut'),
            subtitle: _('Assign an initial shortcut now or add more later'),
            activatable: false,
        });

        const controlsBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 6,
            valign: Gtk.Align.CENTER,
        });

        const shortcutLabel = createShortcutLabel({
            accelerator: '',
            disabledText: _('None'),
            valign: Gtk.Align.CENTER,
        });

        const setShortcutButton = new Gtk.Button({
            label: _('Set Shortcut…'),
            valign: Gtk.Align.CENTER,
        });

        const clearShortcutButton = new Gtk.Button({
            label: _('Clear'),
            valign: Gtk.Align.CENTER,
            sensitive: false,
        });

        const syncShortcutRow = (): void => {
            shortcutLabel.set_accelerator(initialShortcut ?? '');
            clearShortcutButton.set_sensitive(initialShortcut !== null);
        };

        setShortcutButton.connect('clicked', () => {
            hideError();
            openShortcutCaptureDialog({
                window,
                title: nameRow.get_text().trim() || _('New Custom Command'),
                existingBindings: initialShortcut ? [initialShortcut] : [],
                onCapture: (accel: string) => {
                    initialShortcut = accel;
                    syncShortcutRow();
                },
            });
        });

        clearShortcutButton.connect('clicked', () => {
            initialShortcut = null;
            syncShortcutRow();
        });

        controlsBox.append(shortcutLabel);
        controlsBox.append(setShortcutButton);
        controlsBox.append(clearShortcutButton);
        shortcutRow.add_suffix(controlsBox);
        shortcutGroup.add(shortcutRow);
        contentBox.append(shortcutGroup);
    }

    toolbarView.set_content(contentBox);
    dialog.set_child(toolbarView);

    let saving = false;

    const finishSuccess = (result: MutationResult, message: string): void => {
        dialog.close();
        onResult(result, message);
    };

    const handleSave = (): void => {
        if (saving)
            return;
        hideError();

        const name = nameRow.get_text().trim();
        const command = commandRow.get_text().trim();

        if (!name) {
            showError(_('Enter a name for the custom command.'));
            nameRow.grab_focus();
            return;
        }

        if (!command) {
            showError(_('Enter a command to run.'));
            commandRow.grab_focus();
            return;
        }

        if (!isCreate && action) {
            const result = service.updateCustomCommand(action.id, name, command);
            if (!result.ok) {
                showError(result.error ?? _('Failed to update custom command.'));
                return;
            }
            finishSuccess(result, format(_('Updated custom command "%s"'), name));
            return;
        }

        if (!initialShortcut) {
            const result = service.createCustomCommand(name, command, []);
            if (!result.ok) {
                showError(result.error ?? _('Failed to create custom command.'));
                return;
            }
            finishSuccess(result, format(_('Created custom command "%s"'), name));
            return;
        }

        if (hasDuplicateCustomIdentity(service, name, command)) {
            showError(
                format(
                    _('A custom command named "%1$s" with command "%2$s" already exists.'),
                    name,
                    command
                )
            );
            return;
        }

        const accel = initialShortcut;
        const conflicts = service.findConflictsForAccelerator(accel);
        if (conflicts.length === 0) {
            const result = service.createCustomCommand(name, command, [accel]);
            if (!result.ok) {
                showError(result.error ?? _('Failed to create custom command.'));
                return;
            }
            finishSuccess(result, format(_('Created custom command "%s"'), name));
            return;
        }

        saving = true;
        const opened = openConflictWarningDialog({
            window,
            targetAction: {title: name},
            accelerator: accel,
            conflictingActions: conflicts,
            onDecision: decision => {
                saving = false;
                if (decision === 'cancel')
                    return;

                const reassignConflicts = decision === 'reassign';
                const result = service.createCustomCommand(name, command, [accel], {
                    reassignConflicts,
                });
                if (!result.ok) {
                    showError(result.error ?? _('Failed to create custom command.'));
                    return;
                }

                const message = reassignConflicts
                    ? format(
                          _('Created custom command "%s" and reassigned shortcut'),
                          name
                      )
                    : format(
                          _('Created custom command "%s" (kept existing bindings)'),
                          name
                      );
                finishSuccess(result, message);
            },
        });
        if (!opened)
            saving = false;
    };

    cancelButton.connect('clicked', () => {
        dialog.close();
    });
    saveButton.connect('clicked', handleSave);

    nameRow.connect('entry-activated', () => {
        if (!commandRow.get_text().trim())
            commandRow.grab_focus();
        else
            handleSave();
    });
    commandRow.connect('entry-activated', handleSave);

    dialog.connect('map', () => {
        nameRow.grab_focus();
    });
    dialog.connect('closed', () => {
        customCommandDialogOpen = false;
    });

    dialog.present(window);
}
