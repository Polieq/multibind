import Gio from 'gi://Gio?version=2.0';

import {
    CAPABILITIES,
    createActionRecord,
    normalizeAccelerator,
    sanitizeBindings,
    type ActionRecord,
} from './keybindingModel.js';
import type {SchemaCatalogEntry} from './schemaCatalog.js';

const MEDIA_KEYS_SCHEMA_ID = 'org.gnome.settings-daemon.plugins.media-keys';
const CUSTOM_KEYBINDING_SCHEMA_ID = 'org.gnome.settings-daemon.plugins.media-keys.custom-keybinding';
const CUSTOM_KEYBINDINGS_LIST_KEY = 'custom-keybindings';
const CUSTOM_KEYBINDING_PATH_PREFIX =
    '/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/';

export type SettingsFactory = (schema: any, path?: string) => any;

export interface CatalogReadResult {
    readonly available: boolean;
    readonly actions: ActionRecord[];
    readonly error: string | null;
}

export interface KeybindingBackend {
    readCatalogEntry(entry: SchemaCatalogEntry): CatalogReadResult;
    writeBindings(action: ActionRecord, bindings: readonly string[]): void;
    resetKey(action: ActionRecord): void;
    watchCatalog(catalog: readonly SchemaCatalogEntry[], onChange: () => void): () => void;
    createCustomCommand(name: string, command: string, bindings: readonly string[]): string;
    updateCustomCommand(action: ActionRecord, name: string, command: string): void;
    deleteCustomCommand(action: ActionRecord): void;
}

interface PendingCustomGroup {
    customPaths: string[];
    customName: string;
    command: string;
    bindings: string[];
    seenBindings: Set<string>;
}

interface SignalSubscription {
    settings: any;
    signalId: number;
}

const DEFAULT_SETTINGS_FACTORY: SettingsFactory = (schema: any, path?: string) =>
    path
        ? new Gio.Settings({settings_schema: schema, path})
        : new Gio.Settings({settings_schema: schema});

function isValidCustomPath(rawPath: unknown): rawPath is string {
    return typeof rawPath === 'string' && rawPath.startsWith('/') && rawPath.endsWith('/');
}

function formatCustomPathFallbackTitle(path: string): string {
    const segments = path.split('/').filter(Boolean);
    return segments[segments.length - 1] ?? path;
}

function appendDeduplicatedBindings(
    targetBindings: string[],
    seenNormalized: Set<string>,
    rawBindings: readonly string[] | string
): void {
    for (const binding of sanitizeBindings(rawBindings)) {
        const normalized = normalizeAccelerator(binding);
        if (!normalized || seenNormalized.has(normalized))
            continue;
        seenNormalized.add(normalized);
        targetBindings.push(binding);
    }
}

function dedupeNormalizedBindings(bindings: readonly string[]): string[] {
    const result: string[] = [];
    appendDeduplicatedBindings(result, new Set<string>(), bindings);
    return result;
}

function parseNonEmptyCustomFields(
    name: string,
    command: string
): {name: string; command: string} {
    const trimmedName = name.trim();
    const trimmedCommand = command.trim();
    if (trimmedName === '' || trimmedCommand === '')
        throw new Error('Custom command name and command must be non-empty');
    return {name: trimmedName, command: trimmedCommand};
}

function allocateCustomPath(usedPaths: Set<string>): string {
    let index = 0;
    while (true) {
        const candidate = `${CUSTOM_KEYBINDING_PATH_PREFIX}custom${index}/`;
        if (!usedPaths.has(candidate)) {
            usedPaths.add(candidate);
            return candidate;
        }
        index++;
    }
}

function areStringArraysEqual(a: readonly string[], b: readonly string[]): boolean {
    if (a.length !== b.length)
        return false;
    return a.every((val, idx) => val === b[idx]);
}

function resolveActionCustomPaths(action: ActionRecord): string[] {
    if (action.customPaths.length > 0)
        return [...action.customPaths];
    if (action.path)
        return [action.path];
    return [];
}

/**
 * GSettings adapter for discovering, safely editing, and watching GNOME
 * keyboard shortcuts, including grouped multi-binding custom commands.
 */
export class GSettingsBackend implements KeybindingBackend {
    private readonly _schemaSource: any;
    private readonly _settingsFactory: SettingsFactory;

    constructor(schemaSource: any = null, settingsFactory?: SettingsFactory) {
        this._schemaSource = schemaSource ?? Gio.SettingsSchemaSource.get_default();
        this._settingsFactory = settingsFactory ?? DEFAULT_SETTINGS_FACTORY;
    }

