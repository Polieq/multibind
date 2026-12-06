import GLib from 'gi://GLib?version=2.0';

import {BACKUP_FORMAT, BACKUP_VERSION, parseBackup} from '../dist/core/backupCodec.js';
import {GSettingsBackend} from '../dist/core/gsettingsBackend.js';
import {CAPABILITIES, createActionRecord} from '../dist/core/keybindingModel.js';
import {
    KeybindingService,
    analyzeBackupImportRisks,
    computeBindingDiff,
    isCustomActionComplete,
    isRiskyBareBinding,
} from '../dist/core/keybindingService.js';
import {SCHEMA_CATALOG} from '../dist/core/schemaCatalog.js';
import {TestSuite, assert, assertDeepEqual, assertEqual} from './testHarness.js';

const MEDIA_KEYS_SCHEMA_ID = 'org.gnome.settings-daemon.plugins.media-keys';
const CUSTOM_SCHEMA_ID = 'org.gnome.settings-daemon.plugins.media-keys.custom-keybinding';
const CUSTOM_PATH_PREFIX = '/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/';

function createInMemoryCustomService() {
    const store = new Map();
    const ensure = (schemaId, path) => {
        const key = `${schemaId}::${path ?? ''}`;
        if (!store.has(key)) {
            store.set(
                key,
                schemaId === MEDIA_KEYS_SCHEMA_ID
                    ? {'custom-keybindings': []}
                    : {name: '', command: '', binding: ''}
            );
        }
        return store.get(key);
    };
    const schemaSource = {
        lookup(schemaId) {
            if (schemaId !== MEDIA_KEYS_SCHEMA_ID && schemaId !== CUSTOM_SCHEMA_ID)
                return null;
            const keys =
                schemaId === MEDIA_KEYS_SCHEMA_ID
                    ? ['custom-keybindings']
                    : ['name', 'command', 'binding'];
            return {
                get_id: () => schemaId,
                list_keys: () => [...keys],
                has_key: k => keys.includes(k),
            };
        },
    };
    const settingsFactory = (schema, path) => {
        const schemaId = schema.get_id();
        const normPath = path ?? null;
        return {
            get_strv: k => [...(ensure(schemaId, normPath)[k] ?? [])],
            set_strv: (k, v) => {
                ensure(schemaId, normPath)[k] = [...v];
                return true;
            },
            get_string: k => ensure(schemaId, normPath)[k] ?? '',
            set_string: (k, v) => {
                ensure(schemaId, normPath)[k] = v;
                return true;
            },
            reset: k => {
                ensure(schemaId, normPath)[k] = schemaId === MEDIA_KEYS_SCHEMA_ID ? [] : '';
            },
            connect: () => 1,
            disconnect: () => {},
        };
    };
    const backend = new GSettingsBackend(schemaSource, settingsFactory);
    const service = new KeybindingService(
        backend,
        SCHEMA_CATALOG.filter(entry => entry.groupId === 'custom')
    );
    return {backend, service};
}

class MockBackend {
    constructor(entriesByGroup) {
        this._entriesByGroup = entriesByGroup;
        this._listeners = new Set();
        this.writeCalls = 0;
        this.resetCalls = 0;
        this.createCalls = 0;
        this.updateCalls = 0;
        this.deleteCalls = 0;
    }

