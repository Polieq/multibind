import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import GLib from 'gi://GLib?version=2.0';
import Gtk from 'gi://Gtk?version=4.0';
import {gettext as _} from 'gettext';

import {normalizeAccelerator, type ActionRecord} from '../core/keybindingModel.js';

export interface ShortcutCaptureOptions {
    window: any;
    action?: ActionRecord;
    title?: string;
    existingBindings?: readonly string[];
    onCapture: (accelerator: string) => void;
}

let captureDialogOpen = false;

function isAllowedUnmodifiedKey(keyval: number, accelName: string): boolean {
    if (keyval >= Gdk.KEY_F1 && keyval <= Gdk.KEY_F35)
        return true;
    // X11 XF86 hardware/media keysym range (GTK4 accelerator_name strips the "XF86" prefix)
    if (keyval >= 0x10080000 && keyval <= 0x1008ffff)
        return true;
    if (accelName.startsWith('XF86'))
        return true;
    return (
        keyval === Gdk.KEY_Print ||
        keyval === Gdk.KEY_Pause ||
        keyval === Gdk.KEY_Break ||
        keyval === Gdk.KEY_Scroll_Lock
    );
}

/**
 * Open a modal Adw.Dialog that captures a keyboard shortcut using
 * Gtk.EventControllerKey and Wayland shortcut inhibition so compositor-grabbed
 * combinations (such as <Super>...) can be recorded reliably.
 */
