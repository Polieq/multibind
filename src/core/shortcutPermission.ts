import Gio from 'gi://Gio?version=2.0';
import GLib from 'gi://GLib?version=2.0';

export const PERMISSION_STORE_BUS = 'org.freedesktop.impl.portal.PermissionStore';
export const PERMISSION_STORE_PATH = '/org/freedesktop/impl/portal/PermissionStore';
export const PERMISSION_STORE_INTERFACE = 'org.freedesktop.impl.portal.PermissionStore';
export const SHORTCUT_INHIBIT_TABLE = 'gnome';
export const SHORTCUT_INHIBIT_ID = 'shortcuts-inhibitor';

export type ShortcutInhibitStatus = 'granted' | 'denied' | 'not-set' | 'unavailable';

export interface ShortcutPermissionState {
    readonly status: ShortcutInhibitStatus;
    readonly matchedKey: string | null;
}

export interface ShortcutPermissionClient {
    lookupAsync(cancellable?: any): Promise<ShortcutPermissionState>;
    resetPermissionAsync(matchedKey?: string | null, cancellable?: any): Promise<void>;
    watch(onChange: (state: ShortcutPermissionState) => void): () => void;
}

/**
 * Resolve a GNOME shortcuts-inhibitor PermissionStore map into a normalized
 * status for the given reverse-DNS application ID.
 */
export function resolvePermissionStatus(
    permissionsMap: Readonly<Record<string, readonly string[]>> | null | undefined,
    appId: string
): ShortcutPermissionState {
    if (!permissionsMap || typeof permissionsMap !== 'object')
        return {status: 'not-set', matchedKey: null};

    const candidateKeys = [`${appId}.desktop`, appId];
    for (const key of candidateKeys) {
        const rawEntries = permissionsMap[key];
        if (!Array.isArray(rawEntries) || rawEntries.length === 0)
            continue;

        const normalized = rawEntries
            .filter((entry): entry is string => typeof entry === 'string')
            .map(entry => entry.trim().toUpperCase());

        if (normalized.includes('GRANTED'))
            return {status: 'granted', matchedKey: key};
        if (normalized.includes('DENIED'))
            return {status: 'denied', matchedKey: key};
    }

    return {status: 'not-set', matchedKey: null};
}

/**
 * Determine whether a D-Bus error represents a missing PermissionStore entry
 * (which is normal when shortcuts inhibition has never been requested).
 */
export function isNotFoundDBusError(err: unknown): boolean {
    if (!err)
        return false;

    const anyErr = err as any;
    try {
        if (typeof Gio.DBusError?.get_remote_error === 'function') {
            const remote = Gio.DBusError.get_remote_error(anyErr);
            if (remote === 'org.freedesktop.portal.Error.NotFound')
                return true;
        }
    } catch {
        // Ignore non-GLib error instances
    }

    const message =
        anyErr instanceof Error
            ? anyErr.message
            : typeof anyErr?.message === 'string'
              ? anyErr.message
              : String(anyErr);
    return message.includes('org.freedesktop.portal.Error.NotFound');
}

/**
 * Create a GIO D-Bus client for inspecting, resetting, and watching GNOME's
 * `shortcuts-inhibitor` permission in `xdg-desktop-portal`'s PermissionStore.
 *
 * Note: This client only reads or clears a stored decision via
 * `DeletePermission` so GNOME Shell itself can present its official consent
 * dialog again; it never grants permissions directly.
 */