    private _lookupSchema(schemaId: string): any {
        if (!this._schemaSource)
            return null;
        return this._schemaSource.lookup(schemaId, true);
    }

    readCatalogEntry(entry: SchemaCatalogEntry): CatalogReadResult {
        if (entry.kind === 'fixed')
            return this._readFixedSchema(entry);
        if (entry.kind === 'relocatable-custom')
            return this._readCustomKeybindings(entry);

        return {
            available: false,
            actions: [],
            error: `Unsupported catalog entry kind: ${String(entry.kind)}`,
        };
    }

    private _readFixedSchema(entry: SchemaCatalogEntry): CatalogReadResult {
        const schema = this._lookupSchema(entry.schemaId);
        if (!schema) {
            return {
                available: false,
                actions: [],
                error: `Schema not installed: ${entry.schemaId}`,
            };
        }

        let settings: any;
        try {
            settings = this._settingsFactory(schema);
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            return {
                available: false,
                actions: [],
                error: `Failed to open schema ${entry.schemaId}: ${message}`,
            };
        }

        const excluded = new Set(entry.excludeKeys ?? []);
        const included = entry.includeKeys ? new Set(entry.includeKeys) : null;
        const expectedTypes = new Set(entry.expectedTypes ?? ['as']);
        const keys: string[] = schema.list_keys().sort();
        const actions: ActionRecord[] = [];

        for (const keyName of keys) {
            if (excluded.has(keyName))
                continue;
            if (included && !included.has(keyName))
                continue;

            const schemaKey = schema.get_key(keyName);
            const valueType: string = schemaKey.get_value_type().dup_string();
            if (!expectedTypes.has(valueType))
                continue;

            let bindings: string[] = [];
            let defaultBindings: string[] = [];

            try {
                if (valueType === 'as') {
                    bindings = settings.get_strv(keyName);
                    defaultBindings = schemaKey.get_default_value().deepUnpack();
                } else if (valueType === 's') {
                    bindings = [settings.get_string(keyName)];
                    defaultBindings = [schemaKey.get_default_value().deepUnpack()];
                }
            } catch {
                continue;
            }

            const isStatic = Boolean(
                entry.staticKeySuffix && keyName.endsWith(entry.staticKeySuffix)
            );
            const capability = isStatic
                ? CAPABILITIES.STATIC_READONLY
                : entry.defaultCapability;

            actions.push(createActionRecord({
                schemaId: entry.schemaId,
                groupId: entry.groupId,
                groupTitle: entry.title,
                key: keyName,
                title: schemaKey.get_summary() ?? '',
                description: schemaKey.get_description() ?? '',
                bindings,
                defaultBindings,
                capability,
                valueType,
            }));
        }

        return {
            available: true,
            actions,
            error: null,
        };
    }

    private _readCustomKeybindings(entry: SchemaCatalogEntry): CatalogReadResult {
        if (!entry.parentSchemaId || !entry.parentListKey) {
            return {
                available: false,
                actions: [],
                error: `Invalid relocatable schema config: ${entry.schemaId}`,
            };
        }

        const parentSchema = this._lookupSchema(entry.parentSchemaId);
        const childSchema = this._lookupSchema(entry.schemaId);

        if (!parentSchema || !childSchema) {
            return {
                available: false,
                actions: [],
                error: `Custom keybinding schema not installed: ${entry.schemaId}`,
            };
        }

        let parentSettings: any;
        try {
            parentSettings = this._settingsFactory(parentSchema);
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            return {
                available: false,
                actions: [],
                error: `Failed to open ${entry.parentSchemaId}: ${message}`,
            };
        }

        let paths: string[];
        try {
            paths = parentSettings.get_strv(entry.parentListKey);
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            return {
                available: false,
                actions: [],
                error: `Failed to read ${entry.parentSchemaId}.${entry.parentListKey}: ${message}`,
            };
        }
        const seenPaths = new Set<string>();
        const orderedGroups: PendingCustomGroup[] = [];
        const groupedByIdentity = new Map<string, PendingCustomGroup>();

        for (const rawPath of paths) {
            if (!isValidCustomPath(rawPath) || seenPaths.has(rawPath))
                continue;
            seenPaths.add(rawPath);

            try {
                const customSettings = this._settingsFactory(childSchema, rawPath);
                const rawName: string = customSettings.get_string('name') ?? '';
                const rawCommand: string = customSettings.get_string('command') ?? '';
                const rawBinding: string = customSettings.get_string('binding') ?? '';
                const trimmedName = rawName.trim();
                const trimmedCommand = rawCommand.trim();

                if (trimmedName !== '' && trimmedCommand !== '') {
                    const identityKey = `${trimmedName}\0${trimmedCommand}`;
                    let group = groupedByIdentity.get(identityKey);
                    if (!group) {
                        group = {
                            customPaths: [],
                            customName: trimmedName,
                            command: trimmedCommand,
                            bindings: [],
                            seenBindings: new Set<string>(),
                        };
                        groupedByIdentity.set(identityKey, group);
                        orderedGroups.push(group);
                    }
                    group.customPaths.push(rawPath);
                    appendDeduplicatedBindings(group.bindings, group.seenBindings, rawBinding);
                } else {
                    const seenBindings = new Set<string>();
                    const bindings: string[] = [];
                    appendDeduplicatedBindings(bindings, seenBindings, rawBinding);
                    orderedGroups.push({
                        customPaths: [rawPath],
                        customName: trimmedName,
                        command: trimmedCommand,
                        bindings,
                        seenBindings,
                    });
                }
            } catch {
                continue;
            }
        }

        const actions = orderedGroups.map(group => {
            const primaryPath = group.customPaths[0];
            return createActionRecord({
                schemaId: entry.schemaId,
                groupId: entry.groupId,
                groupTitle: entry.title,
                key: 'binding',
                path: primaryPath,
                customPaths: group.customPaths,
                customName: group.customName,
                title: group.customName || formatCustomPathFallbackTitle(primaryPath),
                description: group.command ? `Command: ${group.command}` : '',
                bindings: group.bindings,
                defaultBindings: [],
                capability: entry.defaultCapability ?? CAPABILITIES.CUSTOM_MULTI,
                valueType: 's',
                command: group.command,
            });
        });

        return {
            available: true,
            actions,
            error: null,
        };
    }