export function openShortcutCaptureDialog({
    window,
    action,
    title,
    existingBindings,
    onCapture,
}: ShortcutCaptureOptions): void {
    if (captureDialogOpen)
        return;
    captureDialogOpen = true;

    const resolvedTitle = title ?? action?.title ?? _('Shortcut');
    const resolvedBindings = existingBindings ?? action?.bindings ?? [];

    const dialog = new Adw.Dialog({
        title: action ? _('Add Shortcut') : _('Set Shortcut'),
        content_width: 420,
        can_close: true,
    });

    const toolbarView = new Adw.ToolbarView();
    toolbarView.add_top_bar(new Adw.HeaderBar());

    const contentBox = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 14,
        margin_top: 24,
        margin_bottom: 24,
        margin_start: 24,
        margin_end: 24,
        halign: Gtk.Align.FILL,
        focusable: true,
    });

    const icon = new Gtk.Image({
        icon_name: 'preferences-desktop-keyboard-shortcuts-symbolic',
        pixel_size: 48,
        halign: Gtk.Align.CENTER,
    });
    icon.add_css_class('dim-label');
    contentBox.append(icon);

    const actionLabel = new Gtk.Label({
        label: resolvedTitle,
        wrap: true,
        justify: Gtk.Justification.CENTER,
        halign: Gtk.Align.CENTER,
    });
    actionLabel.add_css_class('title-3');
    contentBox.append(actionLabel);

    const promptLabel = new Gtk.Label({
        label: action
            ? _('Press a key combination to add as an alternative shortcut, or press Esc to cancel.')
            : _('Press a key combination to assign, or press Esc to cancel.'),
        wrap: true,
        justify: Gtk.Justification.CENTER,
        halign: Gtk.Align.CENTER,
    });
    promptLabel.add_css_class('dim-label');
    contentBox.append(promptLabel);

    const statusLabel = new Gtk.Label({
        label: '',
        wrap: true,
        justify: Gtk.Justification.CENTER,
        halign: Gtk.Align.CENTER,
        visible: false,
    });
    statusLabel.add_css_class('error');
    contentBox.append(statusLabel);

    const inhibitHintLabel = new Gtk.Label({
        label: _(
            'System shortcut capture is not active — shortcuts already used by GNOME may not be recorded. You can request access in Overview → Preferences.'
        ),
        wrap: true,
        justify: Gtk.Justification.CENTER,
        halign: Gtk.Align.CENTER,
        visible: false,
    });
    inhibitHintLabel.add_css_class('dim-label');
    inhibitHintLabel.add_css_class('caption');
    contentBox.append(inhibitHintLabel);

    const cancelButton = new Gtk.Button({
        label: _('Cancel'),
        halign: Gtk.Align.CENTER,
        margin_top: 6,
    });
    cancelButton.connect('clicked', () => {
        dialog.close();
    });
    contentBox.append(cancelButton);

    toolbarView.set_content(contentBox);
    dialog.set_child(toolbarView);

    let inhibited = false;
    let inhibitedSurface: any = null;
    let inhibitSignalId: number | null = null;
    let inhibitHintTimerId: number | null = null;
    let dialogClosed = false;
    let suspendedQuitAccels: string[] | null = null;
    let suspendedApp: any = null;

    const getToplevelSurface = (): any => {
        const dialogSurface =
            typeof dialog.get_root === 'function'
                ? (dialog.get_root()?.get_surface?.() ?? null)
                : null;
        if (dialogSurface)
            return dialogSurface;
        if (!window)
            return null;
        if (typeof window.get_surface === 'function')
            return window.get_surface();
        if (typeof window.get_root === 'function')
            return window.get_root()?.get_surface?.() ?? null;
        return null;
    };

    const getApplication = (): any => {
        if (typeof window?.get_application === 'function')
            return window.get_application() ?? null;
        const dialogRoot =
            typeof dialog.get_root === 'function' ? dialog.get_root() : null;
        if (typeof dialogRoot?.get_application === 'function')
            return dialogRoot.get_application() ?? null;
        const windowRoot =
            typeof window?.get_root === 'function' ? window.get_root() : null;
        if (typeof windowRoot?.get_application === 'function')
            return windowRoot.get_application() ?? null;
        return null;
    };

    const suspendAppQuitAccels = (): void => {
        if (suspendedQuitAccels !== null)
            return;
        const app = getApplication();
        if (
            app &&
            typeof app.get_accels_for_action === 'function' &&
            typeof app.set_accels_for_action === 'function'
        ) {
            const accels = app.get_accels_for_action('app.quit');
            if (Array.isArray(accels) && accels.length > 0) {
                suspendedApp = app;
                suspendedQuitAccels = [...accels];
                app.set_accels_for_action('app.quit', []);
            }
        }
    };

    const restoreAppQuitAccels = (): void => {
        if (suspendedQuitAccels === null)
            return;
        const savedAccels = suspendedQuitAccels;
        const app = suspendedApp ?? getApplication();
        suspendedQuitAccels = null;
        suspendedApp = null;
        if (app && typeof app.set_accels_for_action === 'function') {
            try {
                app.set_accels_for_action('app.quit', savedAccels);
            } catch {
                // Ignore teardown errors when application is already gone
            }
        }
    };

    const clearInhibitMonitors = (): void => {
        if (inhibitHintTimerId !== null) {
            GLib.Source.remove(inhibitHintTimerId);
            inhibitHintTimerId = null;
        }
        if (inhibitedSurface && inhibitSignalId !== null) {
            try {
                inhibitedSurface.disconnect(inhibitSignalId);
            } catch {
                // Ignore disconnect errors during teardown
            }
            inhibitSignalId = null;
        }
    };

    const inhibitShortcuts = (): void => {
        suspendAppQuitAccels();
        if (inhibited)
            return;
        const surface = getToplevelSurface();
        if (surface && typeof surface.inhibit_system_shortcuts === 'function') {
            try {
                inhibitSignalId = surface.connect('notify::shortcuts-inhibited', () => {
                    if (dialogClosed)
                        return;
                    if (surface.shortcuts_inhibited) {
                        inhibitHintLabel.set_visible(false);
                        if (inhibitHintTimerId !== null) {
                            GLib.Source.remove(inhibitHintTimerId);
                            inhibitHintTimerId = null;
                        }
                    }
                });
                surface.inhibit_system_shortcuts(null);
                inhibited = true;
                inhibitedSurface = surface;

                if (!surface.shortcuts_inhibited) {
                    inhibitHintTimerId = GLib.timeout_add(
                        GLib.PRIORITY_DEFAULT,
                        400,
                        () => {
                            inhibitHintTimerId = null;
                            if (!dialogClosed && !surface.shortcuts_inhibited)
                                inhibitHintLabel.set_visible(true);
                            return GLib.SOURCE_REMOVE;
                        }
                    );
                }
            } catch {
                clearInhibitMonitors();
                inhibited = false;
                inhibitedSurface = null;
            }
        }
    };

    const restoreShortcuts = (): void => {
        restoreAppQuitAccels();
        clearInhibitMonitors();
        if (!inhibited)
            return;
        inhibited = false;
        const surface = inhibitedSurface ?? getToplevelSurface();
        inhibitedSurface = null;
        if (
            surface &&
            !(typeof surface.is_destroyed === 'function' && surface.is_destroyed()) &&
            typeof surface.restore_system_shortcuts === 'function'
        ) {
            try {
                surface.restore_system_shortcuts();
            } catch {
                // Ignore teardown errors when surface is already gone
            }
        }
    };

    const showStatus = (message: string): void => {
        statusLabel.set_label(message);
        statusLabel.set_visible(true);
    };

    const existingNormalized = new Set(
        resolvedBindings.map(b => normalizeAccelerator(b)).filter(Boolean)
    );

    const keyController = new Gtk.EventControllerKey({
        propagation_phase: Gtk.PropagationPhase.CAPTURE,
    });

    keyController.connect(
        'key-pressed',
        (_controller: any, keyval: number, _keycode: number, state: number): boolean => {
            const event = keyController.get_current_event();
            if (event && typeof event.is_modifier === 'function' && event.is_modifier())
                return false;

            const mask = state & Gtk.accelerator_get_default_mod_mask();
            const effectiveKeyval =
                keyval === Gdk.KEY_ISO_Left_Tab ? Gdk.KEY_Tab : keyval;

            if (effectiveKeyval === Gdk.KEY_Escape && mask === 0) {
                dialog.close();
                return true;
            }

            if (!Gtk.accelerator_valid(effectiveKeyval, mask)) {
                showStatus(_('That key combination cannot be used as a GNOME shortcut.'));
                return true;
            }

            const accel: string = Gtk.accelerator_name(effectiveKeyval, mask);
            if (!accel) {
                showStatus(_('Unable to recognize that key combination.'));
                return true;
            }

            if (mask === 0 && !isAllowedUnmodifiedKey(effectiveKeyval, accel)) {
                showStatus(_('Include a modifier key (Ctrl, Alt, Super, or Shift).'));
                return true;
            }

            const normalized = normalizeAccelerator(accel);
            if (!normalized) {
                showStatus(_('That key combination cannot be used as a GNOME shortcut.'));
                return true;
            }

            if (existingNormalized.has(normalized)) {
                showStatus(_('This shortcut is already assigned to this action.'));
                return true;
            }

            restoreShortcuts();
            dialog.close();
            onCapture(accel);
            return true;
        }
    );

    dialog.add_controller(keyController);
    dialog.connect('map', () => {
        inhibitShortcuts();
        contentBox.grab_focus();
    });
    dialog.connect('closed', () => {
        dialogClosed = true;
        restoreShortcuts();
        captureDialogOpen = false;
    });

    dialog.present(window);
}
