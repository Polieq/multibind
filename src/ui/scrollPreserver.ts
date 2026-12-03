import GLib from 'gi://GLib?version=2.0';
import Gtk from 'gi://Gtk?version=4.0';

export interface ScrollPreserver {
    preserveDuring(fn: () => void, focusContainer?: any): void;
    dispose(): void;
}

/**
 * Walk a widget's descendants breadth-first to locate the first Gtk.ScrolledWindow
 * (for example, the internal scrolled window inside Adw.PreferencesPage).
 */
export function findScrolledWindow(root: any): any | null {
    if (!root)
        return null;

    const queue: any[] = [root];
    while (queue.length > 0) {
        const current = queue.shift();
        if (current instanceof Gtk.ScrolledWindow)
            return current;

        let child = typeof current.get_first_child === 'function'
            ? current.get_first_child()
            : null;
        while (child) {
            queue.push(child);
            child = typeof child.get_next_sibling === 'function'
                ? child.get_next_sibling()
                : null;
        }
    }

    return null;
}

function applyClampedScroll(vadj: any, targetValue: number): void {
    const upper = vadj.get_upper();
    const pageSize = vadj.get_page_size();
    const maxScroll = Math.max(vadj.get_lower(), upper - pageSize);
    const clamped = Math.min(Math.max(vadj.get_lower(), targetValue), maxScroll);
    vadj.set_value(clamped);
}

/**
 * Keep an Adw.PreferencesPage's scroll position stable across in-place list
 * updates or rebuilds, preventing GTK4 focus fallback from jumping to the top.
 */
export function createScrollPreserver(page: any, window: any): ScrollPreserver {
    let restoreIdleId: number | null = null;
    let disposed = false;

    const cancelPendingRestore = (): void => {
        if (restoreIdleId !== null) {
            GLib.Source.remove(restoreIdleId);
            restoreIdleId = null;
        }
    };

    return {
        preserveDuring(fn: () => void, focusContainer?: any): void {
            if (disposed) {
                fn();
                return;
            }

            const scrolledWindow = findScrolledWindow(page);
            const vadj = scrolledWindow?.get_vadjustment?.() ?? null;
            const savedScroll: number = vadj ? vadj.get_value() : 0;

            // Clear focus if it lives inside the container being mutated so GTK4
            // does not auto-focus the top filter row and scroll the viewport up.
            if (focusContainer && window && typeof window.get_focus === 'function') {
                const focused = window.get_focus();
                if (
                    focused &&
                    typeof focused.is_ancestor === 'function' &&
                    (focused === focusContainer || focused.is_ancestor(focusContainer))
                ) {
                    window.set_focus(null);
                }
            }

            fn();

            if (!vadj || savedScroll <= 0)
                return;

            applyClampedScroll(vadj, savedScroll);
            cancelPendingRestore();

            // Re-apply after GTK4's high-priority layout/resize pass finishes.
            restoreIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                restoreIdleId = null;
                if (!disposed)
                    applyClampedScroll(vadj, savedScroll);
                return GLib.SOURCE_REMOVE;
            });
        },

        dispose(): void {
            disposed = true;
            cancelPendingRestore();
        },
    };
}
