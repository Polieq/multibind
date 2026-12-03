import GLib from 'gi://GLib?version=2.0';

import {BACKUP_FORMAT, BACKUP_VERSION} from '../dist/core/backupCodec.js';
import {GSettingsBackend} from '../dist/core/gsettingsBackend.js';
import {CAPABILITIES, createActionRecord} from '../dist/core/keybindingModel.js';
import {KeybindingService} from '../dist/core/keybindingService.js';
import {TestSuite, assert, assertDeepEqual, assertEqual} from './testHarness.js';

class MockBackend {
    constructor(entriesByGroup) {
        this._entriesByGroup = entriesByGroup;
        this._listeners = new Set();
        this.writeCalls = 0;
        this.resetCalls = 0;
    }

    readCatalogEntry(entry) {
        return this._entriesByGroup[entry.groupId] ?? {
            available: false,
            actions: [],
            error: `Missing schema: ${entry.schemaId}`,
        };
    }

    writeBindings(action, bindings) {
        this.writeCalls++;
        const group = this._entriesByGroup[action.groupId];
        if (!group)
            throw new Error(`Missing group ${action.groupId}`);
        group.actions = group.actions.map(item =>
            item.id === action.id
                ? createActionRecord({
                    ...item,
                    bindings: [...bindings],
                })
                : item
        );
    }

    resetKey(action) {
        this.resetCalls++;
        const group = this._entriesByGroup[action.groupId];
        if (!group)
            throw new Error(`Missing group ${action.groupId}`);
        group.actions = group.actions.map(item =>
            item.id === action.id
                ? createActionRecord({
                    ...item,
                    bindings: [...item.defaultBindings],
                })
                : item
        );
    }

    watchCatalog(_catalog, onChange) {
        this._listeners.add(onChange);
        return () => {
            this._listeners.delete(onChange);
        };
    }

    triggerChange() {
        for (const listener of [...this._listeners])
            listener();
    }
}

