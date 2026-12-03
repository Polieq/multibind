import {normalizeAccelerator, type ActionRecord} from './keybindingModel.js';

export interface ActionConflict {
    readonly accelerator: string;
    readonly normalized: string;
    readonly conflictingActions: readonly ActionRecord[];
}

export interface ConflictReport {
    readonly byAccelerator: Map<string, ActionRecord[]>;
    readonly byActionId: Map<string, ActionConflict[]>;
    readonly totalConflictingAccelerators: number;
    readonly totalAffectedActions: number;
}

interface IndexedBinding {
    action: ActionRecord;
    rawBinding: string;
}

/**
 * Detect accelerator collisions across a list of ActionRecord objects.
 */
export function detectConflicts(actions: readonly ActionRecord[]): ConflictReport {
    const accelToActions = new Map<string, IndexedBinding[]>();

    for (const action of actions) {
        const seenInAction = new Set<string>();

        for (const binding of action.bindings) {
            const normalized = normalizeAccelerator(binding);
            if (!normalized || seenInAction.has(normalized))
                continue;

            seenInAction.add(normalized);
            let list = accelToActions.get(normalized);
            if (!list) {
                list = [];
                accelToActions.set(normalized, list);
            }
            list.push({action, rawBinding: binding});
        }
    }

    const byAccelerator = new Map<string, ActionRecord[]>();
    const byActionId = new Map<string, ActionConflict[]>();

    for (const [normalized, entries] of accelToActions.entries()) {
        if (entries.length < 2)
            continue;

        const involvedActions = entries.map(e => e.action);
        byAccelerator.set(normalized, involvedActions);

        for (const {action, rawBinding} of entries) {
            const others = involvedActions.filter(a => a.id !== action.id);
            let actionConflicts = byActionId.get(action.id);
            if (!actionConflicts) {
                actionConflicts = [];
                byActionId.set(action.id, actionConflicts);
            }
            actionConflicts.push({
                accelerator: rawBinding,
                normalized,
                conflictingActions: others,
            });
        }
    }

    return {
        byAccelerator,
        byActionId,
        totalConflictingAccelerators: byAccelerator.size,
        totalAffectedActions: byActionId.size,
    };
}
