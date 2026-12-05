import {
    CAPABILITIES,
    normalizeAccelerator,
    sanitizeBindings,
} from './keybindingModel.js';
import type {KeybindingSnapshot} from './keybindingService.js';

export const BACKUP_FORMAT = 'multibind-keybindings-backup';
export const BACKUP_VERSION = 2;

export const MAX_BACKUP_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_BACKUP_ENTRIES = 2000;
export const MAX_BACKUP_CUSTOM_COMMANDS = 200;
export const MAX_BINDINGS_PER_ENTRY = 32;
export const MAX_CUSTOM_FIELD_LENGTH = 4096;
export const MAX_ACCELERATOR_LENGTH = 256;

// C0/C1 control characters and Unicode BiDi formatting/override characters
// (prevents NUL truncation, newline injection, and Trojan Source spoofing).
const UNSAFE_CONTROL_OR_BIDI_RE =
    /[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;

export function hasUnsafeControlOrBidiChars(value: string): boolean {
    return UNSAFE_CONTROL_OR_BIDI_RE.test(value);
}

export interface KeybindingBackupEntry {
    readonly schemaId: string;
    readonly key: string;
    readonly bindings: readonly string[];
}

export interface CustomCommandBackupEntry {
    readonly name: string;
    readonly command: string;
    readonly bindings: readonly string[];
}

export interface KeybindingBackup {
    readonly format: typeof BACKUP_FORMAT;
    readonly version: 1 | 2;
    readonly exportedAt: string;
    readonly entries: readonly KeybindingBackupEntry[];
    readonly customCommands: readonly CustomCommandBackupEntry[];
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

function failParse(error: string): ParseBackupResult {
    return {ok: false, backup: null, error};
}

function validateBindingList(
    rawBindings: unknown,
    entryLabel: string
): {ok: true; bindings: string[]} | {ok: false; error: string} {
    if (!Array.isArray(rawBindings))
        return {ok: false, error: `${entryLabel} must have a bindings array.`};

    if (rawBindings.length > MAX_BINDINGS_PER_ENTRY) {
        return {
            ok: false,
            error: `${entryLabel} exceeds maximum of ${MAX_BINDINGS_PER_ENTRY} bindings.`,
        };
    }

    for (const item of rawBindings) {
        if (typeof item !== 'string')
            return {ok: false, error: `${entryLabel} contains a non-string binding.`};
        if (item.length > MAX_ACCELERATOR_LENGTH) {
            return {
                ok: false,
                error: `${entryLabel} contains a shortcut exceeding ${MAX_ACCELERATOR_LENGTH} characters.`,
            };
        }
        if (hasUnsafeControlOrBidiChars(item)) {
            return {
                ok: false,
                error: `${entryLabel} contains unsafe control or bidirectional characters.`,
            };
        }
    }

    return {ok: true, bindings: deduplicateBindings(rawBindings as string[])};
}

function parseBackupEntries(
    rawEntries: unknown
): {ok: true; entries: KeybindingBackupEntry[]} | {ok: false; error: string} {
    if (!Array.isArray(rawEntries))
        return {ok: false, error: 'Backup "entries" must be an array.'};

    if (rawEntries.length > MAX_BACKUP_ENTRIES) {
        return {
            ok: false,
            error: `Backup contains too many entries (maximum ${MAX_BACKUP_ENTRIES}).`,
        };
    }

    const seenKeys = new Set<string>();
    const entries: KeybindingBackupEntry[] = [];

    for (let i = 0; i < rawEntries.length; i++) {
        const rawEntry = rawEntries[i];
        if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry))
            return {ok: false, error: `Backup entry #${i + 1} must be an object.`};

        const entry = rawEntry as Record<string, unknown>;
        const rawSchemaId = typeof entry.schemaId === 'string' ? entry.schemaId : '';
        const rawKey = typeof entry.key === 'string' ? entry.key : '';
        if (hasUnsafeControlOrBidiChars(rawSchemaId) || hasUnsafeControlOrBidiChars(rawKey)) {
            return {
                ok: false,
                error: `Backup entry #${i + 1} contains unsafe control or bidirectional characters.`,
            };
        }

        const schemaId = rawSchemaId.trim();
        const key = rawKey.trim();

        if (!schemaId || !key) {
            return {
                ok: false,
                error: `Backup entry #${i + 1} is missing a valid schemaId or key.`,
            };
        }

        if (schemaId.length > MAX_ACCELERATOR_LENGTH || key.length > MAX_ACCELERATOR_LENGTH) {
            return {
                ok: false,
                error: `Backup entry #${i + 1} schemaId or key exceeds maximum length.`,
            };
        }

        const entryId = `${schemaId}:${key}`;
        if (seenKeys.has(entryId))
            return {ok: false, error: `Duplicate backup entry for "${entryId}".`};
        seenKeys.add(entryId);

        const validatedBindings = validateBindingList(entry.bindings, `Backup entry "${entryId}"`);
        if (!validatedBindings.ok)
            return validatedBindings;

        entries.push({
            schemaId,
            key,
            bindings: validatedBindings.bindings,
        });
    }

    return {ok: true, entries};
}

