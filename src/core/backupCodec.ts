import {
    CAPABILITIES,
    normalizeAccelerator,
    sanitizeBindings,
} from './keybindingModel.js';
import type {KeybindingSnapshot} from './keybindingService.js';

export const BACKUP_FORMAT = 'multibind-keybindings-backup';
export const BACKUP_VERSION = 1;

export interface KeybindingBackupEntry {
    readonly schemaId: string;
    readonly key: string;
    readonly bindings: readonly string[];
}

export interface KeybindingBackup {
    readonly format: typeof BACKUP_FORMAT;
    readonly version: typeof BACKUP_VERSION;
    readonly exportedAt: string;
    readonly entries: readonly KeybindingBackupEntry[];
}

export type ParseBackupResult =
    | {readonly ok: true; readonly backup: KeybindingBackup; readonly error: null}
    | {readonly ok: false; readonly backup: null; readonly error: string};

function deduplicateBindings(rawBindings: readonly string[]): string[] {
    const clean = sanitizeBindings(rawBindings);
    const seen = new Set<string>();
    const result: string[] = [];

    for (const binding of clean) {
        const normalized = normalizeAccelerator(binding);
        if (!normalized || seen.has(normalized))
            continue;
        seen.add(normalized);
        result.push(binding);
    }

    return result;
}

/**
 * Create a versioned backup object containing all multi-binding (`as`)
 * GNOME keybinding actions sorted deterministically by schemaId and key.
 */
export function createBackup(
    snapshot: KeybindingSnapshot,
    exportedAt: string = new Date().toISOString()
): KeybindingBackup {
    const multiActions = snapshot.actions
        .filter(
            action =>
                action.capability === CAPABILITIES.MULTI &&
                action.valueType === 'as' &&
                action.path === null
        )
        .sort((a, b) => {
            const schemaCmp = a.schemaId.localeCompare(b.schemaId);
            return schemaCmp !== 0 ? schemaCmp : a.key.localeCompare(b.key);
        });

    const entries: KeybindingBackupEntry[] = multiActions.map(action => ({
        schemaId: action.schemaId,
        key: action.key,
        bindings: deduplicateBindings(action.bindings),
    }));

    return {
        format: BACKUP_FORMAT,
        version: BACKUP_VERSION,
        exportedAt,
        entries,
    };
}

/**
 * Serialize a KeybindingSnapshot into formatted JSON text suitable for saving
 * to disk.
 */
export function serializeBackup(
    snapshot: KeybindingSnapshot,
    exportedAt?: string
): string {
    return `${JSON.stringify(createBackup(snapshot, exportedAt), null, 2)}\n`;
}

/**
 * Parse and strictly validate a JSON backup string.
 */
export function parseBackup(rawJson: string): ParseBackupResult {
    if (typeof rawJson !== 'string' || rawJson.trim() === '')
        return {ok: false, backup: null, error: 'Backup file is empty.'};

    let parsed: unknown;
    try {
        parsed = JSON.parse(rawJson);
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {ok: false, backup: null, error: `Invalid JSON: ${message}`};
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        return {ok: false, backup: null, error: 'Backup root must be a JSON object.'};

    const obj = parsed as Record<string, unknown>;
    if (obj.format !== BACKUP_FORMAT) {
        return {
            ok: false,
            backup: null,
            error: `Unrecognized backup format (expected "${BACKUP_FORMAT}").`,
        };
    }

    if (obj.version !== BACKUP_VERSION) {
        return {
            ok: false,
            backup: null,
            error: `Unsupported backup version: ${String(obj.version)}.`,
        };
    }

    if (!Array.isArray(obj.entries))
        return {ok: false, backup: null, error: 'Backup "entries" must be an array.'};

    const exportedAt =
        typeof obj.exportedAt === 'string' && obj.exportedAt.trim() !== ''
            ? obj.exportedAt.trim()
            : '';

    const seenKeys = new Set<string>();
    const entries: KeybindingBackupEntry[] = [];

    for (let i = 0; i < obj.entries.length; i++) {
        const rawEntry = obj.entries[i];
        if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
            return {
                ok: false,
                backup: null,
                error: `Backup entry #${i + 1} must be an object.`,
            };
        }

        const entry = rawEntry as Record<string, unknown>;
        const schemaId = typeof entry.schemaId === 'string' ? entry.schemaId.trim() : '';
        const key = typeof entry.key === 'string' ? entry.key.trim() : '';

        if (!schemaId || !key) {
            return {
                ok: false,
                backup: null,
                error: `Backup entry #${i + 1} is missing a valid schemaId or key.`,
            };
        }

        const entryId = `${schemaId}:${key}`;
        if (seenKeys.has(entryId)) {
            return {
                ok: false,
                backup: null,
                error: `Duplicate backup entry for "${entryId}".`,
            };
        }
        seenKeys.add(entryId);

        if (!Array.isArray(entry.bindings)) {
            return {
                ok: false,
                backup: null,
                error: `Backup entry "${entryId}" must have a bindings array.`,
            };
        }

        for (const item of entry.bindings) {
            if (typeof item !== 'string') {
                return {
                    ok: false,
                    backup: null,
                    error: `Backup entry "${entryId}" contains a non-string binding.`,
                };
            }
        }

        entries.push({
            schemaId,
            key,
            bindings: deduplicateBindings(entry.bindings as string[]),
        });
    }

    return {
        ok: true,
        backup: {
            format: BACKUP_FORMAT,
            version: BACKUP_VERSION,
            exportedAt,
            entries,
        },
        error: null,
    };
}