    _allocateCustomPaths(count) {
        const group = this._entriesByGroup.custom;
        const used = new Set();
        if (group) {
            for (const item of group.actions) {
                for (const p of item.customPaths)
                    used.add(p);
                if (item.path)
                    used.add(item.path);
            }
        }
        const allocated = [];
        let index = 0;
        while (allocated.length < count) {
            const candidate = `${CUSTOM_PATH_PREFIX}custom${index}/`;
            index++;
            if (!used.has(candidate)) {
                used.add(candidate);
                allocated.push(candidate);
            }
        }
        return allocated;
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
        const targetCount = Math.max(1, bindings.length);
        group.actions = group.actions.map(item => {
            if (item.id !== action.id)
                return item;
            if (item.capability === CAPABILITIES.CUSTOM_MULTI) {
                const name = (item.customName ?? '').trim();
                const cmd = (item.command ?? '').trim();
                if (bindings.length > 1 && (name === '' || cmd === '')) {
                    throw new Error(
                        `Incomplete custom command "${item.id}" cannot have multiple bindings`
                    );
                }
                const existing = item.customPaths.length > 0
                    ? [...item.customPaths]
                    : (item.path ? [item.path] : []);
                let nextPaths;
                if (existing.length >= targetCount) {
                    nextPaths = existing.slice(0, targetCount);
                } else {
                    const extra = this._allocateCustomPaths(targetCount - existing.length);
                    nextPaths = [...existing, ...extra];
                }
                return createActionRecord({
                    ...item,
                    path: nextPaths[0] ?? item.path,
                    customPaths: nextPaths,
                    bindings: [...bindings],
                });
            }
            return createActionRecord({
                ...item,
                bindings: [...bindings],
            });
        });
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

    createCustomCommand(name, command, bindings) {
        this.createCalls++;
        const trimmedName = name.trim();
        const trimmedCommand = command.trim();
        if (trimmedName === '' || trimmedCommand === '')
            throw new Error('Custom command name and command must be non-empty');

        if (!this._entriesByGroup.custom) {
            this._entriesByGroup.custom = {
                available: true,
                actions: [],
                error: null,
            };
        }
        const group = this._entriesByGroup.custom;
        const pathCount = Math.max(1, bindings.length);
        const allocatedPaths = this._allocateCustomPaths(pathCount);
        const record = createActionRecord({
            schemaId: CUSTOM_SCHEMA_ID,
            groupId: 'custom',
            groupTitle: 'Custom Shortcuts',
            key: 'binding',
            path: allocatedPaths[0],
            customPaths: allocatedPaths,
            customName: trimmedName,
            title: trimmedName,
            description: `Command: ${trimmedCommand}`,
            bindings: [...bindings],
            defaultBindings: [],
            capability: CAPABILITIES.CUSTOM_MULTI,
            valueType: 's',
            command: trimmedCommand,
        });
        group.actions = [...group.actions, record];
        return allocatedPaths[0];
    }

    updateCustomCommand(action, name, command) {
        this.updateCalls++;
        const trimmedName = name.trim();
        const trimmedCommand = command.trim();
        if (trimmedName === '' || trimmedCommand === '')
            throw new Error('Custom command name and command must be non-empty');

        const group = this._entriesByGroup[action.groupId];
        if (!group)
            throw new Error(`Missing group ${action.groupId}`);
        const idx = group.actions.findIndex(item => item.id === action.id);
        if (idx === -1)
            throw new Error(`Action not found: ${action.id}`);

        const current = group.actions[idx];
        const updated = createActionRecord({
            ...current,
            customName: trimmedName,
            title: trimmedName,
            command: trimmedCommand,
            description: `Command: ${trimmedCommand}`,
        });
        group.actions = group.actions.map((item, i) => (i === idx ? updated : item));
    }

    deleteCustomCommand(action) {
        this.deleteCalls++;
        const group = this._entriesByGroup[action.groupId];
        if (!group)
            throw new Error(`Missing group ${action.groupId}`);
        const exists = group.actions.some(item => item.id === action.id);
        if (!exists)
            throw new Error(`Action not found: ${action.id}`);
        group.actions = group.actions.filter(item => item.id !== action.id);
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
            {groupId: 'mutter-single', title: 'Mutter Single', description: 'Single', schemaId: 'org.gnome.mutter'},
            {groupId: 'custom', title: 'Custom', description: 'Custom', schemaId: CUSTOM_SCHEMA_ID},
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

        const mutterSingle = createActionRecord({
            schemaId: 'org.gnome.mutter',
            groupId: 'mutter-single',
            groupTitle: 'Mutter Single',
            key: 'overlay-key',
            title: 'Overlay key',
            bindings: ['Super_L'],
            defaultBindings: ['Super_L'],
            capability: CAPABILITIES.SINGLE,
            valueType: 's',
        });

        const customMulti = createActionRecord({
            schemaId: CUSTOM_SCHEMA_ID,
            groupId: 'custom',
            groupTitle: 'Custom',
            key: 'binding',
            path: `${CUSTOM_PATH_PREFIX}custom0/`,
            customPaths: [`${CUSTOM_PATH_PREFIX}custom0/`],
            customName: 'Terminal',
            title: 'Terminal',
            command: 'ptyxis',
            bindings: ['<Super>q'],
            defaultBindings: [],
            capability: CAPABILITIES.CUSTOM_MULTI,
            valueType: 's',
        });

        const backend = new MockBackend({
            wm: {available: true, actions: [wmMulti], error: null},
            'mutter-single': {available: true, actions: [mutterSingle], error: null},
            custom: {available: true, actions: [customMulti], error: null},
        });

        const service = new KeybindingService(backend, catalog);
        const snapshot = service.loadAll();

        assertEqual(snapshot.stats.totalActions, 3);
        assertEqual(snapshot.stats.multiCapable, 1);
        assertEqual(snapshot.stats.customCommands, 1);
        assertEqual(snapshot.stats.singleOnly, 1);
        assertEqual(snapshot.stats.assignedMultiple, 1);
        assertEqual(snapshot.stats.conflictingAccelerators, 1);
        assertEqual(snapshot.groups[3].available, false);

        assertEqual(service.filterActions({groupId: 'multi-assigned'}).length, 1);
        assertEqual(service.filterActions({groupId: 'conflicts'}).length, 2);
        assertEqual(service.filterActions({query: 'terminal'}).length, 1);
        assertEqual(service.filterActions({query: 'ptyxis'}).length, 1);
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
            {groupId: 'mutter-single', title: 'Mutter Single', description: 'Single', schemaId: 'org.gnome.mutter'},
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

        const mutterSingle = createActionRecord({
            schemaId: 'org.gnome.mutter',
            groupId: 'mutter-single',
            groupTitle: 'Mutter Single',
            key: 'overlay-key',
            title: 'Overlay key',
            bindings: ['Super_L'],
            defaultBindings: ['Super_L'],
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
            'mutter-single': {available: true, actions: [mutterSingle], error: null},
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
        assertEqual(service.addBinding(mutterSingle.id, '<Super>x').reason, 'not-writable');
        assertEqual(service.addBinding(staticKey.id, '<Super>x').reason, 'not-writable');
        assertEqual(service.addBinding('unknown:key', '<Super>x').reason, 'not-found');
        assertEqual(service.resetAction(mutterSingle.id).reason, 'not-writable');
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
            customCommands: [],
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
        const result = service.applyBackupImport(plan);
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

    suite.test('creates custom commands with validation, duplicate detection, and stats tracking', () => {
        const catalog = [
            {groupId: 'custom', title: 'Custom Shortcuts', description: 'Custom', schemaId: CUSTOM_SCHEMA_ID},
        ];
        const backend = new MockBackend({
            custom: {available: true, actions: [], error: null},
        });
        const service = new KeybindingService(backend, catalog);
        service.loadAll();

        const created = service.createCustomCommand('Terminal', 'ptyxis', ['<Super>t']);
        assertEqual(created.ok, true);
        assertEqual(created.error, null);
        assertEqual(created.snapshot.stats.customCommands, 1);
        assertEqual(created.snapshot.actions.length, 1);
        assertEqual(created.snapshot.actions[0].customName, 'Terminal');
        assertEqual(created.snapshot.actions[0].command, 'ptyxis');
        assertDeepEqual([...created.snapshot.actions[0].bindings], ['<Super>t']);
        assertEqual(service.filterActions({query: 'ptyxis'}).length, 1);

        // Blank name / command rejected with invalid-input
        const blankName = service.createCustomCommand('   ', 'nautilus', ['<Super>e']);
        assertEqual(blankName.ok, false);
        assertEqual(blankName.reason, 'invalid-input');

        const blankCmd = service.createCustomCommand('Files', '', ['<Super>e']);
        assertEqual(blankCmd.ok, false);
        assertEqual(blankCmd.reason, 'invalid-input');

        // Duplicate (name, command) rejected with duplicate (trimmed comparison)
        const dupCmd = service.createCustomCommand(' Terminal ', ' ptyxis ', ['<Super>y']);
        assertEqual(dupCmd.ok, false);
        assertEqual(dupCmd.reason, 'duplicate');

        // Same name with different command is allowed
        const sameNameDiffCmd = service.createCustomCommand('Terminal', 'gnome-terminal', []);
        assertEqual(sameNameDiffCmd.ok, true);
        assertEqual(sameNameDiffCmd.snapshot.stats.customCommands, 2);

        // Invalid accelerator rejected with invalid-accelerator
        const badAccel = service.createCustomCommand('Editor', 'gedit', ['disabled']);
        assertEqual(badAccel.ok, false);
        assertEqual(badAccel.reason, 'invalid-accelerator');

        const partialBadAccel = service.createCustomCommand('Editor', 'gedit', ['<Super>e', '   ']);
        assertEqual(partialBadAccel.ok, false);
        assertEqual(partialBadAccel.reason, 'invalid-accelerator');
        assertEqual(backend.createCalls, 2);
    });

    suite.test('createCustomCommand with reassignConflicts strips writable multi and custom-multi conflicts only', () => {
        const catalog = [
            {groupId: 'wm', title: 'WM', description: 'WM', schemaId: 'org.gnome.desktop.wm.keybindings'},
            {groupId: 'mutter-single', title: 'Single', description: 'Single', schemaId: 'org.gnome.mutter'},
            {groupId: 'media', title: 'Media', description: 'Media', schemaId: 'media'},
            {groupId: 'custom', title: 'Custom', description: 'Custom', schemaId: CUSTOM_SCHEMA_ID},
        ];

        const wmClose = createActionRecord({
            schemaId: 'org.gnome.desktop.wm.keybindings',
            groupId: 'wm',
            groupTitle: 'WM',
            key: 'close',
            title: 'Close window',
            bindings: ['<Alt>F4', '<Super>q'],
            defaultBindings: ['<Alt>F4'],
            capability: CAPABILITIES.MULTI,
            valueType: 'as',
        });
        const existingCustom = createActionRecord({
            schemaId: CUSTOM_SCHEMA_ID,
            groupId: 'custom',
            groupTitle: 'Custom',
            key: 'binding',
            path: `${CUSTOM_PATH_PREFIX}custom0/`,
            customPaths: [`${CUSTOM_PATH_PREFIX}custom0/`],
            customName: 'Old App',
            title: 'Old App',
            command: 'old-app',
            bindings: ['<Alt>F4'],
            capability: CAPABILITIES.CUSTOM_MULTI,
            valueType: 's',
        });
        const staticKey = createActionRecord({
            schemaId: 'media',
            groupId: 'media',
            groupTitle: 'Media',
            key: 'close-static',
            title: 'Static Close',
            bindings: ['<Alt>F4'],
            defaultBindings: ['<Alt>F4'],
            capability: CAPABILITIES.STATIC_READONLY,
            valueType: 'as',
        });
        const singleKey = createActionRecord({
            schemaId: 'org.gnome.mutter',
            groupId: 'mutter-single',
            groupTitle: 'Single',
            key: 'overlay-key',
            title: 'Overlay',
            bindings: ['<Alt>F4'],
            defaultBindings: ['<Alt>F4'],
            capability: CAPABILITIES.SINGLE,
            valueType: 's',
        });

        const backend = new MockBackend({
            wm: {available: true, actions: [wmClose], error: null},
            'mutter-single': {available: true, actions: [singleKey], error: null},
            media: {available: true, actions: [staticKey], error: null},
            custom: {available: true, actions: [existingCustom], error: null},
        });
        const service = new KeybindingService(backend, catalog);
        service.loadAll();

        const res = service.createCustomCommand('Launcher', 'rofi', ['<Alt>F4'], {
            reassignConflicts: true,
        });
        assertEqual(res.ok, true);
        assertDeepEqual([...service.getActionById(wmClose.id).bindings], ['<Super>q']);
        assertDeepEqual([...service.getActionById(existingCustom.id).bindings], []);
        assertDeepEqual([...service.getActionById(staticKey.id).bindings], ['<Alt>F4']);
        assertDeepEqual([...service.getActionById(singleKey.id).bindings], ['<Alt>F4']);

        const launcher = res.snapshot.actions.find(a => a.customName === 'Launcher');
        assert(Boolean(launcher), 'expected Launcher custom command to exist');
        assertDeepEqual([...launcher.bindings], ['<Alt>F4']);

        // Multi-binding initialBindings with reassignConflicts strips all matching bindings from one action
        const multiTarget = createActionRecord({
            schemaId: 'org.gnome.desktop.wm.keybindings',
            groupId: 'wm',
            groupTitle: 'WM',
            key: 'minimize',
            title: 'Minimize',
            bindings: ['<Super>h', '<Super>m', '<Super>z'],
            defaultBindings: ['<Super>h'],
            capability: CAPABILITIES.MULTI,
            valueType: 'as',
        });
        backend._entriesByGroup.wm.actions = [...backend._entriesByGroup.wm.actions, multiTarget];
        service.loadAll();

        const multiReassign = service.createCustomCommand(
            'Multi Reassign',
            'multi-cmd',
            ['<Super>h', '<Super>m'],
            {reassignConflicts: true}
        );
        assertEqual(multiReassign.ok, true);
        assertDeepEqual([...service.getActionById(multiTarget.id).bindings], ['<Super>z']);

        // Without reassignConflicts, colliding bindings stay on existing actions and surface as conflicts
        const keepBoth = service.createCustomCommand('Keep Both', 'keep-cmd', ['<Super>q']);
        assertEqual(keepBoth.ok, true);
        assertDeepEqual([...service.getActionById(wmClose.id).bindings], ['<Super>q']);
        assert(keepBoth.snapshot.conflicts.byAccelerator.has('<Super>q'));
    });

    suite.test('adds and removes bindings on custom-multi actions and rejects resetAction', () => {
        const catalog = [
            {groupId: 'custom', title: 'Custom', description: 'Custom', schemaId: CUSTOM_SCHEMA_ID},
        ];
        const terminal = createActionRecord({
            schemaId: CUSTOM_SCHEMA_ID,
            groupId: 'custom',
            groupTitle: 'Custom',
            key: 'binding',
            path: `${CUSTOM_PATH_PREFIX}custom0/`,
            customPaths: [`${CUSTOM_PATH_PREFIX}custom0/`],
            customName: 'Terminal',
            title: 'Terminal',
            command: 'ptyxis',
            bindings: ['<Super>t'],
            capability: CAPABILITIES.CUSTOM_MULTI,
            valueType: 's',
        });
        const backend = new MockBackend({
            custom: {available: true, actions: [terminal], error: null},
        });
        const service = new KeybindingService(backend, catalog);
        service.loadAll();

        const addRes = service.addBinding(terminal.id, '<Ctrl><Alt>t');
        assertEqual(addRes.ok, true);
        assertDeepEqual([...service.getActionById(terminal.id).bindings], ['<Super>t', '<Ctrl><Alt>t']);
        assertEqual(addRes.snapshot.stats.assignedMultiple, 1);

        // Removing bindings down to [] leaves custom command intact with bindings: []
        const rem1 = service.removeBinding(terminal.id, '<Super>t');
        assertEqual(rem1.ok, true);
        assertDeepEqual([...service.getActionById(terminal.id).bindings], ['<Ctrl><Alt>t']);

        const rem2 = service.removeBinding(terminal.id, '<Control><Alt>T');
        assertEqual(rem2.ok, true);
        assert(Boolean(service.getActionById(terminal.id)), 'custom command must remain after removing last binding');
        assertDeepEqual([...service.getActionById(terminal.id).bindings], []);

        // resetAction rejects custom-multi with not-writable
        const resetRes = service.resetAction(terminal.id);
        assertEqual(resetRes.ok, false);
        assertEqual(resetRes.reason, 'not-writable');
        assertEqual(backend.resetCalls, 0);
    });

    suite.test('enforces incomplete custom command guards while allowing removeBinding, updateCustomCommand, and deleteCustomCommand', () => {
        const catalog = [
            {groupId: 'wm', title: 'WM', description: 'WM', schemaId: 'org.gnome.desktop.wm.keybindings'},
            {groupId: 'custom', title: 'Custom', description: 'Custom', schemaId: CUSTOM_SCHEMA_ID},
        ];
        const wmClose = createActionRecord({
            schemaId: 'org.gnome.desktop.wm.keybindings',
            groupId: 'wm',
            groupTitle: 'WM',
            key: 'close',
            title: 'Close',
            bindings: ['<Alt>F4'],
            defaultBindings: ['<Alt>F4'],
            capability: CAPABILITIES.MULTI,
            valueType: 'as',
        });
        const unnamedCustom = createActionRecord({
            schemaId: CUSTOM_SCHEMA_ID,
            groupId: 'custom',
            groupTitle: 'Custom',
            key: 'binding',
            path: `${CUSTOM_PATH_PREFIX}custom0/`,
            customPaths: [`${CUSTOM_PATH_PREFIX}custom0/`],
            customName: '',
            title: 'custom0',
            command: 'ptyxis',
            bindings: ['<Super>1'],
            capability: CAPABILITIES.CUSTOM_MULTI,
            valueType: 's',
        });
        const noCmdCustom = createActionRecord({
            schemaId: CUSTOM_SCHEMA_ID,
            groupId: 'custom',
            groupTitle: 'Custom',
            key: 'binding',
            path: `${CUSTOM_PATH_PREFIX}custom1/`,
            customPaths: [`${CUSTOM_PATH_PREFIX}custom1/`],
            customName: 'Draft',
            title: 'Draft',
            command: '',
            bindings: ['<Super>2'],
            capability: CAPABILITIES.CUSTOM_MULTI,
            valueType: 's',
        });
        const completeCustom = createActionRecord({
            schemaId: CUSTOM_SCHEMA_ID,
            groupId: 'custom',
            groupTitle: 'Custom',
            key: 'binding',
            path: `${CUSTOM_PATH_PREFIX}custom2/`,
            customPaths: [`${CUSTOM_PATH_PREFIX}custom2/`],
            customName: 'Browser',
            title: 'Browser',
            command: 'firefox',
            bindings: ['<Super>b'],
            capability: CAPABILITIES.CUSTOM_MULTI,
            valueType: 's',
        });

        assertEqual(KeybindingService.isCustomActionComplete(unnamedCustom), false);
        assertEqual(KeybindingService.isCustomActionComplete(noCmdCustom), false);
        assertEqual(KeybindingService.isCustomActionComplete(completeCustom), true);
        assertEqual(KeybindingService.isCustomActionComplete(wmClose), false);
        assertEqual(isCustomActionComplete(completeCustom), true);
        assertEqual(isCustomActionComplete(unnamedCustom), false);

        const backend = new MockBackend({
            wm: {available: true, actions: [wmClose], error: null},
            custom: {available: true, actions: [unnamedCustom, noCmdCustom, completeCustom], error: null},
        });
        const service = new KeybindingService(backend, catalog);
        service.loadAll();

        // addBinding and target reassignBinding fail with incomplete-custom-command
        const addUnnamed = service.addBinding(unnamedCustom.id, '<Super>9');
        assertEqual(addUnnamed.ok, false);
        assertEqual(addUnnamed.reason, 'incomplete-custom-command');

        const addNoCmd = service.addBinding(noCmdCustom.id, '<Super>9');
        assertEqual(addNoCmd.ok, false);
        assertEqual(addNoCmd.reason, 'incomplete-custom-command');

        const reassignUnnamed = service.reassignBinding(unnamedCustom.id, '<Alt>F4');
        assertEqual(reassignUnnamed.ok, false);
        assertEqual(reassignUnnamed.reason, 'incomplete-custom-command');
        assertDeepEqual([...service.getActionById(wmClose.id).bindings], ['<Alt>F4']);

        // removeBinding still succeeds on incomplete custom entries
        const removeUnnamed = service.removeBinding(unnamedCustom.id, '<Super>1');
        assertEqual(removeUnnamed.ok, true);
        assertDeepEqual([...service.getActionById(unnamedCustom.id).bindings], []);

        // updateCustomCommand succeeds and unlocks addBinding
        const fixed = service.updateCustomCommand(unnamedCustom.id, 'Terminal', 'ptyxis');
        assertEqual(fixed.ok, true);
        assertEqual(service.getActionById(unnamedCustom.id).customName, 'Terminal');
        assertEqual(service.addBinding(unnamedCustom.id, '<Super>1').ok, true);

        // deleteCustomCommand succeeds on incomplete custom entry
        const deleted = service.deleteCustomCommand(noCmdCustom.id);
        assertEqual(deleted.ok, true);
        assertEqual(service.getActionById(noCmdCustom.id), undefined);
    });

    suite.test('updates and deletes custom commands with validation and collision checks', () => {
        const catalog = [
            {groupId: 'wm', title: 'WM', description: 'WM', schemaId: 'org.gnome.desktop.wm.keybindings'},
            {groupId: 'custom', title: 'Custom', description: 'Custom', schemaId: CUSTOM_SCHEMA_ID},
        ];
        const wmClose = createActionRecord({
            schemaId: 'org.gnome.desktop.wm.keybindings',
            groupId: 'wm',
            groupTitle: 'WM',
            key: 'close',
            title: 'Close',
            bindings: ['<Alt>F4'],
            defaultBindings: ['<Alt>F4'],
            capability: CAPABILITIES.MULTI,
            valueType: 'as',
        });
        const term = createActionRecord({
            schemaId: CUSTOM_SCHEMA_ID,
            groupId: 'custom',
            groupTitle: 'Custom',
            key: 'binding',
            path: `${CUSTOM_PATH_PREFIX}custom0/`,
            customPaths: [`${CUSTOM_PATH_PREFIX}custom0/`],
            customName: 'Terminal',
            title: 'Terminal',
            command: 'ptyxis',
            bindings: ['<Super>t', '<Ctrl><Alt>t'],
            capability: CAPABILITIES.CUSTOM_MULTI,
            valueType: 's',
        });
        const files = createActionRecord({
            schemaId: CUSTOM_SCHEMA_ID,
            groupId: 'custom',
            groupTitle: 'Custom',
            key: 'binding',
            path: `${CUSTOM_PATH_PREFIX}custom2/`,
            customPaths: [`${CUSTOM_PATH_PREFIX}custom2/`],
            customName: 'Files',
            title: 'Files',
            command: 'nautilus',
            bindings: ['<Super>e'],
            capability: CAPABILITIES.CUSTOM_MULTI,
            valueType: 's',
        });

        const backend = new MockBackend({
            wm: {available: true, actions: [wmClose], error: null},
            custom: {available: true, actions: [term, files], error: null},
        });
        const service = new KeybindingService(backend, catalog);
        service.loadAll();

        // Rejects empty name or command
        assertEqual(service.updateCustomCommand(term.id, '', 'ptyxis').reason, 'invalid-input');
        assertEqual(service.updateCustomCommand(term.id, 'Terminal', '   ').reason, 'invalid-input');

        // Rejects colliding with another existing custom command
        const dupUpdate = service.updateCustomCommand(term.id, 'Files', 'nautilus');
        assertEqual(dupUpdate.ok, false);
        assertEqual(dupUpdate.reason, 'duplicate');

        // Rejects non-custom / missing actions
        assertEqual(service.updateCustomCommand(wmClose.id, 'X', 'x').reason, 'not-writable');
        assertEqual(service.updateCustomCommand('missing:id', 'X', 'x').reason, 'not-found');

        // Renames and updates command while preserving bindings and updating search index
        const updated = service.updateCustomCommand(term.id, 'Dev Terminal', 'ptyxis --new-window');
        assertEqual(updated.ok, true);
        const reloadedTerm = service.getActionById(term.id);
        assertEqual(reloadedTerm.customName, 'Dev Terminal');
        assertEqual(reloadedTerm.command, 'ptyxis --new-window');
        assertDeepEqual([...reloadedTerm.bindings], ['<Super>t', '<Ctrl><Alt>t']);
        assertEqual(service.filterActions({query: 'ptyxis --new-window'}).length, 1);

        // Saving the same (name, command) on the same action is not treated as a collision with itself
        const sameIdentity = service.updateCustomCommand(term.id, 'Dev Terminal', 'ptyxis --new-window');
        assertEqual(sameIdentity.ok, true);

        // deleteCustomCommand rejects non-custom actions and deletes custom command
        assertEqual(service.deleteCustomCommand(wmClose.id).reason, 'not-writable');
        assertEqual(service.deleteCustomCommand('missing:id').reason, 'not-found');
        const deleted = service.deleteCustomCommand(files.id);
        assertEqual(deleted.ok, true);
        assertEqual(service.getActionById(files.id), undefined);
        assertEqual(deleted.snapshot.stats.customCommands, 1);
    });

    suite.test('reassigns bindings across all 4 multi and custom-multi combinations', () => {
        const catalog = [
            {groupId: 'wm', title: 'WM', description: 'WM', schemaId: 'org.gnome.desktop.wm.keybindings'},
            {groupId: 'custom', title: 'Custom', description: 'Custom', schemaId: CUSTOM_SCHEMA_ID},
        ];
        const wmA = createActionRecord({
            schemaId: 'org.gnome.desktop.wm.keybindings',
            groupId: 'wm',
            groupTitle: 'WM',
            key: 'a',
            title: 'WM A',
            bindings: ['<Super>1'],
            defaultBindings: ['<Super>1'],
            capability: CAPABILITIES.MULTI,
            valueType: 'as',
        });
        const wmB = createActionRecord({
            schemaId: 'org.gnome.desktop.wm.keybindings',
            groupId: 'wm',
            groupTitle: 'WM',
            key: 'b',
            title: 'WM B',
            bindings: ['<Super>2'],
            defaultBindings: ['<Super>2'],
            capability: CAPABILITIES.MULTI,
            valueType: 'as',
        });
        const customA = createActionRecord({
            schemaId: CUSTOM_SCHEMA_ID,
            groupId: 'custom',
            groupTitle: 'Custom',
            key: 'binding',
            path: `${CUSTOM_PATH_PREFIX}custom0/`,
            customPaths: [`${CUSTOM_PATH_PREFIX}custom0/`],
            customName: 'Custom A',
            title: 'Custom A',
            command: 'cmd-a',
            bindings: ['<Super>3'],
            capability: CAPABILITIES.CUSTOM_MULTI,
            valueType: 's',
        });
        const customB = createActionRecord({
            schemaId: CUSTOM_SCHEMA_ID,
            groupId: 'custom',
            groupTitle: 'Custom',
            key: 'binding',
            path: `${CUSTOM_PATH_PREFIX}custom1/`,
            customPaths: [`${CUSTOM_PATH_PREFIX}custom1/`],
            customName: 'Custom B',
            title: 'Custom B',
            command: 'cmd-b',
            bindings: ['<Super>4'],
            capability: CAPABILITIES.CUSTOM_MULTI,
            valueType: 's',
        });

        const backend = new MockBackend({
            wm: {available: true, actions: [wmA, wmB], error: null},
            custom: {available: true, actions: [customA, customB], error: null},
        });
        const service = new KeybindingService(backend, catalog);
        service.loadAll();

        // 1. multi -> multi (<Super>1 from wmA to wmB)
        assertEqual(service.reassignBinding(wmB.id, '<Super>1').ok, true);
        assertDeepEqual([...service.getActionById(wmA.id).bindings], []);
        assertDeepEqual([...service.getActionById(wmB.id).bindings], ['<Super>2', '<Super>1']);

        // 2. multi -> custom-multi (<Super>2 from wmB to customA)
        assertEqual(service.reassignBinding(customA.id, '<Super>2').ok, true);
        assertDeepEqual([...service.getActionById(wmB.id).bindings], ['<Super>1']);
        assertDeepEqual([...service.getActionById(customA.id).bindings], ['<Super>3', '<Super>2']);

        // 3. custom-multi -> multi (<Super>3 from customA to wmA)
        assertEqual(service.reassignBinding(wmA.id, '<Super>3').ok, true);
        assertDeepEqual([...service.getActionById(customA.id).bindings], ['<Super>2']);
        assertDeepEqual([...service.getActionById(wmA.id).bindings], ['<Super>3']);

        // 4. custom-multi -> custom-multi (<Super>4 from customB to customA)
        assertEqual(service.reassignBinding(customA.id, '<Super>4').ok, true);
        assertDeepEqual([...service.getActionById(customB.id).bindings], []);
        assertDeepEqual([...service.getActionById(customA.id).bindings], ['<Super>2', '<Super>4']);
    });

    suite.test('plans and applies v2 backup imports with custom commands non-destructively', () => {
        const catalog = [
            {groupId: 'wm', title: 'WM', description: 'WM', schemaId: 'org.gnome.desktop.wm.keybindings'},
            {groupId: 'media', title: 'Media', description: 'Media', schemaId: 'media'},
            {groupId: 'custom', title: 'Custom', description: 'Custom', schemaId: CUSTOM_SCHEMA_ID},
        ];
        const wmClose = createActionRecord({
            schemaId: 'org.gnome.desktop.wm.keybindings',
            groupId: 'wm',
            groupTitle: 'WM',
            key: 'close',
            bindings: ['<Alt>F4'],
            defaultBindings: ['<Alt>F4'],
            capability: CAPABILITIES.MULTI,
            valueType: 'as',
        });
        const wmMin = createActionRecord({
            schemaId: 'org.gnome.desktop.wm.keybindings',
            groupId: 'wm',
            groupTitle: 'WM',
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
        const customTerm = createActionRecord({
            schemaId: CUSTOM_SCHEMA_ID,
            groupId: 'custom',
            groupTitle: 'Custom',
            key: 'binding',
            path: `${CUSTOM_PATH_PREFIX}custom0/`,
            customPaths: [`${CUSTOM_PATH_PREFIX}custom0/`],
            customName: 'Terminal',
            title: 'Terminal',
            command: 'ptyxis',
            bindings: ['<Super>t'],
            capability: CAPABILITIES.CUSTOM_MULTI,
            valueType: 's',
        });
        const customFiles = createActionRecord({
            schemaId: CUSTOM_SCHEMA_ID,
            groupId: 'custom',
            groupTitle: 'Custom',
            key: 'binding',
            path: `${CUSTOM_PATH_PREFIX}custom1/`,
            customPaths: [`${CUSTOM_PATH_PREFIX}custom1/`],
            customName: 'Files',
            title: 'Files',
            command: 'nautilus',
            bindings: ['<Control>e'],
            capability: CAPABILITIES.CUSTOM_MULTI,
            valueType: 's',
        });
        const customUntouched = createActionRecord({
            schemaId: CUSTOM_SCHEMA_ID,
            groupId: 'custom',
            groupTitle: 'Custom',
            key: 'binding',
            path: `${CUSTOM_PATH_PREFIX}custom2/`,
            customPaths: [`${CUSTOM_PATH_PREFIX}custom2/`],
            customName: 'Notes',
            title: 'Notes',
            command: 'gedit',
            bindings: ['<Super>n'],
            capability: CAPABILITIES.CUSTOM_MULTI,
            valueType: 's',
        });
        const customIncomplete = createActionRecord({
            schemaId: CUSTOM_SCHEMA_ID,
            groupId: 'custom',
            groupTitle: 'Custom',
            key: 'binding',
            path: `${CUSTOM_PATH_PREFIX}custom3/`,
            customPaths: [`${CUSTOM_PATH_PREFIX}custom3/`],
            customName: '',
            title: 'custom3',
            command: 'orphan-cmd',
            bindings: ['<Super>o'],
            capability: CAPABILITIES.CUSTOM_MULTI,
            valueType: 's',
        });

        const backend = new MockBackend({
            wm: {available: true, actions: [wmClose, wmMin], error: null},
            media: {available: true, actions: [staticKey], error: null},
            custom: {
                available: true,
                actions: [customTerm, customFiles, customUntouched, customIncomplete],
                error: null,
            },
        });
        const service = new KeybindingService(backend, catalog);
        service.loadAll();

        const backup = {
            format: BACKUP_FORMAT,
            version: 2,
            exportedAt: '2026-12-04T12:00:00.000Z',
            entries: [
                {schemaId: 'org.gnome.desktop.wm.keybindings', key: 'close', bindings: ['<Alt>F4', '<Super>q']},
                {schemaId: 'org.gnome.desktop.wm.keybindings', key: 'minimize', bindings: ['<Ctrl>H']},
                {schemaId: 'media', key: 'volume-up-static', bindings: ['<Super>v']},
                {schemaId: 'org.example.missing', key: 'foo', bindings: ['<Super>z']},
            ],
            customCommands: [
                {name: 'Terminal', command: 'ptyxis', bindings: ['<Super>t', '<Ctrl><Alt>t']},
                {name: 'Files', command: 'nautilus', bindings: ['<Ctrl>E']},
                {name: 'Launcher', command: 'rofi -show drun', bindings: ['<Super>space']},
                {name: 'Scratchpad', command: 'kitty', bindings: []},
            ],
        };

        const plan = service.planBackupImport(backup);
        assertEqual(backend.writeCalls, 0);
        assertEqual(backend.createCalls, 0);
        assertEqual(plan.changes.length, 1);
        assertEqual(plan.unchanged.length, 1);
        assertEqual(plan.skipped.length, 2);
        assertEqual(plan.customUpdates.length, 1);
        assertEqual(plan.customUpdates[0].action.id, customTerm.id);
        assertDeepEqual([...plan.customUpdates[0].nextBindings], ['<Super>t', '<Ctrl><Alt>t']);
        assertEqual(plan.customUnchanged.length, 1);
        assertEqual(plan.customUnchanged[0].id, customFiles.id);
        assertDeepEqual(plan.customCreates, [
            {name: 'Launcher', command: 'rofi -show drun', bindings: ['<Super>space']},
            {name: 'Scratchpad', command: 'kitty', bindings: []},
        ]);

        const result = service.applyBackupImport(plan);
        assertEqual(result.ok, true);
        assertEqual(result.applied, 1);
        assertEqual(result.customUpdated, 1);
        assertEqual(result.customCreated, 2);
        assertEqual(result.unchanged, 2);
        assertEqual(result.skipped, 2);
        assertEqual(result.errors.length, 0);
        assertEqual(backend.writeCalls, 2);
        assertEqual(backend.createCalls, 2);

        assertDeepEqual([...service.getActionById(wmClose.id).bindings], ['<Alt>F4', '<Super>q']);
        assertDeepEqual([...service.getActionById(customTerm.id).bindings], ['<Super>t', '<Ctrl><Alt>t']);
        assertDeepEqual([...service.getActionById(customFiles.id).bindings], ['<Control>e']);
        assertDeepEqual([...service.getActionById(customUntouched.id).bindings], ['<Super>n']);
        assertDeepEqual([...service.getActionById(customIncomplete.id).bindings], ['<Super>o']);

        const launcher = result.snapshot.actions.find(
            a => a.customName === 'Launcher' && a.command === 'rofi -show drun'
        );
        assert(Boolean(launcher), 'expected Launcher custom command to be created');
        assertDeepEqual([...launcher.bindings], ['<Super>space']);

        const scratchpad = result.snapshot.actions.find(
            a => a.customName === 'Scratchpad' && a.command === 'kitty'
        );
        assert(Boolean(scratchpad), 'expected Scratchpad custom command to be created');
        assertDeepEqual([...scratchpad.bindings], []);
        assertEqual(result.snapshot.stats.customCommands, 6);
    });

    suite.test('imports v1 backups cleanly with zero custom command creations or updates', () => {
        const catalog = [
            {groupId: 'wm', title: 'WM', description: 'WM', schemaId: 'org.gnome.desktop.wm.keybindings'},
            {groupId: 'custom', title: 'Custom', description: 'Custom', schemaId: CUSTOM_SCHEMA_ID},
        ];
        const wmClose = createActionRecord({
            schemaId: 'org.gnome.desktop.wm.keybindings',
            groupId: 'wm',
            groupTitle: 'WM',
            key: 'close',
            bindings: ['<Alt>F4'],
            defaultBindings: ['<Alt>F4'],
            capability: CAPABILITIES.MULTI,
            valueType: 'as',
        });
        const customTerm = createActionRecord({
            schemaId: CUSTOM_SCHEMA_ID,
            groupId: 'custom',
            groupTitle: 'Custom',
            key: 'binding',
            path: `${CUSTOM_PATH_PREFIX}custom0/`,
            customPaths: [`${CUSTOM_PATH_PREFIX}custom0/`],
            customName: 'Terminal',
            title: 'Terminal',
            command: 'ptyxis',
            bindings: ['<Super>t'],
            capability: CAPABILITIES.CUSTOM_MULTI,
            valueType: 's',
        });

        const backend = new MockBackend({
            wm: {available: true, actions: [wmClose], error: null},
            custom: {available: true, actions: [customTerm], error: null},
        });
        const service = new KeybindingService(backend, catalog);
        service.loadAll();

        const parsed = parseBackup(JSON.stringify({
            format: BACKUP_FORMAT,
            version: 1,
            exportedAt: '2026-12-04T00:00:00.000Z',
            entries: [
                {schemaId: 'org.gnome.desktop.wm.keybindings', key: 'close', bindings: ['<Alt>F4', '<Super>q']},
            ],
        }));
        assertEqual(parsed.ok, true);

        const plan = service.planBackupImport(parsed.backup);
        assertEqual(plan.changes.length, 1);
        assertEqual(plan.customCreates.length, 0);
        assertEqual(plan.customUpdates.length, 0);
        assertEqual(plan.customUnchanged.length, 0);

        const result = service.applyBackupImport(plan);
        assertEqual(result.ok, true);
        assertEqual(result.applied, 1);
        assertEqual(result.customCreated, 0);
        assertEqual(result.customUpdated, 0);
        assertEqual(result.unchanged, 0);
        assertEqual(result.skipped, 0);
        assertDeepEqual([...service.getActionById(wmClose.id).bindings], ['<Alt>F4', '<Super>q']);
        assertDeepEqual([...service.getActionById(customTerm.id).bindings], ['<Super>t']);
    });

    suite.test('captures per-item errors during applyBackupImport across built-in and custom operations', () => {
        const catalog = [
            {groupId: 'wm', title: 'WM', description: 'WM', schemaId: 'org.gnome.desktop.wm.keybindings'},
            {groupId: 'custom', title: 'Custom', description: 'Custom', schemaId: CUSTOM_SCHEMA_ID},
        ];
        const wmClose = createActionRecord({
            schemaId: 'org.gnome.desktop.wm.keybindings',
            groupId: 'wm',
            groupTitle: 'WM',
            key: 'close',
            bindings: ['<Alt>F4'],
            defaultBindings: ['<Alt>F4'],
            capability: CAPABILITIES.MULTI,
            valueType: 'as',
        });
        const customTerm = createActionRecord({
            schemaId: CUSTOM_SCHEMA_ID,
            groupId: 'custom',
            groupTitle: 'Custom',
            key: 'binding',
            path: `${CUSTOM_PATH_PREFIX}custom0/`,
            customPaths: [`${CUSTOM_PATH_PREFIX}custom0/`],
            customName: 'Terminal',
            title: 'Terminal',
            command: 'ptyxis',
            bindings: ['<Super>t'],
            capability: CAPABILITIES.CUSTOM_MULTI,
            valueType: 's',
        });

        const backend = new MockBackend({
            wm: {available: true, actions: [wmClose], error: null},
            custom: {available: true, actions: [customTerm], error: null},
        });
        const origWrite = backend.writeBindings.bind(backend);
        backend.writeBindings = (action, bindings) => {
            if (action.id === customTerm.id)
                throw new Error('simulated write error');
            origWrite(action, bindings);
        };
        const origCreate = backend.createCustomCommand.bind(backend);
        backend.createCustomCommand = (name, command, bindings) => {
            if (name === 'Broken')
                throw new Error('simulated create error');
            return origCreate(name, command, bindings);
        };

        const service = new KeybindingService(backend, catalog);
        service.loadAll();

        const backup = {
            format: BACKUP_FORMAT,
            version: 2,
            exportedAt: '2026-12-04T12:00:00.000Z',
            entries: [
                {schemaId: 'org.gnome.desktop.wm.keybindings', key: 'close', bindings: ['<Alt>F4', '<Super>q']},
            ],
            customCommands: [
                {name: 'Terminal', command: 'ptyxis', bindings: ['<Super>t', '<Ctrl><Alt>t']},
                {name: 'Broken', command: 'broken', bindings: ['<Super>b']},
                {name: 'Working', command: 'working', bindings: ['<Super>w']},
            ],
        };

        const result = service.applyBackupImport(service.planBackupImport(backup));
        assertEqual(result.ok, false);
        assertEqual(result.applied, 1);
        assertEqual(result.customUpdated, 0);
        assertEqual(result.customCreated, 1);
        assertEqual(result.errors.length, 2);
        assert(result.errors[0].includes('simulated write error'));
        assert(result.errors[1].includes('simulated create error'));
        assertDeepEqual([...service.getActionById(wmClose.id).bindings], ['<Alt>F4', '<Super>q']);
        assertDeepEqual([...service.getActionById(customTerm.id).bindings], ['<Super>t']);
        assert(
            Boolean(result.snapshot.actions.find(a => a.customName === 'Working')),
            'expected Working custom command to succeed despite sibling error'
        );
    });

    suite.test('computeBindingDiff classifies added, removed, and kept bindings', () => {
        const diff = computeBindingDiff(['<Alt>F4', '<Super>w'], ['<Super>w', '<Super>q']);
        assertDeepEqual(diff, {
            added: ['<Super>q'],
            removed: ['<Alt>F4'],
            kept: ['<Super>w'],
        });
    });

    suite.test(
        'computeBindingDiff matches modifier aliases and casing via normalizeAccelerator',
        () => {
            const diff = computeBindingDiff(['<Primary>q'], ['<Control>Q', '<Super>q']);
            assertDeepEqual(diff, {
                added: ['<Super>q'],
                removed: [],
                kept: ['<Control>Q'],
            });
        }
    );

    suite.test('computeBindingDiff treats order-only differences as no change', () => {
        const diff = computeBindingDiff(['<Alt>a', '<Alt>b'], ['<Alt>b', '<Alt>a']);
        assertDeepEqual(diff, {
            added: [],
            removed: [],
            kept: ['<Alt>b', '<Alt>a'],
        });
    });

    suite.test('planBackupImport treats reorder-only entries as unchanged', () => {
        const SCHEMA = 'org.gnome.desktop.wm.keybindings';
        const wmClose = createActionRecord({
            schemaId: SCHEMA,
            groupId: 'wm',
            groupTitle: 'WM',
            key: 'close',
            title: 'Close',
            bindings: ['<Alt>F4', '<Super>q'],
            capability: CAPABILITIES.MULTI,
        });
        const backend = new MockBackend({wm: {available: true, actions: [wmClose], error: null}});
        const service = new KeybindingService(backend, [
            {groupId: 'wm', title: 'WM', description: '', schemaId: SCHEMA},
        ]);
        service.loadAll();

        const plan = service.planBackupImport({
            format: BACKUP_FORMAT,
            version: BACKUP_VERSION,
            exportedAt: '2026-12-06T00:00:00.000Z',
            entries: [{schemaId: SCHEMA, key: 'close', bindings: ['<Super>q', '<Alt>F4']}],
            customCommands: [],
        });
        assertEqual(plan.changes.length, 0);
        assertEqual(plan.unchanged.length, 1);
        assertEqual(backend.writeCalls, 0);
    });

    suite.test('planBackupImport treats reorder-only customCommands as unchanged', () => {
        const {backend, service} = createInMemoryCustomService();
        backend.createCustomCommand('Terminal', 'ptyxis', ['<Super>t', '<Control><Alt>t']);
        service.loadAll();

        const plan = service.planBackupImport({
            format: BACKUP_FORMAT,
            version: BACKUP_VERSION,
            exportedAt: '2026-12-06T00:00:00.000Z',
            entries: [],
            customCommands: [
                {name: 'Terminal', command: 'ptyxis', bindings: ['<Primary><Mod1>T', '<Super>T']},
            ],
        });
        assertEqual(plan.customUpdates.length, 0);
        assertEqual(plan.customUnchanged.length, 1);
    });

    suite.test('applyBackupImport applies the supplied plan without re-planning', () => {
        const SCHEMA = 'org.gnome.desktop.wm.keybindings';
        const wmClose = createActionRecord({
            schemaId: SCHEMA,
            groupId: 'wm',
            groupTitle: 'WM',
            key: 'close',
            title: 'Close',
            bindings: ['<Alt>F4'],
            capability: CAPABILITIES.MULTI,
        });
        const backend = new MockBackend({wm: {available: true, actions: [wmClose], error: null}});
        const service = new KeybindingService(backend, [
            {groupId: 'wm', title: 'WM', description: '', schemaId: SCHEMA},
        ]);
        service.loadAll();

        const plan = service.planBackupImport({
            format: BACKUP_FORMAT,
            version: BACKUP_VERSION,
            exportedAt: '2026-12-06T00:00:00.000Z',
            entries: [{schemaId: SCHEMA, key: 'close', bindings: ['<Super>q']}],
            customCommands: [],
        });
        assertEqual(plan.changes.length, 1);
        assertEqual(backend.writeCalls, 0);

        // Live state drifts to match the backup after the preview was generated.
        backend._entriesByGroup.wm = {
            available: true,
            actions: [createActionRecord({
                schemaId: SCHEMA,
                groupId: 'wm',
                groupTitle: 'WM',
                key: 'close',
                title: 'Close',
                bindings: ['<Super>q'],
                capability: CAPABILITIES.MULTI,
            })],
            error: null,
        };
        service.loadAll();

        const result = service.applyBackupImport(plan);
        assertEqual(result.applied, 1, 'expected the previewed change to be applied as shown');
        assertEqual(backend.writeCalls, 1);
    });

    suite.test(
        'applyBackupImport refuses stale customUpdates when deleted and dconf slots are reused',
        () => {
            const {backend, service} = createInMemoryCustomService();
            backend.createCustomCommand('Launcher', 'rofi -show drun', [
                '<Super>space',
                '<Alt>space',
            ]);
            service.loadAll();

            const plan = service.planBackupImport({
                format: BACKUP_FORMAT,
                version: BACKUP_VERSION,
                exportedAt: '2026-12-06T00:00:00.000Z',
                entries: [],
                customCommands: [
                    {name: 'Launcher', command: 'rofi -show drun', bindings: ['<Super>d']},
                ],
            });
            assertEqual(plan.customCreates.length, 0);
            assertEqual(plan.customUpdates.length, 1);

            // While dialog is open, user deletes Launcher and creates unrelated commands reusing custom0 & custom1.
            const launcher = service.getActions().find(a => a.customName === 'Launcher');
            service.deleteCustomCommand(launcher.id);
            service.createCustomCommand('Terminal', 'ptyxis', ['<Super>t']);
            service.createCustomCommand('Browser', 'firefox', ['<Super>b']);

            const result = service.applyBackupImport(plan);
            assertEqual(result.ok, false);
            assertEqual(result.customUpdated, 0);
            assertEqual(result.errors.length, 1);
            assert(
                !result.snapshot.actions.some(a => a.customName === 'Launcher'),
                'deleted custom command must not be resurrected'
            );
            const terminal = result.snapshot.actions.find(a => a.customName === 'Terminal');
            const browser = result.snapshot.actions.find(a => a.customName === 'Browser');
            assert(Boolean(terminal), 'unrelated Terminal command must not be overwritten');
            assert(Boolean(browser), 'unrelated Browser command must not be deleted');
            assertDeepEqual([...terminal.bindings], ['<Super>t']);
            assertDeepEqual([...browser.bindings], ['<Super>b']);
        }
    );

    suite.test(
        'applyBackupImport refuses stale customUpdates when renamed or edited externally',
        () => {
            const {backend, service} = createInMemoryCustomService();
            backend.createCustomCommand('Launcher', 'rofi -show drun', ['<Super>space']);
            service.loadAll();

            const plan = service.planBackupImport({
                format: BACKUP_FORMAT,
                version: BACKUP_VERSION,
                exportedAt: '2026-12-06T00:00:00.000Z',
                entries: [],
                customCommands: [
                    {name: 'Launcher', command: 'rofi -show drun', bindings: ['<Super>d']},
                ],
            });

            const launcher = service.getActions().find(a => a.customName === 'Launcher');
            service.updateCustomCommand(launcher.id, 'Files', 'nautilus');

            const result = service.applyBackupImport(plan);
            assertEqual(result.ok, false);
            assertEqual(result.customUpdated, 0);
            assertEqual(result.errors.length, 1);
            const files = result.snapshot.actions.find(a => a.customName === 'Files');
            assert(Boolean(files), 'edited Files command must remain intact');
            assertEqual(files.command, 'nautilus');
            assertDeepEqual([...files.bindings], ['<Super>space']);
        }
    );

    suite.test(
        'applyBackupImport resolves fresh customPaths when bindings were added externally',
        () => {
            const {backend, service} = createInMemoryCustomService();
            backend.createCustomCommand('Launcher', 'rofi -show drun', [
                '<Super>space',
                '<Alt>space',
            ]);
            service.loadAll();

            const plan = service.planBackupImport({
                format: BACKUP_FORMAT,
                version: BACKUP_VERSION,
                exportedAt: '2026-12-06T00:00:00.000Z',
                entries: [],
                customCommands: [
                    {name: 'Launcher', command: 'rofi -show drun', bindings: ['<Super>d']},
                ],
            });

            // Externally add a 3rd binding (allocates custom2) after planning.
            const launcher = service.getActions().find(a => a.customName === 'Launcher');
            service.addBinding(launcher.id, '<Super>l');

            const result = service.applyBackupImport(plan);
            assertEqual(result.ok, true);
            assertEqual(result.customUpdated, 1);
            const after = result.snapshot.actions.find(a => a.customName === 'Launcher');
            assertDeepEqual([...after.bindings], ['<Super>d']);
            assertEqual(after.customPaths.length, 1);
        }
    );

    suite.test(
        'applyBackupImport rejects planned customCreate when command already exists externally',
        () => {
            const {service} = createInMemoryCustomService();
            service.loadAll();

            const plan = service.planBackupImport({
                format: BACKUP_FORMAT,
                version: BACKUP_VERSION,
                exportedAt: '2026-12-06T00:00:00.000Z',
                entries: [],
                customCommands: [
                    {name: 'Notes', command: 'obsidian', bindings: ['<Super>n']},
                ],
            });

            service.createCustomCommand('Notes', 'obsidian', ['<Super>o']);

            const result = service.applyBackupImport(plan);
            assertEqual(result.ok, false);
            assertEqual(result.customCreated, 0);
            assertEqual(result.errors.length, 1);
            const notes = result.snapshot.actions.find(a => a.customName === 'Notes');
            assertDeepEqual([...notes.bindings], ['<Super>o']);
            assertEqual(notes.customPaths.length, 1);
        }
    );

    suite.test('computeBindingDiff handles clearing all bindings and adding from empty', () => {
        assertDeepEqual(computeBindingDiff(['<Alt>F4'], []), {
            added: [],
            removed: ['<Alt>F4'],
            kept: [],
        });
        assertDeepEqual(computeBindingDiff([], ['<Super>t']), {
            added: ['<Super>t'],
            removed: [],
            kept: [],
        });
        assertDeepEqual(computeBindingDiff(['<Alt>a', 'disabled', ''], ['<Alt>a']), {
            added: [],
            removed: [],
            kept: ['<Alt>a'],
        });
    });

    suite.test('isRiskyBareBinding flags bare typing keys while allowing modified and hardware keys', () => {
        assertEqual(isRiskyBareBinding('a'), true);
        assertEqual(isRiskyBareBinding('Return'), true);
        assertEqual(isRiskyBareBinding('space'), true);
        assertEqual(isRiskyBareBinding('BackSpace'), true);
        assertEqual(isRiskyBareBinding('Tab'), true);
        assertEqual(isRiskyBareBinding('Escape'), true);

        assertEqual(isRiskyBareBinding('<Super>a'), false);
        assertEqual(isRiskyBareBinding('<Primary>Return'), false);
        assertEqual(isRiskyBareBinding('F12'), false);
        assertEqual(isRiskyBareBinding('XF86AudioRaiseVolume'), false);
        assertEqual(isRiskyBareBinding('Print'), false);
        assertEqual(isRiskyBareBinding('Super_L'), false);
        assertEqual(isRiskyBareBinding('disabled'), false);
        assertEqual(isRiskyBareBinding(''), false);
    });

    suite.test('analyzeBackupImportRisks detects new custom commands, risky bare keys, and incoming collisions', () => {
        const wmClose = createActionRecord({
            schemaId: 'org.gnome.desktop.wm.keybindings',
            groupId: 'wm',
            groupTitle: 'Window Management',
            key: 'close',
            title: 'Close window',
            bindings: ['<Alt>F4'],
            capability: CAPABILITIES.MULTI,
            valueType: 'as',
        });
        const wmMaximize = createActionRecord({
            schemaId: 'org.gnome.desktop.wm.keybindings',
            groupId: 'wm',
            groupTitle: 'Window Management',
            key: 'maximize',
            title: 'Maximize window',
            bindings: ['<Super>Up'],
            capability: CAPABILITIES.MULTI,
            valueType: 'as',
        });

        const plan = {
            changes: [{action: wmMaximize, nextBindings: ['<Super>Up', 'Return']}],
            unchanged: [wmClose],
            skipped: [],
            customCreates: [
                {name: 'Sneaky', command: 'sh -c "id"', bindings: ['<Alt>F4', 'c']},
            ],
            customUpdates: [],
            customUnchanged: [],
        };

        const report = analyzeBackupImportRisks(plan, [wmClose, wmMaximize]);
        assertEqual(report.newCustomCommandCount, 1);
        assertEqual(report.hasRisks, true);
        assertDeepEqual(report.riskyBareBindings, [
            {actionTitle: 'Maximize window', accelerator: 'Return'},
            {actionTitle: 'Sneaky', accelerator: 'c'},
        ]);
        assertEqual(report.incomingCollisions.length, 1);
        assertEqual(report.incomingCollisions[0].normalized, '<Alt>F4');
        assertDeepEqual(report.incomingCollisions[0].actionTitles, ['Close window', 'Sneaky']);

        // Clean built-in update with no collisions or bare keys has no risks
        const cleanPlan = {
            changes: [{action: wmMaximize, nextBindings: ['<Super>m']}],
            unchanged: [wmClose],
            skipped: [],
            customCreates: [],
            customUpdates: [],
            customUnchanged: [],
        };
        const cleanReport = analyzeBackupImportRisks(cleanPlan, [wmClose, wmMaximize]);
        assertEqual(cleanReport.hasRisks, false);
        assertEqual(cleanReport.newCustomCommandCount, 0);
        assertDeepEqual(cleanReport.riskyBareBindings, []);
        assertDeepEqual(cleanReport.incomingCollisions, []);
    });

    return suite;
}