export function createShortcutPermissionClient(
    appId: string,
    bus: any = null
): ShortcutPermissionClient {
    const getBus = (): any => bus ?? Gio.DBus.session;

    return {
        lookupAsync(cancellable: any = null): Promise<ShortcutPermissionState> {
            return new Promise(resolve => {
                let sessionBus: any;
                try {
                    sessionBus = getBus();
                } catch {
                    resolve({status: 'unavailable', matchedKey: null});
                    return;
                }

                if (!sessionBus || typeof sessionBus.call !== 'function') {
                    resolve({status: 'unavailable', matchedKey: null});
                    return;
                }

                try {
                    sessionBus.call(
                        PERMISSION_STORE_BUS,
                        PERMISSION_STORE_PATH,
                        PERMISSION_STORE_INTERFACE,
                        'Lookup',
                        new GLib.Variant('(ss)', [
                            SHORTCUT_INHIBIT_TABLE,
                            SHORTCUT_INHIBIT_ID,
                        ]),
                        new GLib.VariantType('(a{sas}v)'),
                        Gio.DBusCallFlags.NONE,
                        -1,
                        cancellable,
                        (_conn: any, res: any) => {
                            try {
                                const reply = sessionBus.call_finish(res);
                                const unpacked = reply.recursiveUnpack();
                                const permissionsMap =
                                    Array.isArray(unpacked) && unpacked[0]
                                        ? unpacked[0]
                                        : {};
                                resolve(resolvePermissionStatus(permissionsMap, appId));
                            } catch (err) {
                                if (isNotFoundDBusError(err)) {
                                    resolve({status: 'not-set', matchedKey: null});
                                    return;
                                }
                                resolve({status: 'unavailable', matchedKey: null});
                            }
                        }
                    );
                } catch {
                    resolve({status: 'unavailable', matchedKey: null});
                }
            });
        },

        resetPermissionAsync(
            matchedKey: string | null = null,
            cancellable: any = null
        ): Promise<void> {
            return new Promise((resolve, reject) => {
                let sessionBus: any;
                try {
                    sessionBus = getBus();
                } catch (err) {
                    reject(err);
                    return;
                }

                if (!sessionBus || typeof sessionBus.call !== 'function') {
                    reject(new Error('Session D-Bus is unavailable.'));
                    return;
                }

                const targetKey = matchedKey || `${appId}.desktop`;

                try {
                    sessionBus.call(
                        PERMISSION_STORE_BUS,
                        PERMISSION_STORE_PATH,
                        PERMISSION_STORE_INTERFACE,
                        'DeletePermission',
                        new GLib.Variant('(sss)', [
                            SHORTCUT_INHIBIT_TABLE,
                            SHORTCUT_INHIBIT_ID,
                            targetKey,
                        ]),
                        null,
                        Gio.DBusCallFlags.NONE,
                        -1,
                        cancellable,
                        (_conn: any, res: any) => {
                            try {
                                sessionBus.call_finish(res);
                                resolve();
                            } catch (err) {
                                if (isNotFoundDBusError(err)) {
                                    resolve();
                                    return;
                                }
                                reject(err);
                            }
                        }
                    );
                } catch (err) {
                    reject(err);
                }
            });
        },

        watch(onChange: (state: ShortcutPermissionState) => void): () => void {
            let sessionBus: any;
            try {
                sessionBus = getBus();
            } catch {
                return () => {};
            }

            if (
                !sessionBus ||
                typeof sessionBus.signal_subscribe !== 'function' ||
                typeof sessionBus.signal_unsubscribe !== 'function'
            ) {
                return () => {};
            }

            let subscriptionId: number | null = null;
            try {
                subscriptionId = sessionBus.signal_subscribe(
                    PERMISSION_STORE_BUS,
                    PERMISSION_STORE_INTERFACE,
                    'Changed',
                    PERMISSION_STORE_PATH,
                    SHORTCUT_INHIBIT_TABLE,
                    Gio.DBusSignalFlags.NONE,
                    (
                        _conn: any,
                        _sender: string,
                        _objectPath: string,
                        _iface: string,
                        _signalName: string,
                        parameters: any
                    ) => {
                        try {
                            const [table, id, deleted, _data, permissions] =
                                parameters.recursiveUnpack();
                            if (
                                table !== SHORTCUT_INHIBIT_TABLE ||
                                id !== SHORTCUT_INHIBIT_ID
                            ) {
                                return;
                            }
                            if (deleted) {
                                onChange({status: 'not-set', matchedKey: null});
                                return;
                            }
                            onChange(resolvePermissionStatus(permissions, appId));
                        } catch {
                            // Ignore malformed signal payloads
                        }
                    }
                );
            } catch {
                return () => {};
            }

            let disposed = false;
            return () => {
                if (disposed || subscriptionId === null)
                    return;
                disposed = true;
                try {
                    sessionBus.signal_unsubscribe(subscriptionId);
                } catch {
                    // Ignore teardown errors
                }
                subscriptionId = null;
            };
        },
    };
}
