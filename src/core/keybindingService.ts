import type {KeybindingBackup} from './backupCodec.js';
import {detectConflicts, type ActionConflict, type ConflictReport} from './conflictDetector.js';
import type {KeybindingBackend} from './gsettingsBackend.js';
import {
    areBindingsEqual,
    CAPABILITIES,
    createActionRecord,
    normalizeAccelerator,
    sanitizeBindings,
    toNormalizedSet,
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
    readonly customCommands: number;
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
    | 'invalid-input'
    | 'incomplete-custom-command'
    | 'duplicate'
    | 'binding-not-found'
    | 'backend-error';

export interface CreateCustomCommandOptions {
    readonly reassignConflicts?: boolean;
}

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

export interface BackupImportCustomCreate {
    readonly name: string;
    readonly command: string;
    readonly bindings: readonly string[];
}

export interface BackupImportCustomUpdate {
    readonly action: ActionRecord;
    readonly nextBindings: readonly string[];
}

export interface BackupImportPlan {
    readonly changes: readonly BackupImportChange[];
    readonly unchanged: readonly ActionRecord[];
    readonly skipped: readonly BackupImportSkip[];
    readonly customCreates: readonly BackupImportCustomCreate[];
    readonly customUpdates: readonly BackupImportCustomUpdate[];
    readonly customUnchanged: readonly ActionRecord[];
}

export interface BackupImportResult {
    readonly ok: boolean;
    readonly applied: number;
    readonly customCreated: number;
    readonly customUpdated: number;
    readonly unchanged: number;
    readonly skipped: number;
    readonly errors: readonly string[];
    readonly snapshot: KeybindingSnapshot;
}

export interface BindingDiff {
    readonly added: readonly string[];
    readonly removed: readonly string[];
    readonly kept: readonly string[];
}

export interface BackupImportRiskBinding {
    readonly actionTitle: string;
    readonly accelerator: string;
}

export interface BackupImportCollision {
    readonly normalized: string;
    readonly accelerator: string;
    readonly actionTitles: readonly string[];
}

export interface BackupImportRiskReport {
    readonly newCustomCommandCount: number;
    readonly riskyBareBindings: readonly BackupImportRiskBinding[];
    readonly incomingCollisions: readonly BackupImportCollision[];
    readonly hasRisks: boolean;
}

const RISKY_BARE_KEYSYMS = new Set<string>([
    'space',
    'return',
    'kp_enter',
    'backspace',
    'tab',
    'iso_left_tab',
    'escape',
    'delete',
    'kp_delete',
    'insert',
    'home',
    'end',
    'page_up',
    'page_down',
    'left',
    'right',
    'up',
    'down',
    'comma',
    'period',
    'slash',
    'minus',
    'equal',
    'semicolon',
    'apostrophe',
    'bracketleft',
    'bracketright',
    'backslash',
    'grave',
]);

/**
 * Return true when an accelerator has no modifier prefix and targets an
 * ordinary typing, editing, or navigation key (excluding function/hardware
 * keys such as F1-F12, Print, and XF86 media keys).
 */
export function isRiskyBareBinding(accelerator: string): boolean {
    const normalized = normalizeAccelerator(accelerator);
    if (!normalized || normalized.startsWith('<'))
        return false;
    if (normalized.length === 1)
        return true;
    return RISKY_BARE_KEYSYMS.has(normalized.toLowerCase());
}

/**
 * Analyze a dry-run backup import plan for security and usability risks:
 * newly registered custom shell commands, risky unmodified typing keys, and
 * shortcut collisions introduced by incoming bindings.
 */
export function analyzeBackupImportRisks(
    plan: BackupImportPlan,
    currentActions: readonly ActionRecord[]
): BackupImportRiskReport {
    const riskyBareBindings: BackupImportRiskBinding[] = [];
    const touchedNormalized = new Set<string>();
    const updatedBindingsById = new Map<string, readonly string[]>();

    const recordIncoming = (actionTitle: string, bindings: readonly string[]): void => {
        for (const accel of sanitizeBindings(bindings)) {
            const normalized = normalizeAccelerator(accel);
            if (!normalized)
                continue;
            touchedNormalized.add(normalized);
            if (isRiskyBareBinding(accel))
                riskyBareBindings.push({actionTitle, accelerator: accel});
        }
    };

    for (const change of plan.changes) {
        updatedBindingsById.set(change.action.id, change.nextBindings);
        const diff = computeBindingDiff(change.action.bindings, change.nextBindings);
        recordIncoming(change.action.title, diff.added);
    }

    for (const update of plan.customUpdates) {
        updatedBindingsById.set(update.action.id, update.nextBindings);
        const diff = computeBindingDiff(update.action.bindings, update.nextBindings);
        recordIncoming(update.action.title, diff.added);
    }

    for (const create of plan.customCreates)
        recordIncoming(create.name, create.bindings);

    const postActions: ActionRecord[] = currentActions.map(action => {
        const nextBindings = updatedBindingsById.get(action.id);
        if (!nextBindings)
            return action;
        return createActionRecord({
            schemaId: action.schemaId,
            groupId: action.groupId,
            groupTitle: action.groupTitle,
            key: action.key,
            path: action.path,
            customPaths: action.customPaths,
            customName: action.customName,
            title: action.title,
            description: action.description,
            bindings: nextBindings,
            defaultBindings: action.defaultBindings,
            capability: action.capability,
            valueType: action.valueType,
            command: action.command,
        });
    });

    plan.customCreates.forEach((create, index) => {
        postActions.push(
            createActionRecord({
                schemaId: 'org.gnome.settings-daemon.plugins.media-keys.custom-keybinding',
                groupId: 'custom',
                groupTitle: 'Custom Shortcuts',
                key: 'binding',
                path: `/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/__preview_${index}/`,
                customName: create.name,
                title: create.name,
                bindings: create.bindings,
                capability: CAPABILITIES.CUSTOM_MULTI,
                valueType: 's',
                command: create.command,
            })
        );
    });

    const postConflicts = detectConflicts(postActions);
    const incomingCollisions: BackupImportCollision[] = [];
    for (const [normalized, actions] of postConflicts.byAccelerator.entries()) {
        if (!touchedNormalized.has(normalized))
            continue;
        let displayAccel = normalized;
        for (const action of actions) {
            const match = action.bindings.find(b => normalizeAccelerator(b) === normalized);
            if (match) {
                displayAccel = match;
                break;
            }
        }
        incomingCollisions.push({
            normalized,
            accelerator: displayAccel,
            actionTitles: actions.map(a => a.title),
        });
    }
    incomingCollisions.sort((a, b) => a.normalized.localeCompare(b.normalized));

    const newCustomCommandCount = plan.customCreates.length;
    const hasRisks =
        newCustomCommandCount > 0 ||
        riskyBareBindings.length > 0 ||
        incomingCollisions.length > 0;

    return {
        newCustomCommandCount,
        riskyBareBindings,
        incomingCollisions,
        hasRisks,
    };
}

/**
 * Compute added, removed, and kept accelerators between current and incoming
 * binding lists using canonical accelerator normalization.
 */
export function computeBindingDiff(
    currentBindings: readonly string[],
    nextBindings: readonly string[]
): BindingDiff {
    const currentClean = sanitizeBindings(currentBindings);
    const nextClean = sanitizeBindings(nextBindings);

    const currentNormSet = toNormalizedSet(currentClean);
    const nextNormSet = toNormalizedSet(nextClean);

    const added: string[] = [];
    const kept: string[] = [];
    const seenNext = new Set<string>();
    for (const binding of nextClean) {
        const normalized = normalizeAccelerator(binding);
        if (!normalized || seenNext.has(normalized))
            continue;
        seenNext.add(normalized);
        if (currentNormSet.has(normalized))
            kept.push(binding);
        else
            added.push(binding);
    }

    const removed: string[] = [];
    const seenCurrent = new Set<string>();
    for (const binding of currentClean) {
        const normalized = normalizeAccelerator(binding);
        if (!normalized || seenCurrent.has(normalized))
            continue;
        seenCurrent.add(normalized);
        if (!nextNormSet.has(normalized))
            removed.push(binding);
    }

    return {added, removed, kept};
}

/**
 * Return true iff a custom command action has non-empty trimmed name and command.
 */
export function isCustomActionComplete(action: ActionRecord): boolean {
    return (
        typeof action.customName === 'string' &&
        action.customName.trim() !== '' &&
        typeof action.command === 'string' &&
        action.command.trim() !== ''
    );
}

/**
 * Coordinates keybinding discovery, capability classification, filtering,
 * and conflict detection across all configured GNOME schemas.
 */
export class KeybindingService {
    static isCustomActionComplete(action: ActionRecord): boolean {
        return isCustomActionComplete(action);
    }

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

    private _formatSearchHaystack(action: ActionRecord): string {
        return [
            action.title,
            action.key,
            action.schemaId,
            action.description,
            action.command ?? '',
            ...action.bindings,
        ]
            .join(' ')
            .toLowerCase();
    }

    private _buildSearchIndex(actions: readonly ActionRecord[]): Map<string, string> {
        const index = new Map<string, string>();
        for (const action of actions)
            index.set(action.id, this._formatSearchHaystack(action));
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

    private _isWritableStandardMulti(action: ActionRecord): boolean {
        return (
            action.capability === CAPABILITIES.MULTI &&
            action.valueType === 'as' &&
            action.path === null
        );
    }

    private _isWritableCustom(action: ActionRecord): boolean {
        return (
            action.capability === CAPABILITIES.CUSTOM_MULTI &&
            (action.customPaths.length > 0 || action.path !== null)
        );
    }

    private _isCompleteCustom(action: ActionRecord): boolean {
        return isCustomActionComplete(action);
    }

    private _isWritableForBindingRemoval(action: ActionRecord): boolean {
        return this._isWritableStandardMulti(action) || this._isWritableCustom(action);
    }

    private _resolveWritableAction(
        actionId: string,
        {
            allowCustom = true,
            requireCompleteCustom = true,
        }: {allowCustom?: boolean; requireCompleteCustom?: boolean} = {}
    ): {action: ActionRecord} | {failure: MutationResult} {
        const action = this.getActionById(actionId);
        if (!action)
            return {failure: this._fail('not-found', `Action not found: ${actionId}`)};

        if (this._isWritableStandardMulti(action))
            return {action};

        if (action.capability === CAPABILITIES.CUSTOM_MULTI) {
            if (!allowCustom) {
                return {
                    failure: this._fail(
                        'not-writable',
                        `Custom command "${action.title}" cannot be reset to schema defaults`
                    ),
                };
            }
            if (!this._isWritableCustom(action)) {
                return {
                    failure: this._fail(
                        'not-writable',
                        `Action "${action.title}" does not support multi-binding edits`
                    ),
                };
            }
            if (requireCompleteCustom && !this._isCompleteCustom(action)) {
                return {
                    failure: this._fail(
                        'incomplete-custom-command',
                        `Custom command "${action.title}" must have both a name and a command before adding shortcuts`
                    ),
                };
            }
            return {action};
        }

        return {
            failure: this._fail(
                'not-writable',
                `Action "${action.title}" does not support multi-binding edits`
            ),
        };
    }

    private _resolveCustomAction(
        actionId: string
    ): {action: ActionRecord} | {failure: MutationResult} {
        const action = this.getActionById(actionId);
        if (!action)
            return {failure: this._fail('not-found', `Action not found: ${actionId}`)};

        if (!this._isWritableCustom(action)) {
            return {
                failure: this._fail(
                    'not-writable',
                    `Action "${action.title}" is not an editable custom command`
                ),
            };
        }

        return {action};
    }

    private _parseCustomCommandFields(
        name: string,
        command: string
    ): {name: string; command: string} | {failure: MutationResult} {
        const trimmedName = typeof name === 'string' ? name.trim() : '';
        const trimmedCommand = typeof command === 'string' ? command.trim() : '';
        if (trimmedName === '' || trimmedCommand === '') {
            return {
                failure: this._fail(
                    'invalid-input',
                    'Custom command name and command cannot be empty'
                ),
            };
        }
        return {name: trimmedName, command: trimmedCommand};
    }

    private _validateNewBindingForAction(
        action: ActionRecord,
        accelerator: string
    ): {trimmed: string; normalized: string} | {failure: MutationResult} {
        const trimmed = typeof accelerator === 'string' ? accelerator.trim() : '';
        const normalized = normalizeAccelerator(trimmed);
        if (!normalized) {
            return {
                failure: this._fail(
                    'invalid-accelerator',
                    'Shortcut cannot be empty or disabled'
                ),
            };
        }

        const alreadyBound = action.bindings.some(
            existing => normalizeAccelerator(existing) === normalized
        );
        if (alreadyBound) {
            return {
                failure: this._fail(
                    'duplicate',
                    `Shortcut "${trimmed}" is already assigned to "${action.title}"`
                ),
            };
        }

        return {trimmed, normalized};
    }

    private _findCustomActionByIdentity(
        name: string,
        command: string,
        excludeActionId?: string
    ): ActionRecord | undefined {
        return this._actions.find(action => {
            if (action.capability !== CAPABILITIES.CUSTOM_MULTI)
                return false;
            if (excludeActionId && action.id === excludeActionId)
                return false;
            return (
                (action.customName ?? '').trim() === name &&
                (action.command ?? '').trim() === command
            );
        });
    }

    private _stripBindingsFromWritableConflicts(
        normalizedBindings: ReadonlySet<string>,
        excludeActionId?: string
    ): void {
        if (normalizedBindings.size === 0)
            return;

        for (const action of this._actions) {
            if (excludeActionId && action.id === excludeActionId)
                continue;
            if (!this._isWritableForBindingRemoval(action))
                continue;

            const remaining = action.bindings.filter(
                binding => !normalizedBindings.has(normalizeAccelerator(binding))
            );
            if (remaining.length !== action.bindings.length)
                this._backend.writeBindings(action, remaining);
        }
    }

    addBinding(actionId: string, accelerator: string): MutationResult {
        const resolved = this._resolveWritableAction(actionId);
        if ('failure' in resolved)
            return resolved.failure;

        const {action} = resolved;
        const validated = this._validateNewBindingForAction(action, accelerator);
        if ('failure' in validated)
            return validated.failure;

        try {
            this._backend.writeBindings(action, [...action.bindings, validated.trimmed]);
            const snapshot = this.loadAll();
            return {ok: true, snapshot, error: null};
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            return this._fail('backend-error', message);
        }
    }

    removeBinding(actionId: string, accelerator: string): MutationResult {
        const resolved = this._resolveWritableAction(actionId, {
            allowCustom: true,
            requireCompleteCustom: false,
        });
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
        const resolved = this._resolveWritableAction(actionId, {allowCustom: false});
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
        const validated = this._validateNewBindingForAction(target, accelerator);
        if ('failure' in validated)
            return validated.failure;

        try {
            this._stripBindingsFromWritableConflicts(
                new Set([validated.normalized]),
                target.id
            );
            this._backend.writeBindings(target, [...target.bindings, validated.trimmed]);
            const snapshot = this.loadAll();
            return {ok: true, snapshot, error: null};
        } catch (err) {
            this.loadAll();
            const message = err instanceof Error ? err.message : String(err);
            return this._fail('backend-error', message);
        }
    }

    /**
     * Create a new custom command with optional initial bindings and optional
     * reassignment of colliding shortcuts from writable actions.
     */
    createCustomCommand(
        name: string,
        command: string,
        initialBindings: readonly string[] = [],
        options: CreateCustomCommandOptions = {}
    ): MutationResult {
        const parsed = this._parseCustomCommandFields(name, command);
        if ('failure' in parsed)
            return parsed.failure;

        if (this._findCustomActionByIdentity(parsed.name, parsed.command)) {
            return this._fail(
                'duplicate',
                `A custom command named "${parsed.name}" with command "${parsed.command}" already exists`
            );
        }

        const rawBindings = Array.isArray(initialBindings) ? initialBindings : [];
        const validatedBindings: string[] = [];
        const seenNormalized = new Set<string>();
        for (const rawBinding of rawBindings) {
            const trimmed = typeof rawBinding === 'string' ? rawBinding.trim() : '';
            const normalized = normalizeAccelerator(trimmed);
            if (!normalized) {
                return this._fail(
                    'invalid-accelerator',
                    'Shortcut cannot be empty or disabled'
                );
            }
            if (!seenNormalized.has(normalized)) {
                seenNormalized.add(normalized);
                validatedBindings.push(trimmed);
            }
        }

        try {
            if (options?.reassignConflicts)
                this._stripBindingsFromWritableConflicts(seenNormalized);
            this._backend.createCustomCommand(
                parsed.name,
                parsed.command,
                validatedBindings
            );
            const snapshot = this.loadAll();
            return {ok: true, snapshot, error: null};
        } catch (err) {
            this.loadAll();
            const message = err instanceof Error ? err.message : String(err);
            return this._fail('backend-error', message);
        }
    }

    /**
     * Rename or change the shell command of an existing custom command action
     * across all of its underlying GSettings paths.
     */
    updateCustomCommand(
        actionId: string,
        name: string,
        command: string
    ): MutationResult {
        const resolved = this._resolveCustomAction(actionId);
        if ('failure' in resolved)
            return resolved.failure;

        const {action} = resolved;
        const parsed = this._parseCustomCommandFields(name, command);
        if ('failure' in parsed)
            return parsed.failure;

        if (this._findCustomActionByIdentity(parsed.name, parsed.command, action.id)) {
            return this._fail(
                'duplicate',
                `A custom command named "${parsed.name}" with command "${parsed.command}" already exists`
            );
        }

        try {
            this._backend.updateCustomCommand(action, parsed.name, parsed.command);
            const snapshot = this.loadAll();
            return {ok: true, snapshot, error: null};
        } catch (err) {
            this.loadAll();
            const message = err instanceof Error ? err.message : String(err);
            return this._fail('backend-error', message);
        }
    }

    /**
     * Delete a custom command action and unlink/reset all of its GSettings paths.
     */
    deleteCustomCommand(actionId: string): MutationResult {
        const resolved = this._resolveCustomAction(actionId);
        if ('failure' in resolved)
            return resolved.failure;

        const {action} = resolved;
        try {
            this._backend.deleteCustomCommand(action);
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
        const customCreates: BackupImportCustomCreate[] = [];
        const customUpdates: BackupImportCustomUpdate[] = [];
        const customUnchanged: ActionRecord[] = [];

        const fixedById = new Map<string, ActionRecord>();
        const customByIdentity = new Map<string, ActionRecord>();
        for (const action of this._actions) {
            if (action.path === null)
                fixedById.set(`${action.schemaId}:${action.key}`, action);
            if (action.capability === CAPABILITIES.CUSTOM_MULTI && this._isCompleteCustom(action)) {
                const identity = `${action.customName!.trim()}\0${action.command!.trim()}`;
                if (!customByIdentity.has(identity))
                    customByIdentity.set(identity, action);
            }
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

            if (!this._isWritableStandardMulti(action)) {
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

        for (const customEntry of backup.customCommands ?? []) {
            const name = customEntry.name.trim();
            const command = customEntry.command.trim();
            const existing = customByIdentity.get(`${name}\0${command}`);
            if (!existing) {
                customCreates.push({
                    name,
                    command,
                    bindings: [...customEntry.bindings],
                });
                continue;
            }

            if (areBindingsEqual(existing.bindings, customEntry.bindings)) {
                customUnchanged.push(existing);
            } else {
                customUpdates.push({
                    action: existing,
                    nextBindings: [...customEntry.bindings],
                });
            }
        }

        return {
            changes,
            unchanged,
            skipped,
            customCreates,
            customUpdates,
            customUnchanged,
        };
    }

    private _applyBindingUpdates(
        items: readonly {readonly action: ActionRecord; readonly nextBindings: readonly string[]}[],
        errors: string[]
    ): number {
        let count = 0;
        for (const item of items) {
            try {
                this._backend.writeBindings(item.action, item.nextBindings);
                count++;
            } catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                errors.push(`${item.action.id}: ${message}`);
            }
        }
        return count;
    }

    /**
     * Apply a previously generated import plan without re-planning. Built-in
     * updates write directly to their planned schema keys, while custom command
     * updates and creates re-verify live `(name, command)` identity so stale
     * dconf paths cannot overwrite or delete unrelated custom commands.
     */
    applyBackupImport(plan: BackupImportPlan): BackupImportResult {
        const errors: string[] = [];

        const applied = this._applyBindingUpdates(plan.changes, errors);
        let customUpdated = 0;
        let customCreated = 0;

        if (plan.customUpdates.length > 0 || plan.customCreates.length > 0)
            this.loadAll();

        for (const update of plan.customUpdates) {
            const name = (update.action.customName ?? '').trim();
            const command = (update.action.command ?? '').trim();
            const liveAction =
                name !== '' && command !== ''
                    ? this._findCustomActionByIdentity(name, command)
                    : undefined;
            if (!liveAction) {
                errors.push(
                    `${update.action.id}: Custom command "${name || update.action.title}" no longer exists`
                );
                continue;
            }
            try {
                this._backend.writeBindings(liveAction, update.nextBindings);
                customUpdated++;
            } catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                errors.push(`${liveAction.id}: ${message}`);
            }
        }

        const createdIdentities = new Set<string>();
        for (const create of plan.customCreates) {
            const name = create.name.trim();
            const command = create.command.trim();
            const identity = `${name}\0${command}`;
            if (
                createdIdentities.has(identity) ||
                this._findCustomActionByIdentity(name, command)
            ) {
                errors.push(`custom:${name} (${command}): Custom command already exists`);
                continue;
            }
            try {
                this._backend.createCustomCommand(name, command, create.bindings);
                createdIdentities.add(identity);
                customCreated++;
            } catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                errors.push(`custom:${name} (${command}): ${message}`);
            }
        }

        const snapshot = this.loadAll();
        return {
            ok: errors.length === 0,
            applied,
            customCreated,
            customUpdated,
            unchanged: plan.unchanged.length + plan.customUnchanged.length,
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
        let customCommands = 0;
        let singleOnly = 0;
        let staticReadonly = 0;
        let assignedMultiple = 0;

        for (const action of this._actions) {
            if (action.capability === CAPABILITIES.MULTI)
                multiCapable++;
            else if (action.capability === CAPABILITIES.CUSTOM_MULTI)
                customCommands++;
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
            customCommands,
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
                this._formatSearchHaystack(action);

            return haystack.includes(normalizedQuery);
        });
    }
}
