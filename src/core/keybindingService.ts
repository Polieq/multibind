import {detectConflicts, type ActionConflict, type ConflictReport} from './conflictDetector.js';
import type {KeybindingBackend} from './gsettingsBackend.js';
import {CAPABILITIES, type ActionRecord} from './keybindingModel.js';
import {SCHEMA_CATALOG, type SchemaCatalogEntry} from './schemaCatalog.js';

export interface DiscoveredGroup {
    readonly groupId: string;
    readonly title: string;
    readonly description: string;
    readonly schemaId: string;
    readonly available: boolean;
    readonly error: string | null;
    readonly count: number;
}

export interface DiscoveryStats {
    readonly totalActions: number;
    readonly multiCapable: number;
    readonly singleOnly: number;
    readonly staticReadonly: number;
    readonly assignedMultiple: number;
    readonly conflictingAccelerators: number;
    readonly affectedActions: number;
}

export interface KeybindingSnapshot {
    readonly groups: readonly DiscoveredGroup[];
    readonly actions: readonly ActionRecord[];
    readonly conflicts: ConflictReport;
    readonly stats: DiscoveryStats;
}

export interface FilterOptions {
    groupId?: string;
    query?: string;
    includeStatic?: boolean;
}

/**
 * Coordinates keybinding discovery, capability classification, filtering,
 * and conflict detection across all configured GNOME schemas.
 */
export class KeybindingService {
    private readonly _backend: KeybindingBackend;
    private readonly _catalog: readonly SchemaCatalogEntry[];
    private _groups: DiscoveredGroup[] = [];
    private _actions: ActionRecord[] = [];
    private _conflicts: ConflictReport = detectConflicts([]);

    constructor(backend: KeybindingBackend, catalog: readonly SchemaCatalogEntry[] = SCHEMA_CATALOG) {
        this._backend = backend;
        this._catalog = catalog;
    }

    /**
     * Reload all keybindings from the configured backend (read-only).
     */
    loadAll(): KeybindingSnapshot {
        const groups: DiscoveredGroup[] = [];
        const allActions: ActionRecord[] = [];

        for (const entry of this._catalog) {
            const result = this._backend.readCatalogEntry(entry);
            groups.push({
                groupId: entry.groupId,
                title: entry.title,
                description: entry.description,
                schemaId: entry.schemaId,
                available: result.available,
                error: result.error,
                count: result.actions.length,
            });
            for (const action of result.actions)
                allActions.push(action);
        }

        this._groups = groups;
        this._actions = allActions;
        this._conflicts = detectConflicts(allActions);

        return this.getSnapshot();
    }

    getSnapshot(): KeybindingSnapshot {
        return {
            groups: this._groups,
            actions: this._actions,
            conflicts: this._conflicts,
            stats: this.getStats(),
        };
    }

    getGroups(): readonly DiscoveredGroup[] {
        return this._groups;
    }

    getActions(): readonly ActionRecord[] {
        return this._actions;
    }

    getConflictsForAction(actionId: string): readonly ActionConflict[] {
        return this._conflicts.byActionId.get(actionId) ?? [];
    }

    getStats(): DiscoveryStats {
        let multiCapable = 0;
        let singleOnly = 0;
        let staticReadonly = 0;
        let assignedMultiple = 0;

        for (const action of this._actions) {
            if (action.capability === CAPABILITIES.MULTI)
                multiCapable++;
            else if (action.capability === CAPABILITIES.SINGLE)
                singleOnly++;
            else if (action.capability === CAPABILITIES.STATIC_READONLY)
                staticReadonly++;

            if (action.bindings.length > 1)
                assignedMultiple++;
        }

        return {
            totalActions: this._actions.length,
            multiCapable,
            singleOnly,
            staticReadonly,
            assignedMultiple,
            conflictingAccelerators: this._conflicts.totalConflictingAccelerators,
            affectedActions: this._conflicts.totalAffectedActions,
        };
    }

    filterActions({groupId = 'all', query = '', includeStatic = true}: FilterOptions = {}): ActionRecord[] {
        const normalizedQuery = query.trim().toLowerCase();

        return this._actions.filter(action => {
            if (!includeStatic && action.capability === CAPABILITIES.STATIC_READONLY)
                return false;

            if (groupId === 'multi-assigned') {
                if (action.bindings.length < 2)
                    return false;
            } else if (groupId === 'conflicts') {
                if (!this._conflicts.byActionId.has(action.id))
                    return false;
            } else if (groupId !== 'all' && action.groupId !== groupId) {
                return false;
            }

            if (normalizedQuery === '')
                return true;

            const haystack = [
                action.title,
                action.key,
                action.schemaId,
                action.description,
                ...action.bindings,
            ].join(' ').toLowerCase();

            return haystack.includes(normalizedQuery);
        });
    }
}
