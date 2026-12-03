import type {KeybindingBackup} from './backupCodec.js';
import {detectConflicts, type ActionConflict, type ConflictReport} from './conflictDetector.js';
import type {KeybindingBackend} from './gsettingsBackend.js';
import {
    areBindingsEqual,
    CAPABILITIES,
    normalizeAccelerator,
    type ActionRecord,
} from './keybindingModel.js';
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

export type MutationFailureReason =
    | 'not-found'
    | 'not-writable'
    | 'invalid-accelerator'
    | 'duplicate'
    | 'binding-not-found'
    | 'backend-error';

export interface MutationResult {
    readonly ok: boolean;
    readonly snapshot: KeybindingSnapshot;
    readonly error: string | null;
    readonly reason?: MutationFailureReason;
}

export interface BackupImportChange {
    readonly action: ActionRecord;
    readonly nextBindings: readonly string[];
}

export interface BackupImportSkip {
    readonly schemaId: string;
    readonly key: string;
    readonly reason: 'not-found' | 'not-writable';
}

export interface BackupImportPlan {
    readonly changes: readonly BackupImportChange[];
    readonly unchanged: readonly ActionRecord[];
    readonly skipped: readonly BackupImportSkip[];
}

export interface BackupImportResult {
    readonly ok: boolean;
    readonly applied: number;
    readonly unchanged: number;
    readonly skipped: number;
    readonly errors: readonly string[];
    readonly snapshot: KeybindingSnapshot;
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
    private _searchHaystacks: Map<string, string> = new Map();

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
        this._searchHaystacks = this._buildSearchIndex(allActions);

