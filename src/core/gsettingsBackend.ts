import Gio from 'gi://Gio?version=2.0';

import {CAPABILITIES, createActionRecord, type ActionRecord} from './keybindingModel.js';
import type {SchemaCatalogEntry} from './schemaCatalog.js';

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
}

/**
 * GSettings adapter for discovering, safely editing, and watching GNOME
 * keyboard shortcuts.
 *
 * Writes and resets are strictly restricted to fixed `multi` (`as`) keys.
 */
export class GSettingsBackend implements KeybindingBackend {
    private readonly _schemaSource: any;

    constructor(schemaSource: any = null) {
        this._schemaSource = schemaSource ?? Gio.SettingsSchemaSource.get_default();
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
            settings = new Gio.Settings({settings_schema: schema});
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
            parentSettings = new Gio.Settings({settings_schema: parentSchema});
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            return {
                available: false,
                actions: [],
                error: `Failed to open ${entry.parentSchemaId}: ${message}`,
            };
        }

        const paths: string[] = parentSettings.get_strv(entry.parentListKey);
        const actions: ActionRecord[] = [];

        for (const rawPath of paths) {
            if (typeof rawPath !== 'string' || !rawPath.startsWith('/') || !rawPath.endsWith('/'))
                continue;

            try {
                const customSettings = new Gio.Settings({
                    settings_schema: childSchema,
                    path: rawPath,
                });
                const name: string = customSettings.get_string('name');
                const command: string = customSettings.get_string('command');
                const binding: string = customSettings.get_string('binding');

                actions.push(createActionRecord({
                    schemaId: entry.schemaId,
                    groupId: entry.groupId,
                    groupTitle: entry.title,
                    key: 'binding',
                    path: rawPath,
                    title: name || rawPath,
                    description: command ? `Command: ${command}` : '',
                    bindings: [binding],
                    defaultBindings: [],
                    capability: CAPABILITIES.SINGLE,
                    valueType: 's',
                    command,
                }));
            } catch {
                continue;
            }
        }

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

        return new Gio.Settings({settings_schema: schema});
    }

    writeBindings(action: ActionRecord, bindings: readonly string[]): void {
        const settings = this._assertWritableMultiAction(action);
        const ok = settings.set_strv(action.key, [...bindings]);
        if (!ok)
            throw new Error(`Failed to write bindings for ${action.id}`);
    }

    resetKey(action: ActionRecord): void {
        const settings = this._assertWritableMultiAction(action);
        settings.reset(action.key);
    }

    watchCatalog(catalog: readonly SchemaCatalogEntry[], onChange: () => void): () => void {
        const schemaIds = new Set<string>();
        for (const entry of catalog) {
            if (entry.kind === 'fixed')
                schemaIds.add(entry.schemaId);
            else if (entry.parentSchemaId)
                schemaIds.add(entry.parentSchemaId);
        }

        const subscriptions: Array<{settings: any; signalId: number}> = [];

        for (const schemaId of schemaIds) {
            const schema = this._lookupSchema(schemaId);
            if (!schema)
                continue;

            try {
                const settings = new Gio.Settings({settings_schema: schema});
                const signalId: number = settings.connect('changed', () => {
                    onChange();
                });
                subscriptions.push({settings, signalId});
            } catch {
                continue;
            }
        }

        let disposed = false;
        return () => {
            if (disposed)
                return;
            disposed = true;
            for (const sub of subscriptions) {
                try {
                    sub.settings.disconnect(sub.signalId);
                } catch {
                    // Ignore disconnect errors during teardown
                }
            }
            subscriptions.length = 0;
        };
    }
}