function parseBackupCustomCommands(
    rawCustomCommands: unknown
): {ok: true; customCommands: CustomCommandBackupEntry[]} | {ok: false; error: string} {
    if (!Array.isArray(rawCustomCommands))
        return {ok: false, error: 'Backup "customCommands" must be an array.'};

    if (rawCustomCommands.length > MAX_BACKUP_CUSTOM_COMMANDS) {
        return {
            ok: false,
            error: `Backup contains too many custom commands (maximum ${MAX_BACKUP_CUSTOM_COMMANDS}).`,
        };
    }

    const seenIdentities = new Set<string>();
    const customCommands: CustomCommandBackupEntry[] = [];

    for (let i = 0; i < rawCustomCommands.length; i++) {
        const rawCustom = rawCustomCommands[i];
        if (!rawCustom || typeof rawCustom !== 'object' || Array.isArray(rawCustom))
            return {ok: false, error: `Backup custom command #${i + 1} must be an object.`};

        const custom = rawCustom as Record<string, unknown>;
        const rawName = typeof custom.name === 'string' ? custom.name : '';
        const rawCommand = typeof custom.command === 'string' ? custom.command : '';
        if (hasUnsafeControlOrBidiChars(rawName) || hasUnsafeControlOrBidiChars(rawCommand)) {
            return {
                ok: false,
                error: `Backup custom command #${i + 1} contains unsafe control or bidirectional characters.`,
            };
        }

        const name = rawName.trim();
        const command = rawCommand.trim();

        if (!name || !command) {
            return {
                ok: false,
                error: `Backup custom command #${i + 1} is missing a valid name or command.`,
            };
        }

        if (name.length > MAX_CUSTOM_FIELD_LENGTH || command.length > MAX_CUSTOM_FIELD_LENGTH) {
            return {
                ok: false,
                error: `Backup custom command #${i + 1} exceeds maximum field length (${MAX_CUSTOM_FIELD_LENGTH}).`,
            };
        }

        const identity = `${name}\0${command}`;
        if (seenIdentities.has(identity)) {
            return {
                ok: false,
                error: `Duplicate backup custom command for "${name}" (${command}).`,
            };
        }
        seenIdentities.add(identity);

        const validatedBindings = validateBindingList(
            custom.bindings,
            `Backup custom command "${name}"`
        );
        if (!validatedBindings.ok)
            return validatedBindings;

        customCommands.push({
            name,
            command,
            bindings: validatedBindings.bindings,
        });
    }

    return {ok: true, customCommands};
}

/**
 * Create a versioned v2 backup object containing all multi-binding (`as`)
 * GNOME keybinding actions and complete custom commands sorted deterministically.
 */
export function createBackup(
    snapshot: KeybindingSnapshot,
    exportedAt: string = new Date().toISOString()
): KeybindingBackup {
    const entries: KeybindingBackupEntry[] = snapshot.actions
        .filter(
            action =>
                action.capability === CAPABILITIES.MULTI &&
                action.valueType === 'as' &&
                action.path === null
        )
        .sort((a, b) => {
            const schemaCmp = a.schemaId.localeCompare(b.schemaId);
            return schemaCmp !== 0 ? schemaCmp : a.key.localeCompare(b.key);
        })
        .map(action => ({
            schemaId: action.schemaId,
            key: action.key,
            bindings: deduplicateBindings(action.bindings),
        }));

    const customCommands: CustomCommandBackupEntry[] = snapshot.actions
        .filter(
            action =>
                action.capability === CAPABILITIES.CUSTOM_MULTI &&
                Boolean(action.customName?.trim() && action.command?.trim())
        )
        .map(action => ({
            name: action.customName!.trim(),
            command: action.command!.trim(),
            bindings: deduplicateBindings(action.bindings),
        }))
        .sort((a, b) => {
            const nameCmp = a.name.localeCompare(b.name);
            return nameCmp !== 0 ? nameCmp : a.command.localeCompare(b.command);
        });

    return {
        format: BACKUP_FORMAT,
        version: BACKUP_VERSION,
        exportedAt,
        entries,
        customCommands,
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
 * Parse and strictly validate a v1 or v2 JSON backup string.
 */
export function parseBackup(rawJson: string): ParseBackupResult {
    if (typeof rawJson !== 'string' || rawJson.trim() === '')
        return failParse('Backup file is empty.');

    if (rawJson.length > MAX_BACKUP_FILE_BYTES) {
        return failParse(
            `Backup file exceeds maximum allowed size (${MAX_BACKUP_FILE_BYTES} bytes).`
        );
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(rawJson);
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return failParse(`Invalid JSON: ${message}`);
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        return failParse('Backup root must be a JSON object.');

    const obj = parsed as Record<string, unknown>;
    if (obj.format !== BACKUP_FORMAT)
        return failParse(`Unrecognized backup format (expected "${BACKUP_FORMAT}").`);

    if (obj.version !== 1 && obj.version !== 2)
        return failParse(`Unsupported backup version: ${String(obj.version)}.`);

    const version: 1 | 2 = obj.version;
    const exportedAt =
        typeof obj.exportedAt === 'string' && obj.exportedAt.trim() !== ''
            ? obj.exportedAt.trim()
            : '';

    const parsedEntries = parseBackupEntries(obj.entries);
    if (!parsedEntries.ok)
        return failParse(parsedEntries.error);

    let customCommands: CustomCommandBackupEntry[] = [];
    if (version === 2) {
        const parsedCustom = parseBackupCustomCommands(obj.customCommands);
        if (!parsedCustom.ok)
            return failParse(parsedCustom.error);
        customCommands = parsedCustom.customCommands;
    }

    return {
        ok: true,
        backup: {
            format: BACKUP_FORMAT,
            version,
            exportedAt,
            entries: parsedEntries.entries,
            customCommands,
        },
        error: null,
    };
}