        return this.getSnapshot();
    }

    private _buildSearchIndex(actions: readonly ActionRecord[]): Map<string, string> {
        const index = new Map<string, string>();
        for (const action of actions) {
            index.set(
                action.id,
                [
                    action.title,
                    action.key,
                    action.schemaId,
                    action.description,
                    ...action.bindings,
                ]
                    .join(' ')
                    .toLowerCase()
            );
        }
        return index;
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

    getActionById(actionId: string): ActionRecord | undefined {
        return this._actions.find(a => a.id === actionId);
    }

    getConflictsForAction(actionId: string): readonly ActionConflict[] {
        return this._conflicts.byActionId.get(actionId) ?? [];
    }

    findConflictsForAccelerator(
        accelerator: string,
        excludeActionId?: string
    ): ActionRecord[] {
        const normalized = normalizeAccelerator(accelerator);
        if (!normalized)
            return [];

        return this._actions.filter(action => {
            if (excludeActionId && action.id === excludeActionId)
                return false;
            return action.bindings.some(
                binding => normalizeAccelerator(binding) === normalized
            );
        });
    }

    private _fail(reason: MutationFailureReason, error: string): MutationResult {
        return {
            ok: false,
            snapshot: this.getSnapshot(),
            error,
            reason,
        };
    }

    private _resolveWritableAction(
        actionId: string
    ): {action: ActionRecord} | {failure: MutationResult} {
        const action = this.getActionById(actionId);
        if (!action)
            return {failure: this._fail('not-found', `Action not found: ${actionId}`)};

        if (
            action.capability !== CAPABILITIES.MULTI ||
            action.valueType !== 'as' ||
            action.path !== null
        ) {
            return {
                failure: this._fail(
                    'not-writable',
                    `Action "${action.title}" does not support multi-binding edits`
                ),
            };
        }

        return {action};
    }

    addBinding(actionId: string, accelerator: string): MutationResult {
        const resolved = this._resolveWritableAction(actionId);
        if ('failure' in resolved)
            return resolved.failure;

        const {action} = resolved;
        const trimmed = typeof accelerator === 'string' ? accelerator.trim() : '';
        const normalized = normalizeAccelerator(trimmed);
        if (!normalized) {
            return this._fail(
                'invalid-accelerator',
                'Shortcut cannot be empty or disabled'
            );
        }

        const alreadyBound = action.bindings.some(
            existing => normalizeAccelerator(existing) === normalized
        );
        if (alreadyBound) {
            return this._fail(
                'duplicate',
                `Shortcut "${trimmed}" is already assigned to "${action.title}"`
            );
        }

        try {
            this._backend.writeBindings(action, [...action.bindings, trimmed]);
            const snapshot = this.loadAll();
            return {ok: true, snapshot, error: null};
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            return this._fail('backend-error', message);
        }
    }

    removeBinding(actionId: string, accelerator: string): MutationResult {
        const resolved = this._resolveWritableAction(actionId);
        if ('failure' in resolved)
            return resolved.failure;

        const {action} = resolved;
        const normalized = normalizeAccelerator(accelerator);
        if (!normalized) {
            return this._fail(
                'invalid-accelerator',
                'Shortcut to remove is invalid'
            );
        }

        const nextBindings = action.bindings.filter(
            existing => normalizeAccelerator(existing) !== normalized
        );
        if (nextBindings.length === action.bindings.length) {
            return this._fail(
                'binding-not-found',
                `Shortcut "${accelerator}" is not assigned to "${action.title}"`
            );
        }

        try {
            this._backend.writeBindings(action, nextBindings);
            const snapshot = this.loadAll();
            return {ok: true, snapshot, error: null};
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            return this._fail('backend-error', message);
        }
    }

    resetAction(actionId: string): MutationResult {
        const resolved = this._resolveWritableAction(actionId);
        if ('failure' in resolved)
            return resolved.failure;

        const {action} = resolved;
        try {
            this._backend.resetKey(action);
            const snapshot = this.loadAll();
            return {ok: true, snapshot, error: null};
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            return this._fail('backend-error', message);
        }
    }

    reassignBinding(targetActionId: string, accelerator: string): MutationResult {
        const resolved = this._resolveWritableAction(targetActionId);
        if ('failure' in resolved)
            return resolved.failure;

        const {action: target} = resolved;
        const trimmed = typeof accelerator === 'string' ? accelerator.trim() : '';
        const normalized = normalizeAccelerator(trimmed);
        if (!normalized) {
            return this._fail(
                'invalid-accelerator',
                'Shortcut cannot be empty or disabled'
            );
        }

        const alreadyBound = target.bindings.some(
            existing => normalizeAccelerator(existing) === normalized
        );
        if (alreadyBound) {
            return this._fail(
                'duplicate',
                `Shortcut "${trimmed}" is already assigned to "${target.title}"`
            );
        }

        const writableConflicts = this.findConflictsForAccelerator(
            trimmed,
            target.id
        ).filter(
            conflict =>
                conflict.capability === CAPABILITIES.MULTI &&
                conflict.valueType === 'as' &&
                conflict.path === null
        );

        try {
            for (const conflict of writableConflicts) {
                const remaining = conflict.bindings.filter(
                    binding => normalizeAccelerator(binding) !== normalized
                );
                this._backend.writeBindings(conflict, remaining);
            }
            this._backend.writeBindings(target, [...target.bindings, trimmed]);
            const snapshot = this.loadAll();
            return {ok: true, snapshot, error: null};
        } catch (err) {
            this.loadAll();
            const message = err instanceof Error ? err.message : String(err);
            return this._fail('backend-error', message);
        }
    }

    planBackupImport(backup: KeybindingBackup): BackupImportPlan {
        const changes: BackupImportChange[] = [];
        const unchanged: ActionRecord[] = [];
        const skipped: BackupImportSkip[] = [];

        const fixedById = new Map<string, ActionRecord>();
        for (const action of this._actions) {
            if (action.path === null)
                fixedById.set(`${action.schemaId}:${action.key}`, action);
        }

        for (const entry of backup.entries) {
            const action = fixedById.get(`${entry.schemaId}:${entry.key}`);
            if (!action) {
                skipped.push({
                    schemaId: entry.schemaId,
                    key: entry.key,
                    reason: 'not-found',
                });
                continue;
            }

            if (
            action.capability !== CAPABILITIES.MULTI ||
            action.valueType !== 'as' ||
            action.path !== null
        ) {
                skipped.push({
                    schemaId: entry.schemaId,
                    key: entry.key,
                    reason: 'not-writable',
                });
                continue;
            }

            if (areBindingsEqual(action.bindings, entry.bindings)) {
                unchanged.push(action);
            } else {
                changes.push({
                    action,
                    nextBindings: [...entry.bindings],
                });
            }
        }

        return {changes, unchanged, skipped};
    }

    applyBackupImport(backup: KeybindingBackup): BackupImportResult {
        const plan = this.planBackupImport(backup);
        let applied = 0;
        const errors: string[] = [];

        for (const change of plan.changes) {
            try {
                this._backend.writeBindings(change.action, change.nextBindings);
                applied++;
            } catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                errors.push(`${change.action.id}: ${message}`);
            }
        }

        const snapshot = this.loadAll();
        return {
            ok: errors.length === 0,
            applied,
            unchanged: plan.unchanged.length,
            skipped: plan.skipped.length,
            errors,
            snapshot,
        };
    }

    watch(onChange: (snapshot: KeybindingSnapshot) => void): () => void {
        let disposed = false;
        const disposeBackend = this._backend.watchCatalog(this._catalog, () => {
            if (disposed)
                return;
            onChange(this.loadAll());
        });

        return () => {
            if (disposed)
                return;
            disposed = true;
            disposeBackend();
        };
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

            const haystack =
                this._searchHaystacks.get(action.id) ??
                [
                    action.title,
                    action.key,
                    action.schemaId,
                    action.description,
                    ...action.bindings,
                ]
                    .join(' ')
                    .toLowerCase();

            return haystack.includes(normalizedQuery);
        });
    }
}