    private _assertWritableMultiAction(action: ActionRecord): any {
        if (
            action.capability !== CAPABILITIES.MULTI ||
            action.valueType !== 'as' ||
            action.path !== null
        ) {
            throw new Error(
                `Action "${action.id}" is not a writable multi-binding (as) keybinding`
            );
        }

        const schema = this._lookupSchema(action.schemaId);
        if (!schema)
            throw new Error(`Schema not installed: ${action.schemaId}`);

        if (!schema.has_key(action.key))
            throw new Error(`Key "${action.key}" not found in schema ${action.schemaId}`);

        return this._settingsFactory(schema);
    }

    private _openCustomSchemas(childSchemaId: string = CUSTOM_KEYBINDING_SCHEMA_ID): {
        parentSettings: any;
        childSchema: any;
    } {
        const parentSchema = this._lookupSchema(MEDIA_KEYS_SCHEMA_ID);
        if (!parentSchema)
            throw new Error(`Schema not installed: ${MEDIA_KEYS_SCHEMA_ID}`);

        const childSchema = this._lookupSchema(childSchemaId);
        if (!childSchema)
            throw new Error(`Custom keybinding schema not installed: ${childSchemaId}`);

        return {
            parentSettings: this._settingsFactory(parentSchema),
            childSchema,
        };
    }

    private _writeCustomEntry(
        childSchema: any,
        path: string,
        name: string,
        command: string,
        binding: string
    ): void {
        const childSettings = this._settingsFactory(childSchema, path);
        if (childSettings.set_string('name', name) === false)
            throw new Error(`Failed to write custom command name at ${path}`);
        if (childSettings.set_string('command', command) === false)
            throw new Error(`Failed to write custom command value at ${path}`);
        if (childSettings.set_string('binding', binding) === false)
            throw new Error(`Failed to write custom command binding at ${path}`);
    }

    private _resetCustomEntry(childSchema: any, path: string): void {
        const childSettings = this._settingsFactory(childSchema, path);
        childSettings.reset('name');
        childSettings.reset('command');
        childSettings.reset('binding');
    }

    private _setCustomKeybindingsList(parentSettings: any, nextPaths: readonly string[]): void {
        const ok = parentSettings.set_strv(CUSTOM_KEYBINDINGS_LIST_KEY, [...nextPaths]);
        if (!ok)
            throw new Error('Failed to update custom-keybindings list');
    }

