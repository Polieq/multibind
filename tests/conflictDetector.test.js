import {detectConflicts} from '../dist/core/conflictDetector.js';
import {CAPABILITIES, createActionRecord} from '../dist/core/keybindingModel.js';
import {TestSuite, assert, assertEqual} from './testHarness.js';

function makeAction(schemaId, key, bindings, capability = CAPABILITIES.MULTI) {
    return createActionRecord({
        schemaId,
        groupId: 'test',
        groupTitle: 'Test',
        key,
        bindings,
        defaultBindings: bindings,
        capability,
    });
}

export function buildConflictDetectorSuite() {
    const suite = new TestSuite('conflictDetector');

    suite.test('reports zero conflicts when all bindings are unique', () => {
        const actions = [
            makeAction('org.gnome.desktop.wm.keybindings', 'close', ['<Alt>F4']),
            makeAction('org.gnome.mutter.keybindings', 'switch-monitor', ['<Super>p', 'XF86Display']),
        ];

        const result = detectConflicts(actions);
        assertEqual(result.totalConflictingAccelerators, 0);
        assertEqual(result.totalAffectedActions, 0);
    });

    suite.test('detects cross-schema conflicts regardless of modifier order', () => {
        const a1 = makeAction('org.gnome.desktop.wm.keybindings', 'close', ['<Super><Shift>Q']);
        const a2 = makeAction('org.gnome.shell.keybindings', 'toggle-overview', ['<Shift><Super>q']);

        const result = detectConflicts([a1, a2]);
        assertEqual(result.totalConflictingAccelerators, 1);
        assertEqual(result.totalAffectedActions, 2);
        assert(result.byActionId.has(a1.id), 'expected conflict entry for a1');
        assert(result.byActionId.has(a2.id), 'expected conflict entry for a2');
        assertEqual(result.byActionId.get(a1.id)[0].conflictingActions[0].id, a2.id);
    });

    suite.test('does not flag duplicate bindings within the same action as a cross-action conflict', () => {
        const a1 = makeAction('org.gnome.desktop.wm.keybindings', 'close', ['<Alt>F4', '<Alt>F4']);
        const result = detectConflicts([a1]);
        assertEqual(result.totalConflictingAccelerators, 0);
        assertEqual(result.totalAffectedActions, 0);
    });

    suite.test('detects conflicts involving static-readonly and single-binding actions', () => {
        const editable = makeAction('org.gnome.desktop.wm.keybindings', 'maximize', ['XF86Display'], CAPABILITIES.MULTI);
        const hardware = makeAction('org.gnome.settings-daemon.plugins.media-keys', 'display-static', ['XF86Display'], CAPABILITIES.STATIC_READONLY);

        const result = detectConflicts([editable, hardware]);
        assertEqual(result.totalConflictingAccelerators, 1);
        assertEqual(result.totalAffectedActions, 2);
    });

    return suite;
}