export function buildKeybindingServiceSuite() {
    const suite = new TestSuite('keybindingService');

    suite.test('aggregates stats, filtering, and conflicts from a mock backend', () => {
        const catalog = [
            {groupId: 'wm', title: 'Window Management', description: 'WM', schemaId: 'org.gnome.desktop.wm.keybindings'},
            {groupId: 'custom', title: 'Custom', description: 'Custom', schemaId: 'custom'},
            {groupId: 'missing', title: 'Missing', description: 'Missing', schemaId: 'org.example.missing'},
        ];

        const wmMulti = createActionRecord({
            schemaId: 'org.gnome.desktop.wm.keybindings',
            groupId: 'wm',
            groupTitle: 'Window Management',
            key: 'close',
            title: 'Close window',
            bindings: ['<Alt>F4', '<Super>q'],
            defaultBindings: ['<Alt>F4'],
            capability: CAPABILITIES.MULTI,
        });

        const customSingle = createActionRecord({
            schemaId: 'custom',
            groupId: 'custom',
            groupTitle: 'Custom',
            key: 'binding',
            path: '/custom/0/',
            title: 'Terminal',
            bindings: ['<Super>q'],
            defaultBindings: [],
            capability: CAPABILITIES.SINGLE,
            valueType: 's',
        });

        const backend = new MockBackend({
            wm: {available: true, actions: [wmMulti], error: null},
            custom: {available: true, actions: [customSingle], error: null},
        });

        const service = new KeybindingService(backend, catalog);
        const snapshot = service.loadAll();

        assertEqual(snapshot.stats.totalActions, 2);
        assertEqual(snapshot.stats.multiCapable, 1);
        assertEqual(snapshot.stats.singleOnly, 1);
        assertEqual(snapshot.stats.assignedMultiple, 1);
        assertEqual(snapshot.stats.conflictingAccelerators, 1);
        assertEqual(snapshot.groups[2].available, false);

        assertEqual(service.filterActions({groupId: 'multi-assigned'}).length, 1);
        assertEqual(service.filterActions({groupId: 'conflicts'}).length, 2);
        assertEqual(service.filterActions({query: 'terminal'}).length, 1);
        assertEqual(service.filterActions({query: 'Alt>F4'}).length, 1);
    });

    suite.test('reads live GNOME GSettings schemas safely in read-only mode', () => {
        const service = new KeybindingService(new GSettingsBackend());
        const snapshot = service.loadAll();

        assert(snapshot.stats.totalActions > 0, 'expected at least one discovered GNOME action');
        assert(snapshot.stats.multiCapable > 0, 'expected multi-binding capable GNOME actions');

        const wmGroup = snapshot.groups.find(g => g.groupId === 'wm');
        assert(wmGroup && wmGroup.available && wmGroup.count > 0, 'expected wm.keybindings to be discovered');

        // Verify media-keys excludes custom-keybindings path list
        const badKey = snapshot.actions.find(
            a => a.schemaId === 'org.gnome.settings-daemon.plugins.media-keys' && a.key === 'custom-keybindings'
        );
        assertEqual(badKey, undefined, 'custom-keybindings path list must not be treated as a shortcut action');
    });

    suite.test('rejects writeBindings and resetKey on non-multi actions in GSettingsBackend', () => {
        const backend = new GSettingsBackend();

        const staticAction = createActionRecord({
            schemaId: 'org.gnome.settings-daemon.plugins.media-keys',
            groupId: 'media-keys',
            groupTitle: 'Media & System Keys',
            key: 'volume-up-static',
            bindings: ['XF86AudioRaiseVolume'],
            defaultBindings: ['XF86AudioRaiseVolume'],
            capability: CAPABILITIES.STATIC_READONLY,
            valueType: 'as',
        });

        const singleAction = createActionRecord({
            schemaId: 'org.gnome.mutter',
            groupId: 'mutter-single',
            groupTitle: 'Mutter Single-Key Bindings',
            key: 'overlay-key',
            bindings: ['Super_L'],
            defaultBindings: ['Super_L'],
            capability: CAPABILITIES.SINGLE,
            valueType: 's',
        });

        let staticWriteError = '';
        try {
            backend.writeBindings(staticAction, ['<Super>v']);
        } catch (err) {
            staticWriteError = err.message;
        }
        assert(
            staticWriteError.includes('not a writable multi-binding'),
            `expected writeBindings guard error, got: ${staticWriteError}`
        );

        let singleResetError = '';
        try {
            backend.resetKey(singleAction);
        } catch (err) {
            singleResetError = err.message;
        }
        assert(
            singleResetError.includes('not a writable multi-binding'),
            `expected resetKey guard error, got: ${singleResetError}`
        );

        const dispose = backend.watchCatalog([], () => {});
        assertEqual(typeof dispose, 'function', 'expected watchCatalog to return a dispose function');
        dispose();
    });

    suite.test('adds, removes, and resets multi bindings safely while guarding invalid mutations', () => {
        const catalog = [
            {groupId: 'wm', title: 'Window Management', description: 'WM', schemaId: 'org.gnome.desktop.wm.keybindings'},
            {groupId: 'custom', title: 'Custom', description: 'Custom', schemaId: 'custom'},
            {groupId: 'media', title: 'Media', description: 'Media', schemaId: 'media'},
        ];

        const wmClose = createActionRecord({
            schemaId: 'org.gnome.desktop.wm.keybindings',
            groupId: 'wm',
            groupTitle: 'Window Management',
            key: 'close',
            title: 'Close window',
            bindings: ['<Alt>F4'],
            defaultBindings: ['<Alt>F4'],
            capability: CAPABILITIES.MULTI,
            valueType: 'as',
        });

        const customSingle = createActionRecord({
            schemaId: 'custom',
            groupId: 'custom',
            groupTitle: 'Custom',
            key: 'binding',
            path: '/custom/0/',
            title: 'Terminal',
            bindings: ['<Super>t'],
            defaultBindings: [],
            capability: CAPABILITIES.SINGLE,
            valueType: 's',
        });

        const staticKey = createActionRecord({
            schemaId: 'media',
            groupId: 'media',
            groupTitle: 'Media',
            key: 'volume-up-static',
            title: 'Volume Up',
            bindings: ['XF86AudioRaiseVolume'],
            defaultBindings: ['XF86AudioRaiseVolume'],
            capability: CAPABILITIES.STATIC_READONLY,
            valueType: 'as',
        });

        const backend = new MockBackend({
            wm: {available: true, actions: [wmClose], error: null},
            custom: {available: true, actions: [customSingle], error: null},
            media: {available: true, actions: [staticKey], error: null},
        });

        const service = new KeybindingService(backend, catalog);
        service.loadAll();

        // Add alternative binding without overwriting existing
        const added = service.addBinding(wmClose.id, '<Control>q');
        assertEqual(added.ok, true);
        assertEqual(service.getActionById(wmClose.id).bindings.length, 2);
        assertEqual(service.getActionById(wmClose.id).bindings[0], '<Alt>F4');
        assertEqual(service.getActionById(wmClose.id).bindings[1], '<Control>q');
        assertEqual(added.snapshot.stats.assignedMultiple, 1);

        // Reject modifier-alias duplicate (<Ctrl>Q === <Control>q)
        const dup = service.addBinding(wmClose.id, '<Ctrl>Q');
        assertEqual(dup.ok, false);
        assertEqual(dup.reason, 'duplicate');
        assertEqual(backend.writeCalls, 1);

        // Reject invalid / disabled accelerators
        const emptyRes = service.addBinding(wmClose.id, 'disabled');
        assertEqual(emptyRes.ok, false);
        assertEqual(emptyRes.reason, 'invalid-accelerator');

        // Reject non-writable and unknown actions
        assertEqual(service.addBinding(customSingle.id, '<Super>x').reason, 'not-writable');
        assertEqual(service.addBinding(staticKey.id, '<Super>x').reason, 'not-writable');
        assertEqual(service.addBinding('unknown:key', '<Super>x').reason, 'not-found');
        assertEqual(service.resetAction(customSingle.id).reason, 'not-writable');
        assertEqual(backend.writeCalls, 1);
        assertEqual(backend.resetCalls, 0);

        // Remove individual bindings down to empty array []
        const rem1 = service.removeBinding(wmClose.id, '<Ctrl>q');
        assertEqual(rem1.ok, true);
        assertEqual(service.getActionById(wmClose.id).bindings.length, 1);

        const rem2 = service.removeBinding(wmClose.id, '<Alt>F4');
        assertEqual(rem2.ok, true);
        assertEqual(service.getActionById(wmClose.id).bindings.length, 0);
        assertEqual(service.getActionById(wmClose.id).isModified, true);

        // Reset back to schema default
        const resetRes = service.resetAction(wmClose.id);
        assertEqual(resetRes.ok, true);
        assertEqual(service.getActionById(wmClose.id).bindings.length, 1);
        assertEqual(service.getActionById(wmClose.id).bindings[0], '<Alt>F4');
        assertEqual(service.getActionById(wmClose.id).isModified, false);
    });

    suite.test('watch reloads snapshot on backend change and stops after dispose', () => {
        const catalog = [
            {groupId: 'wm', title: 'Window Management', description: 'WM', schemaId: 'org.gnome.desktop.wm.keybindings'},
        ];
        const wmClose = createActionRecord({
            schemaId: 'org.gnome.desktop.wm.keybindings',
            groupId: 'wm',
            groupTitle: 'Window Management',
            key: 'close',
            bindings: ['<Alt>F4'],
            defaultBindings: ['<Alt>F4'],
            capability: CAPABILITIES.MULTI,
            valueType: 'as',
        });
        const backend = new MockBackend({
            wm: {available: true, actions: [wmClose], error: null},
        });
        const service = new KeybindingService(backend, catalog);
        service.loadAll();

        let notifications = 0;
        let lastCount = 0;
        const dispose = service.watch(snapshot => {
            notifications++;
            lastCount = snapshot.actions[0].bindings.length;
        });

        backend.writeBindings(wmClose, ['<Alt>F4', '<Super>q']);
        backend.triggerChange();
        assertEqual(notifications, 1);
        assertEqual(lastCount, 2);

        dispose();
        backend.triggerChange();
        assertEqual(notifications, 1, 'watch callback must not fire after dispose');
    });

    suite.test('finds conflicts for an accelerator and reassigns only writable multi actions', () => {
        const catalog = [
            {groupId: 'wm', title: 'Window Management', description: 'WM', schemaId: 'org.gnome.desktop.wm.keybindings'},
            {groupId: 'media', title: 'Media', description: 'Media', schemaId: 'media'},
        ];

        const wmClose = createActionRecord({
            schemaId: 'org.gnome.desktop.wm.keybindings',
            groupId: 'wm',
            groupTitle: 'Window Management',
            key: 'close',
            title: 'Close window',
            bindings: ['<Alt>F4'],
            defaultBindings: ['<Alt>F4'],
            capability: CAPABILITIES.MULTI,
            valueType: 'as',
        });

        const wmMin = createActionRecord({
            schemaId: 'org.gnome.desktop.wm.keybindings',
            groupId: 'wm',
            groupTitle: 'Window Management',
            key: 'minimize',
            title: 'Minimize window',
            bindings: ['<Control>q', '<Super>h'],
            defaultBindings: ['<Super>h'],
            capability: CAPABILITIES.MULTI,
            valueType: 'as',
        });

        const staticKey = createActionRecord({
            schemaId: 'media',
            groupId: 'media',
            groupTitle: 'Media',
            key: 'volume-up-static',
            title: 'Volume Up',
            bindings: ['<Ctrl>Q'],
            defaultBindings: ['<Ctrl>Q'],
            capability: CAPABILITIES.STATIC_READONLY,
            valueType: 'as',
        });

        const backend = new MockBackend({
            wm: {available: true, actions: [wmClose, wmMin], error: null},
            media: {available: true, actions: [staticKey], error: null},
        });
        const service = new KeybindingService(backend, catalog);
        service.loadAll();

        // Preview conflicts using modifier alias
        const conflicts = service.findConflictsForAccelerator('<Ctrl>q', wmClose.id);
        assertEqual(conflicts.length, 2);

        // Exclude wmMin -> only staticKey remains
        const excludingMin = service.findConflictsForAccelerator('<Ctrl>q', wmMin.id);
        assertEqual(excludingMin.length, 1);
        assertEqual(excludingMin[0].id, staticKey.id);

        // Reassign <Ctrl>q to wmClose: removes from wmMin, adds to wmClose, leaves staticKey untouched
        const reassigned = service.reassignBinding(wmClose.id, '<Ctrl>q');
        assertEqual(reassigned.ok, true);
        assertDeepEqual(service.getActionById(wmMin.id).bindings, ['<Super>h']);
        assertDeepEqual(service.getActionById(wmClose.id).bindings, ['<Alt>F4', '<Ctrl>q']);
        assertDeepEqual(service.getActionById(staticKey.id).bindings, ['<Ctrl>Q']);
        assertEqual(backend.writeCalls, 2);

        // Reject duplicate reassignment on target
        const dupRes = service.reassignBinding(wmClose.id, '<Control>Q');
        assertEqual(dupRes.ok, false);
        assertEqual(dupRes.reason, 'duplicate');
    });

    suite.test('plans backup imports read-only and applies only changed writable multi actions', () => {
        const catalog = [
            {groupId: 'wm', title: 'Window Management', description: 'WM', schemaId: 'org.gnome.desktop.wm.keybindings'},
            {groupId: 'media', title: 'Media', description: 'Media', schemaId: 'media'},
        ];

        const wmClose = createActionRecord({
            schemaId: 'org.gnome.desktop.wm.keybindings',
            groupId: 'wm',
            groupTitle: 'Window Management',
            key: 'close',
            bindings: ['<Alt>F4'],
            defaultBindings: ['<Alt>F4'],
            capability: CAPABILITIES.MULTI,
            valueType: 'as',
        });

        const wmMin = createActionRecord({
            schemaId: 'org.gnome.desktop.wm.keybindings',
            groupId: 'wm',
            groupTitle: 'Window Management',
            key: 'minimize',
            bindings: ['<Control>h'],
            defaultBindings: ['<Super>h'],
            capability: CAPABILITIES.MULTI,
            valueType: 'as',
        });

        const staticKey = createActionRecord({
            schemaId: 'media',
            groupId: 'media',
            groupTitle: 'Media',
            key: 'volume-up-static',
            bindings: ['XF86AudioRaiseVolume'],
            defaultBindings: ['XF86AudioRaiseVolume'],
            capability: CAPABILITIES.STATIC_READONLY,
            valueType: 'as',
        });

        const backend = new MockBackend({
            wm: {available: true, actions: [wmClose, wmMin], error: null},
            media: {available: true, actions: [staticKey], error: null},
        });
        const service = new KeybindingService(backend, catalog);
        service.loadAll();

        const backup = {
            format: BACKUP_FORMAT,
            version: BACKUP_VERSION,
            exportedAt: '2026-12-04T00:00:00.000Z',
            entries: [
                {schemaId: 'org.gnome.desktop.wm.keybindings', key: 'close', bindings: ['<Alt>F4', '<Super>q']},
                {schemaId: 'org.gnome.desktop.wm.keybindings', key: 'minimize', bindings: ['<Ctrl>H']},
                {schemaId: 'media', key: 'volume-up-static', bindings: ['<Super>v']},
                {schemaId: 'org.example.missing', key: 'foo', bindings: ['<Super>z']},
            ],
        };

        // Dry-run plan must never mutate backend
        const plan = service.planBackupImport(backup);
        assertEqual(backend.writeCalls, 0);
        assertEqual(plan.changes.length, 1);
        assertEqual(plan.changes[0].action.id, wmClose.id);
        assertEqual(plan.unchanged.length, 1);
        assertEqual(plan.unchanged[0].id, wmMin.id);
        assertEqual(plan.skipped.length, 2);
        assertEqual(plan.skipped[0].reason, 'not-writable');
        assertEqual(plan.skipped[1].reason, 'not-found');

        // Apply import writes only changed writable action
        const result = service.applyBackupImport(backup);
        assertEqual(result.ok, true);
        assertEqual(result.applied, 1);
        assertEqual(result.unchanged, 1);
        assertEqual(result.skipped, 2);
        assertEqual(result.errors.length, 0);
        assertEqual(backend.writeCalls, 1);
        assertDeepEqual(service.getActionById(wmClose.id).bindings, ['<Alt>F4', '<Super>q']);
        assertDeepEqual(service.getActionById(staticKey.id).bindings, ['XF86AudioRaiseVolume']);
    });

    suite.test('keeps precomputed search index fresh across mutations and filters 250+ actions fast', () => {
        const catalog = [
            {groupId: 'wm', title: 'WM', description: '', schemaId: 'org.gnome.desktop.wm.keybindings'},
        ];

        const actions = [];
        for (let i = 0; i < 250; i++) {
            actions.push(
                createActionRecord({
                    schemaId: 'org.gnome.desktop.wm.keybindings',
                    groupId: 'wm',
                    groupTitle: 'WM',
                    key: `action-${i}`,
                    title: `Window Action ${i}`,
                    description: `Description for synthetic action ${i}`,
                    bindings: [`<Super>F${(i % 12) + 1}`],
                    defaultBindings: [`<Super>F${(i % 12) + 1}`],
                    capability: CAPABILITIES.MULTI,
                    valueType: 'as',
                })
            );
        }

        const backend = new MockBackend({
            wm: {available: true, actions, error: null},
        });
        const service = new KeybindingService(backend, catalog);
        service.loadAll();

        // Initially no action has <Ctrl><Alt>F12
        assertEqual(service.filterActions({query: '<Ctrl><Alt>F12'}).length, 0);

        // Adding a binding must immediately update the search index
        const targetId = actions[0].id;
        const added = service.addBinding(targetId, '<Ctrl><Alt>F12');
        assertEqual(added.ok, true);
        const foundAfterAdd = service.filterActions({query: 'ctrl><alt>f12'});
        assertEqual(foundAfterAdd.length, 1);
        assertEqual(foundAfterAdd[0].id, targetId);

        // Removing the binding must immediately remove it from search results
        const removed = service.removeBinding(targetId, '<Ctrl><Alt>F12');
        assertEqual(removed.ok, true);
        assertEqual(service.filterActions({query: '<Ctrl><Alt>F12'}).length, 0);

        // Resetting must keep default bindings searchable
        service.addBinding(targetId, '<Shift><Super>k');
        assertEqual(service.filterActions({query: '<Shift><Super>k'}).length, 1);
        const reset = service.resetAction(targetId);
        assertEqual(reset.ok, true);
        assertEqual(service.filterActions({query: '<Shift><Super>k'}).length, 0);

        // Regression guard: 200 filter passes over 250 actions should complete well under 100ms
        const queries = ['window', 'action-199', 'super>f1', 'synthetic', 'nomatch', ''];
        const startUs = GLib.get_monotonic_time();
        for (let i = 0; i < 200; i++)
            service.filterActions({query: queries[i % queries.length]});
        const elapsedMs = (GLib.get_monotonic_time() - startUs) / 1000;
        assert(
            elapsedMs < 100,
            `Expected 200 filterActions calls over 250 actions to finish in <100ms, took ${elapsedMs.toFixed(2)}ms`
        );
    });

    return suite;
}