    private _writeCustomBindings(action: ActionRecord, bindings: readonly string[]): void {
        const existingPaths = this._assertCustomActionPaths(action);

        const rawName = action.customName !== null ? action.customName : action.title;
        const nameToWrite = rawName.trim();
        const commandToWrite = (action.command ?? '').trim();
        const cleanBindings = dedupeNormalizedBindings(bindings);
        const desiredBindings = cleanBindings.length > 0 ? cleanBindings : [''];

        if (desiredBindings.length > 1 && (nameToWrite === '' || commandToWrite === '')) {
            throw new Error(
                `Incomplete custom command "${action.id}" cannot have multiple bindings until both name and command are set`
            );
        }

        const {parentSettings, childSchema} = this._openCustomSchemas(
            action.schemaId || CUSTOM_KEYBINDING_SCHEMA_ID
        );

        const parentList: string[] = parentSettings.get_strv(CUSTOM_KEYBINDINGS_LIST_KEY);
        const keptCount = Math.min(existingPaths.length, desiredBindings.length);
        const keptPaths = existingPaths.slice(0, keptCount);
        const excessPaths = existingPaths.slice(keptCount);

        const usedPaths = new Set<string>([...parentList, ...existingPaths]);
        const newPaths: string[] = [];
        for (let i = keptCount; i < desiredBindings.length; i++)
            newPaths.push(allocateCustomPath(usedPaths));

        const targetPaths = [...keptPaths, ...newPaths];

        // Write child keys before adding any newly allocated path to custom-keybindings.
        for (let i = 0; i < targetPaths.length; i++) {
            this._writeCustomEntry(
                childSchema,
                targetPaths[i],
                nameToWrite,
                commandToWrite,
                desiredBindings[i]
            );
        }

        const excessSet = new Set(excessPaths);
        const nextParentList = parentList.filter(p => !excessSet.has(p));
        const nextParentSet = new Set(nextParentList);
        for (const targetPath of targetPaths) {
            if (!nextParentSet.has(targetPath)) {
                nextParentSet.add(targetPath);
                nextParentList.push(targetPath);
            }
        }

        if (!areStringArraysEqual(parentList, nextParentList))
            this._setCustomKeybindingsList(parentSettings, nextParentList);

        // Reset removed paths only after unlinking them from custom-keybindings.
        for (const removedPath of excessPaths)
            this._resetCustomEntry(childSchema, removedPath);
    }

    writeBindings(action: ActionRecord, bindings: readonly string[]): void {
        if (action.capability === CAPABILITIES.CUSTOM_MULTI) {
            this._writeCustomBindings(action, bindings);
            return;
        }

        const settings = this._assertWritableMultiAction(action);
        const ok = settings.set_strv(action.key, [...bindings]);
        if (!ok)
            throw new Error(`Failed to write bindings for ${action.id}`);
    }

    resetKey(action: ActionRecord): void {
        const settings = this._assertWritableMultiAction(action);
        settings.reset(action.key);
    }

    private _assertCustomActionPaths(action: ActionRecord): string[] {
        if (action.capability !== CAPABILITIES.CUSTOM_MULTI)
            throw new Error(`Action "${action.id}" is not a custom command`);

        const paths = resolveActionCustomPaths(action);
        if (paths.length === 0)
            throw new Error(`Action "${action.id}" has no custom keybinding paths`);
        return paths;
    }

    createCustomCommand(
        name: string,
        command: string,
        bindings: readonly string[]
    ): string {
        const {name: trimmedName, command: trimmedCommand} = parseNonEmptyCustomFields(
            name,
            command
        );

        const {parentSettings, childSchema} = this._openCustomSchemas();
        const cleanBindings = dedupeNormalizedBindings(bindings);
        const targetBindings = cleanBindings.length > 0 ? cleanBindings : [''];

        const parentList: string[] = parentSettings.get_strv(CUSTOM_KEYBINDINGS_LIST_KEY);
        const usedPaths = new Set<string>(parentList);
        const allocatedPaths = targetBindings.map(() => allocateCustomPath(usedPaths));

        // Write child keys before linking allocated paths in custom-keybindings.
        for (let i = 0; i < allocatedPaths.length; i++) {
            this._writeCustomEntry(
                childSchema,
                allocatedPaths[i],
                trimmedName,
                trimmedCommand,
                targetBindings[i]
            );
        }

        this._setCustomKeybindingsList(parentSettings, [...parentList, ...allocatedPaths]);
        return allocatedPaths[0];
    }

    updateCustomCommand(action: ActionRecord, name: string, command: string): void {
        const paths = this._assertCustomActionPaths(action);
        const {name: trimmedName, command: trimmedCommand} = parseNonEmptyCustomFields(
            name,
            command
        );

        const childSchemaId = action.schemaId || CUSTOM_KEYBINDING_SCHEMA_ID;
        const childSchema = this._lookupSchema(childSchemaId);
        if (!childSchema)
            throw new Error(`Custom keybinding schema not installed: ${childSchemaId}`);

        for (const path of paths) {
            const childSettings = this._settingsFactory(childSchema, path);
            if (childSettings.set_string('name', trimmedName) === false)
                throw new Error(`Failed to update custom command name at ${path}`);
            if (childSettings.set_string('command', trimmedCommand) === false)
                throw new Error(`Failed to update custom command value at ${path}`);
        }
    }

