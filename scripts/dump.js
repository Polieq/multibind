import system from 'system';

import {APP_ID, APP_NAME, APP_VERSION} from '../dist/config.js';
import {GSettingsBackend} from '../dist/core/gsettingsBackend.js';
import {KeybindingService} from '../dist/core/keybindingService.js';

const service = new KeybindingService(new GSettingsBackend());
const {groups, actions, conflicts, stats} = service.loadAll();

print(`${APP_NAME} ${APP_VERSION} (${APP_ID}) — Read-Only GSettings Discovery\n`);
print('Discovered Schema Groups:');
for (const group of groups) {
    const status = group.available ? `${group.count} actions` : `unavailable (${group.error})`;
    print(`  - ${group.title} [${group.schemaId}]: ${status}`);
}

print('\nSummary:');
print(`  Total discovered actions:        ${stats.totalActions}`);
print(`  Multi-binding capable (as):      ${stats.multiCapable}`);
print(`  Custom commands:                 ${stats.customCommands}`);
print(`  Static hardware bindings:        ${stats.staticReadonly}`);
print(`  Single-binding only (s):         ${stats.singleOnly}`);
print(`  Actions with 2+ bindings now:    ${stats.assignedMultiple}`);
print(`  Conflicting accelerators:        ${stats.conflictingAccelerators}`);

const multiAssigned = actions.filter(a => a.bindings.length > 1);
if (multiAssigned.length > 0) {
    print('\nActions Currently Assigned Multiple Bindings:');
    for (const action of multiAssigned.slice(0, 15)) {
        const label = action.path
            ? `${action.title} (${action.command ?? action.path})`
            : `${action.schemaId}:${action.key}`;
        print(`  - ${label} -> [${action.bindings.join(', ')}]`);
    }
    if (multiAssigned.length > 15)
        print(`  ... and ${multiAssigned.length - 15} more`);
}

if (conflicts.totalConflictingAccelerators > 0) {
    print('\nDetected Conflicts:');
    for (const [accel, list] of conflicts.byAccelerator.entries()) {
        const labels = list
            .map(a => (a.path ? `${a.title} (${a.command ?? a.path})` : `${a.schemaId}:${a.key}`))
            .join(' vs ');
        print(`  - ${accel}: ${labels}`);
    }
}

system.exit(0);