    deleteCustomCommand(action: ActionRecord): void {
        const paths = this._assertCustomActionPaths(action);

        const {parentSettings, childSchema} = this._openCustomSchemas(
            action.schemaId || CUSTOM_KEYBINDING_SCHEMA_ID
        );
        const parentList: string[] = parentSettings.get_strv(CUSTOM_KEYBINDINGS_LIST_KEY);
        const removeSet = new Set(paths);
        const nextParentList = parentList.filter(p => !removeSet.has(p));

        // Unlink all paths before resetting their keys.
        if (!areStringArraysEqual(parentList, nextParentList))
            this._setCustomKeybindingsList(parentSettings, nextParentList);

        for (const path of paths)
            this._resetCustomEntry(childSchema, path);
    }

    watchCatalog(catalog: readonly SchemaCatalogEntry[], onChange: () => void): () => void {
        const schemaTargets = new Map<string, SchemaCatalogEntry[]>();
        for (const entry of catalog) {
            if (entry.kind === 'fixed') {
                if (!schemaTargets.has(entry.schemaId))
                    schemaTargets.set(entry.schemaId, []);
            } else if (entry.parentSchemaId) {
                const list = schemaTargets.get(entry.parentSchemaId) ?? [];
                if (entry.kind === 'relocatable-custom' && entry.parentListKey)
                    list.push(entry);
                schemaTargets.set(entry.parentSchemaId, list);
            }
        }

        const subscriptions: SignalSubscription[] = [];
        const childWatchers = new Map<string, Map<string, SignalSubscription>>();
        let disposed = false;

        const disconnectSub = (sub: SignalSubscription): void => {
            try {
                sub.settings.disconnect(sub.signalId);
            } catch {
                // Ignore disconnect errors during teardown
            }
        };

        const syncChildWatchers = (entry: SchemaCatalogEntry, parentSettings: any): void => {
            if (disposed || !entry.parentListKey)
                return;

            const childSchema = this._lookupSchema(entry.schemaId);
            if (!childSchema)
                return;

            let rawPaths: unknown[];
            try {
                rawPaths = parentSettings.get_strv(entry.parentListKey);
            } catch {
                return;
            }

            const activePaths = new Set<string>(rawPaths.filter(isValidCustomPath));
            const watcherKey = `${entry.schemaId}:${entry.parentSchemaId}:${entry.parentListKey}`;
            let childMap = childWatchers.get(watcherKey);
            if (!childMap) {
                childMap = new Map<string, SignalSubscription>();
                childWatchers.set(watcherKey, childMap);
            }

            for (const [path, sub] of childMap.entries()) {
                if (!activePaths.has(path)) {
                    disconnectSub(sub);
                    childMap.delete(path);
                }
            }

            for (const path of activePaths) {
                if (childMap.has(path))
                    continue;
                try {
                    const childSettings = this._settingsFactory(childSchema, path);
                    const signalId: number = childSettings.connect('changed', () => {
                        if (!disposed)
                            onChange();
                    });
                    childMap.set(path, {settings: childSettings, signalId});
                } catch {
                    continue;
                }
            }
        };

        for (const [schemaId, relocatableEntries] of schemaTargets.entries()) {
            const schema = this._lookupSchema(schemaId);
            if (!schema)
                continue;

            try {
                const settings = this._settingsFactory(schema);
                for (const relocatable of relocatableEntries)
                    syncChildWatchers(relocatable, settings);

                const listKeys = new Set(
                    relocatableEntries
                        .map(e => e.parentListKey)
                        .filter((k): k is string => Boolean(k))
                );

                const signalId: number = settings.connect(
                    'changed',
                    (_settings: any, changedKey?: string) => {
                        if (disposed)
                            return;
                        if (
                            relocatableEntries.length > 0 &&
                            (!changedKey || listKeys.has(changedKey))
                        ) {
                            for (const relocatable of relocatableEntries)
                                syncChildWatchers(relocatable, settings);
                        }
                        onChange();
                    }
                );
                subscriptions.push({settings, signalId});
            } catch {
                continue;
            }
        }

        return () => {
            if (disposed)
                return;
            disposed = true;
            for (const sub of subscriptions)
                disconnectSub(sub);
            subscriptions.length = 0;
            for (const childMap of childWatchers.values()) {
                for (const sub of childMap.values())
                    disconnectSub(sub);
                childMap.clear();
            }
            childWatchers.clear();
        };
    }
}
