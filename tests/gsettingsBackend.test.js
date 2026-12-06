import {GSettingsBackend} from '../dist/core/gsettingsBackend.js';
import {CAPABILITIES} from '../dist/core/keybindingModel.js';
import {SCHEMA_CATALOG} from '../dist/core/schemaCatalog.js';
import {TestSuite, assert, assertDeepEqual, assertEqual} from './testHarness.js';

const MEDIA_KEYS_SCHEMA_ID = 'org.gnome.settings-daemon.plugins.media-keys';
const CUSTOM_SCHEMA_ID = 'org.gnome.settings-daemon.plugins.media-keys.custom-keybinding';
const CUSTOM_BASE_PATH = '/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/';

function customPath(index) {
    return `${CUSTOM_BASE_PATH}custom${index}/`;
}

function createMockGSettingsHarness() {
    const store = new Map();
    const listeners = new Map();
    const activeConnections = new Map();
    const eventLog = [];
    let nextSignalId = 1;

    function storeKey(schemaId, path) {
        return `${schemaId}::${path ?? ''}`;
    }

    function ensureRecord(schemaId, path) {
        const key = storeKey(schemaId, path);
        if (!store.has(key)) {
            if (schemaId === MEDIA_KEYS_SCHEMA_ID) {
                store.set(key, {'custom-keybindings': []});
            } else if (schemaId === CUSTOM_SCHEMA_ID) {
                store.set(key, {name: '', command: '', binding: ''});
            } else {
                store.set(key, {});
            }
        }
        return store.get(key);
    }

    function emit(schemaId, path, changedKey) {
        const key = storeKey(schemaId, path);
        const list = listeners.get(key);
        if (!list)
            return;
        for (const sub of [...list])
            sub.callback(sub.settings, changedKey);
    }

    function createSchema(schemaId) {
        const keys = schemaId === MEDIA_KEYS_SCHEMA_ID
            ? ['custom-keybindings']
            : schemaId === CUSTOM_SCHEMA_ID
                ? ['name', 'command', 'binding']
                : [];
        return {
            _schemaId: schemaId,
            get_id: () => schemaId,
            list_keys: () => [...keys],
            has_key: k => keys.includes(k),
        };
    }

    const schemaSource = {
        lookup(schemaId, _recursive) {
            if (schemaId === MEDIA_KEYS_SCHEMA_ID || schemaId === CUSTOM_SCHEMA_ID)
                return createSchema(schemaId);
            return null;
        },
    };

    function settingsFactory(schema, path) {
        const schemaId = schema.get_id ? schema.get_id() : schema._schemaId;
        const normalizedPath = path ?? null;
        const key = storeKey(schemaId, normalizedPath);

        const settings = {
            get_strv(settingKey) {
                const rec = ensureRecord(schemaId, normalizedPath);
                const val = rec[settingKey];
                return Array.isArray(val) ? [...val] : [];
            },
            set_strv(settingKey, value) {
                const rec = ensureRecord(schemaId, normalizedPath);
                const copy = [...value];
                rec[settingKey] = copy;
                eventLog.push({
                    type: 'set_strv',
                    schemaId,
                    path: normalizedPath,
                    key: settingKey,
                    value: copy,
                });
                emit(schemaId, normalizedPath, settingKey);
                return true;
            },
            get_string(settingKey) {
                const rec = ensureRecord(schemaId, normalizedPath);
                const val = rec[settingKey];
                return typeof val === 'string' ? val : '';
            },
            set_string(settingKey, value) {
                const rec = ensureRecord(schemaId, normalizedPath);
                rec[settingKey] = value;
                eventLog.push({
                    type: 'set_string',
                    schemaId,
                    path: normalizedPath,
                    key: settingKey,
                    value,
                });
                emit(schemaId, normalizedPath, settingKey);
                return true;
            },
            reset(settingKey) {
                const rec = ensureRecord(schemaId, normalizedPath);
                if (schemaId === MEDIA_KEYS_SCHEMA_ID && settingKey === 'custom-keybindings')
                    rec[settingKey] = [];
                else
                    rec[settingKey] = '';
                eventLog.push({
                    type: 'reset',
                    schemaId,
                    path: normalizedPath,
                    key: settingKey,
                });
                emit(schemaId, normalizedPath, settingKey);
            },
            connect(signal, callback) {
                const signalId = nextSignalId++;
                if (!listeners.has(key))
                    listeners.set(key, []);
                listeners.get(key).push({signalId, signal, callback, settings});
                activeConnections.set(signalId, {schemaId, path: normalizedPath, signal});
                eventLog.push({
                    type: 'connect',
                    schemaId,
                    path: normalizedPath,
                    signal,
                    signalId,
                });
                return signalId;
            },
            disconnect(signalId) {
                const list = listeners.get(key);
                if (list) {
                    const idx = list.findIndex(item => item.signalId === signalId);
                    if (idx !== -1)
                        list.splice(idx, 1);
                }
                activeConnections.delete(signalId);
                eventLog.push({
                    type: 'disconnect',
                    schemaId,
                    path: normalizedPath,
                    signalId,
                });
            },
        };

        return settings;
    }

    function seedCustomList(paths) {
        const rec = ensureRecord(MEDIA_KEYS_SCHEMA_ID, null);
        rec['custom-keybindings'] = [...paths];
    }

    function seedCustomEntry(path, {name = '', command = '', binding = ''} = {}) {
        const rec = ensureRecord(CUSTOM_SCHEMA_ID, path);
        rec.name = name;
        rec.command = command;
        rec.binding = binding;
    }

    function readRawEntry(path) {
        return {...ensureRecord(CUSTOM_SCHEMA_ID, path)};
    }

    function readRawList() {
        return [...ensureRecord(MEDIA_KEYS_SCHEMA_ID, null)['custom-keybindings']];
    }

    function clearEventLog() {
        eventLog.length = 0;
    }

    return {
        schemaSource,
        settingsFactory,
        eventLog,
        activeConnections,
        seedCustomList,
        seedCustomEntry,
        readRawEntry,
        readRawList,
        emit,
        clearEventLog,
    };
}

function getCustomCatalogEntry() {
    const entry = SCHEMA_CATALOG.find(item => item.groupId === 'custom');
    assert(Boolean(entry), 'expected custom entry in SCHEMA_CATALOG');
    return entry;
}

export function buildGSettingsBackendSuite() {
    const suite = new TestSuite('gsettingsBackend');

    suite.test('groups sibling custom paths sharing (name, command) and deduplicates normalized bindings', () => {
        const harness = createMockGSettingsHarness();
        const p0 = customPath(0);
        const p1 = customPath(1);
        const p2 = customPath(2);

        harness.seedCustomList([p0, p1, p2]);
        harness.seedCustomEntry(p0, {name: 'Terminal', command: 'ptyxis', binding: '<Control><Alt>t'});
        harness.seedCustomEntry(p1, {name: 'Terminal', command: 'ptyxis', binding: '<Ctrl><Alt>t'});
        harness.seedCustomEntry(p2, {name: 'Terminal', command: 'ptyxis', binding: '<Super>Return'});

        const customEntry = getCustomCatalogEntry();
        assertEqual(customEntry.defaultCapability, CAPABILITIES.CUSTOM_MULTI);

        const backend = new GSettingsBackend(harness.schemaSource, harness.settingsFactory);
        const result = backend.readCatalogEntry(customEntry);

        assertEqual(result.available, true);
        assertEqual(result.error, null);
        assertEqual(result.actions.length, 1);

        const action = result.actions[0];
        assertEqual(action.capability, CAPABILITIES.CUSTOM_MULTI);
        assertEqual(action.id, `${CUSTOM_SCHEMA_ID}:${p0}:binding`);
        assertEqual(action.path, p0);
        assertEqual(action.customName, 'Terminal');
        assertEqual(action.title, 'Terminal');
        assertEqual(action.command, 'ptyxis');
        assertDeepEqual([...action.bindings], ['<Control><Alt>t', '<Super>Return']);
        assertDeepEqual([...action.customPaths], [p0, p1, p2]);
        assertEqual(action.isModified, false);
    });

    suite.test('keeps incomplete custom entries ungrouped and preserves empty customName distinctly from title', () => {
        const harness = createMockGSettingsHarness();
        const p0 = customPath(0);
        const p1 = customPath(1);
        const p2 = customPath(2);
        const p3 = customPath(3);

        harness.seedCustomList([p0, p1, p2, p3]);
        harness.seedCustomEntry(p0, {name: '', command: 'ptyxis', binding: '<Super>1'});
        harness.seedCustomEntry(p1, {name: '', command: 'ptyxis', binding: '<Super>2'});
        harness.seedCustomEntry(p2, {name: 'Draft', command: '', binding: '<Super>3'});
        harness.seedCustomEntry(p3, {name: 'Draft', command: '', binding: '<Super>4'});

        const backend = new GSettingsBackend(harness.schemaSource, harness.settingsFactory);
        const result = backend.readCatalogEntry(getCustomCatalogEntry());

        assertEqual(result.available, true);
        assertEqual(result.actions.length, 4);

        for (const action of result.actions)
            assertEqual(action.capability, CAPABILITIES.CUSTOM_MULTI);

        assertEqual(result.actions[0].path, p0);
        assertDeepEqual([...result.actions[0].customPaths], [p0]);
        assertEqual(result.actions[0].customName, '');
        assert(result.actions[0].title !== '', 'fallback display title must be non-empty when customName is empty');

        assertEqual(result.actions[1].path, p1);
        assertDeepEqual([...result.actions[1].customPaths], [p1]);
        assertEqual(result.actions[1].customName, '');
        assert(result.actions[1].title !== '', 'fallback display title must be non-empty when customName is empty');

        assertEqual(result.actions[2].path, p2);
        assertEqual(result.actions[2].command, '');
        assertEqual(result.actions[2].customName, 'Draft');

        assertEqual(result.actions[3].path, p3);
        assertEqual(result.actions[3].command, '');
        assertEqual(result.actions[3].customName, 'Draft');
    });

    suite.test('enforces write-before-link, primary-path stability, and unlink-before-reset when writing custom bindings', () => {
        const harness = createMockGSettingsHarness();
        const p0 = customPath(0);
        const p1 = customPath(1);
        const customEntry = getCustomCatalogEntry();

        harness.seedCustomList([p0]);
        harness.seedCustomEntry(p0, {name: 'Terminal', command: 'ptyxis', binding: '<Super>t'});

        const backend = new GSettingsBackend(harness.schemaSource, harness.settingsFactory);
        let action = backend.readCatalogEntry(customEntry).actions[0];

        // 1. Adding a 2nd binding writes keys to custom1 BEFORE linking in custom-keybindings
        harness.clearEventLog();
        backend.writeBindings(action, ['<Super>t', '<Control><Alt>t']);

        const linkIdx = harness.eventLog.findIndex(
            e => e.type === 'set_strv' && e.key === 'custom-keybindings'
        );
        assert(linkIdx !== -1, 'expected custom-keybindings set_strv');
        assertDeepEqual(harness.eventLog[linkIdx].value, [p0, p1]);

        const p1WritesBeforeLink = harness.eventLog
            .slice(0, linkIdx)
            .filter(e => e.type === 'set_string' && e.path === p1)
            .map(e => e.key);
        assert(p1WritesBeforeLink.includes('name'), 'expected name written to custom1 before linking');
        assert(p1WritesBeforeLink.includes('command'), 'expected command written to custom1 before linking');
        assert(p1WritesBeforeLink.includes('binding'), 'expected binding written to custom1 before linking');
        assertEqual(harness.readRawEntry(p1).binding, '<Control><Alt>t');

        action = backend.readCatalogEntry(customEntry).actions[0];
        assertDeepEqual([...action.customPaths], [p0, p1]);
        assertDeepEqual([...action.bindings], ['<Super>t', '<Control><Alt>t']);

        // 2. Removing binding at index 0 keeps primary path custom0 and unlinks custom1 BEFORE reset
        harness.clearEventLog();
        backend.writeBindings(action, ['<Control><Alt>t']);

        assertEqual(harness.readRawEntry(p0).binding, '<Control><Alt>t');
        assertDeepEqual(harness.readRawList(), [p0]);

        const unlinkIdx = harness.eventLog.findIndex(
            e => e.type === 'set_strv' && e.key === 'custom-keybindings'
        );
        assert(unlinkIdx !== -1, 'expected custom-keybindings set_strv when shrinking');
        assertDeepEqual(harness.eventLog[unlinkIdx].value, [p0]);

        const p1ResetsBeforeUnlink = harness.eventLog.slice(0, unlinkIdx).filter(
            e => e.type === 'reset' && e.path === p1
        );
        assertEqual(p1ResetsBeforeUnlink.length, 0, 'must not reset custom1 before unlinking');

        const p1ResetsAfterUnlink = harness.eventLog
            .slice(unlinkIdx + 1)
            .filter(e => e.type === 'reset' && e.path === p1)
            .map(e => e.key);
        assertDeepEqual(p1ResetsAfterUnlink.sort(), ['binding', 'command', 'name']);

        // 3. Writing [] (removing last binding) writes binding = "" to primary path, preserves it, and unlinks+resets excess paths
        backend.writeBindings(backend.readCatalogEntry(customEntry).actions[0], ['<Control><Alt>t', '<Super>Return']);
        action = backend.readCatalogEntry(customEntry).actions[0];
        assertDeepEqual([...action.customPaths], [p0, p1]);

        harness.clearEventLog();
        backend.writeBindings(action, []);

        assertEqual(harness.readRawEntry(p0).binding, '');
        assertEqual(harness.readRawEntry(p0).name, 'Terminal');
        assertEqual(harness.readRawEntry(p0).command, 'ptyxis');
        assertDeepEqual(harness.readRawList(), [p0]);

        const emptyUnlinkIdx = harness.eventLog.findIndex(
            e => e.type === 'set_strv' && e.key === 'custom-keybindings'
        );
        assert(emptyUnlinkIdx !== -1, 'expected excess path unlinked when clearing last binding');
        const p1ResetsAfterClear = harness.eventLog
            .slice(emptyUnlinkIdx + 1)
            .filter(e => e.type === 'reset' && e.path === p1)
            .map(e => e.key);
        assertDeepEqual(p1ResetsAfterClear.sort(), ['binding', 'command', 'name']);

        action = backend.readCatalogEntry(customEntry).actions[0];
        assertEqual(action.path, p0);
        assertDeepEqual([...action.customPaths], [p0]);
        assertDeepEqual([...action.bindings], []);
    });

    suite.test('creates, updates, and deletes custom commands with smallest unused allocation and safe ordering', () => {
        const harness = createMockGSettingsHarness();
        const p0 = customPath(0);
        const p1 = customPath(1);
        const p2 = customPath(2);
        const customEntry = getCustomCatalogEntry();

        // Pre-seed custom0 and custom2 so custom1 is the smallest unused slot
        harness.seedCustomList([p0, p2]);
        harness.seedCustomEntry(p0, {name: 'Old', command: 'old-cmd', binding: '<Super>o'});
        harness.seedCustomEntry(p2, {name: 'Other', command: 'other-cmd', binding: '<Super>k'});

        const backend = new GSettingsBackend(harness.schemaSource, harness.settingsFactory);

        // Create with empty bindings [] -> smallest unused custom1, binding = ""
        harness.clearEventLog();
        const createdPath = backend.createCustomCommand('Files', 'nautilus', []);
        assertEqual(createdPath, p1);
        assertEqual(harness.readRawEntry(p1).name, 'Files');
        assertEqual(harness.readRawEntry(p1).command, 'nautilus');
        assertEqual(harness.readRawEntry(p1).binding, '');
        assertDeepEqual(harness.readRawList(), [p0, p2, p1]);

        const createLinkIdx = harness.eventLog.findIndex(
            e => e.type === 'set_strv' && e.key === 'custom-keybindings'
        );
        const writesBeforeCreateLink = harness.eventLog
            .slice(0, createLinkIdx)
            .filter(e => e.type === 'set_string' && e.path === p1)
            .map(e => e.key);
        assertDeepEqual(writesBeforeCreateLink.sort(), ['binding', 'command', 'name']);

        // Add 2nd binding to Files so it spans [p1, custom3]
        const p3 = customPath(3);
        let filesAction = backend.readCatalogEntry(customEntry).actions.find(a => a.customName === 'Files');
        backend.writeBindings(filesAction, ['<Super>e', '<Super>f']);
        filesAction = backend.readCatalogEntry(customEntry).actions.find(a => a.customName === 'Files');
        assertDeepEqual([...filesAction.customPaths], [p1, p3]);

        // updateCustomCommand updates name and command on ALL customPaths without touching bindings
        harness.clearEventLog();
        backend.updateCustomCommand(filesAction, 'File Manager', 'nautilus --new-window');
        assertEqual(harness.readRawEntry(p1).name, 'File Manager');
        assertEqual(harness.readRawEntry(p1).command, 'nautilus --new-window');
        assertEqual(harness.readRawEntry(p1).binding, '<Super>e');
        assertEqual(harness.readRawEntry(p3).name, 'File Manager');
        assertEqual(harness.readRawEntry(p3).command, 'nautilus --new-window');
        assertEqual(harness.readRawEntry(p3).binding, '<Super>f');

        // deleteCustomCommand unlinks ALL action.customPaths BEFORE resetting all three keys on each path
        filesAction = backend.readCatalogEntry(customEntry).actions.find(a => a.customName === 'File Manager');
        harness.clearEventLog();
        backend.deleteCustomCommand(filesAction);

        assertDeepEqual(harness.readRawList(), [p0, p2]);
        const deleteUnlinkIdx = harness.eventLog.findIndex(
            e => e.type === 'set_strv' && e.key === 'custom-keybindings'
        );
        assert(deleteUnlinkIdx !== -1, 'expected custom-keybindings set_strv on delete');

        const resetsBeforeUnlink = harness.eventLog.slice(0, deleteUnlinkIdx).filter(e => e.type === 'reset');
        assertEqual(resetsBeforeUnlink.length, 0, 'must unlink all paths before resetting keys');

        for (const removedPath of [p1, p3]) {
            const resetKeys = harness.eventLog
                .slice(deleteUnlinkIdx + 1)
                .filter(e => e.type === 'reset' && e.path === removedPath)
                .map(e => e.key);
            assertDeepEqual(resetKeys.sort(), ['binding', 'command', 'name']);
        }

        // Create with multiple bindings -> allocates smallest unused paths (p1, p3), deduplicates aliases, writes before linking
        harness.clearEventLog();
        const multiCreatedPath = backend.createCustomCommand(
            'Terminal',
            'ptyxis',
            ['<Super>t', '<Ctrl><Alt>t', '<Control><Alt>T']
        );
        assertEqual(multiCreatedPath, p1);
        assertEqual(harness.readRawEntry(p1).binding, '<Super>t');
        assertEqual(harness.readRawEntry(p3).binding, '<Ctrl><Alt>t');
        assertDeepEqual(harness.readRawList(), [p0, p2, p1, p3]);

        const multiLinkIdx = harness.eventLog.findIndex(
            e => e.type === 'set_strv' && e.key === 'custom-keybindings'
        );
        for (const allocatedPath of [p1, p3]) {
            const writes = harness.eventLog
                .slice(0, multiLinkIdx)
                .filter(e => e.type === 'set_string' && e.path === allocatedPath)
                .map(e => e.key);
            assertDeepEqual(writes.sort(), ['binding', 'command', 'name']);
        }
    });

    suite.test('rejects invalid custom command mutations and resetKey on custom-multi actions', () => {
        const harness = createMockGSettingsHarness();
        const p0 = customPath(0);
        const customEntry = getCustomCatalogEntry();

        harness.seedCustomList([p0]);
        harness.seedCustomEntry(p0, {name: 'Terminal', command: 'ptyxis', binding: '<Super>t'});

        const backend = new GSettingsBackend(harness.schemaSource, harness.settingsFactory);
        const customAction = backend.readCatalogEntry(customEntry).actions[0];

        let resetErr = '';
        try {
            backend.resetKey(customAction);
        } catch (err) {
            resetErr = err.message;
        }
        assert(resetErr.includes('not a writable multi-binding'), `expected resetKey guard error, got: ${resetErr}`);

        let emptyCreateErr = '';
        try {
            backend.createCustomCommand('   ', 'ptyxis', []);
        } catch (err) {
            emptyCreateErr = err.message;
        }
        assert(emptyCreateErr.includes('non-empty'), `expected createCustomCommand validation error, got: ${emptyCreateErr}`);

        const nonCustomAction = {
            ...customAction,
            capability: CAPABILITIES.MULTI,
            path: null,
            customPaths: [],
            customName: null,
            valueType: 'as',
        };
        let updateErr = '';
        try {
            backend.updateCustomCommand(nonCustomAction, 'X', 'x');
        } catch (err) {
            updateErr = err.message;
        }
        assert(updateErr.includes('not a custom command'), `expected updateCustomCommand guard error, got: ${updateErr}`);

        let deleteErr = '';
        try {
            backend.deleteCustomCommand(nonCustomAction);
        } catch (err) {
            deleteErr = err.message;
        }
        assert(deleteErr.includes('not a custom command'), `expected deleteCustomCommand guard error, got: ${deleteErr}`);
    });

    suite.test('rejects adding multiple bindings to incomplete custom entries while allowing clearing or single update', () => {
        const harness = createMockGSettingsHarness();
        const p0 = customPath(0);
        const p1 = customPath(1);
        const customEntry = getCustomCatalogEntry();

        harness.seedCustomList([p0, p1]);
        harness.seedCustomEntry(p0, {name: '', command: 'ptyxis', binding: '<Super>1'});
        harness.seedCustomEntry(p1, {name: 'Draft', command: '', binding: '<Super>2'});

        const backend = new GSettingsBackend(harness.schemaSource, harness.settingsFactory);
        const [unnamedAction, noCmdAction] = backend.readCatalogEntry(customEntry).actions;

        harness.clearEventLog();

        let unnamedErr = '';
        try {
            backend.writeBindings(unnamedAction, ['<Super>1', '<Super>3']);
        } catch (err) {
            unnamedErr = err.message;
        }
        assert(unnamedErr.includes('Incomplete custom command'), `expected incomplete guard for empty name, got: ${unnamedErr}`);

        let noCmdErr = '';
        try {
            backend.writeBindings(noCmdAction, ['<Super>2', '<Super>4']);
        } catch (err) {
            noCmdErr = err.message;
        }
        assert(noCmdErr.includes('Incomplete custom command'), `expected incomplete guard for empty command, got: ${noCmdErr}`);

        assertEqual(harness.eventLog.length, 0, 'rejected multi-binding write must not mutate GSettings');
        assertDeepEqual(harness.readRawList(), [p0, p1]);

        // Clearing the existing binding (0 bindings) and updating a single binding (1 binding) still work
        backend.writeBindings(unnamedAction, []);
        assertEqual(harness.readRawEntry(p0).binding, '');
        assertEqual(harness.readRawEntry(p0).name, '');
        assertEqual(harness.readRawEntry(p0).command, 'ptyxis');

        backend.writeBindings(noCmdAction, ['<Super>5']);
        assertEqual(harness.readRawEntry(p1).binding, '<Super>5');
        assertEqual(harness.readRawEntry(p1).name, 'Draft');
        assertEqual(harness.readRawEntry(p1).command, '');
        assertDeepEqual(harness.readRawList(), [p0, p1]);
    });

    suite.test('watches active custom child paths, re-syncs on list change, and disconnects all signals on dispose', () => {
        const harness = createMockGSettingsHarness();
        const p0 = customPath(0);
        const p1 = customPath(1);
        const customEntry = getCustomCatalogEntry();

        harness.seedCustomList([p0]);
        harness.seedCustomEntry(p0, {name: 'Terminal', command: 'ptyxis', binding: '<Super>t'});
        harness.seedCustomEntry(p1, {name: 'Editor', command: 'gedit', binding: '<Super>e'});

        const backend = new GSettingsBackend(harness.schemaSource, harness.settingsFactory);
        let notifications = 0;

        harness.clearEventLog();
        const dispose = backend.watchCatalog([customEntry], () => {
            notifications++;
        });

        // Both parent and initial child p0 are connected
        assertEqual(harness.activeConnections.size, 2);

        // Emitting changed on child p0 triggers onChange
        harness.emit(CUSTOM_SCHEMA_ID, p0, 'binding');
        assertEqual(notifications, 1);

        // Adding p1 to custom-keybindings re-syncs child watchers and triggers onChange
        harness.seedCustomList([p0, p1]);
        harness.emit(MEDIA_KEYS_SCHEMA_ID, null, 'custom-keybindings');
        assertEqual(notifications, 2);
        assertEqual(harness.activeConnections.size, 3);

        // Emitting changed on newly added child p1 triggers onChange
        harness.emit(CUSTOM_SCHEMA_ID, p1, 'name');
        assertEqual(notifications, 3);

        // Removing p0 from custom-keybindings disconnects p0's child watcher
        harness.seedCustomList([p1]);
        harness.emit(MEDIA_KEYS_SCHEMA_ID, null, 'custom-keybindings');
        assertEqual(notifications, 4);
        assertEqual(harness.activeConnections.size, 2);

        // Old p0 no longer triggers onChange
        harness.emit(CUSTOM_SCHEMA_ID, p0, 'binding');
        assertEqual(notifications, 4);

        // Disposing disconnects all remaining parent + child signals
        dispose();
        assertEqual(harness.activeConnections.size, 0);

        harness.emit(CUSTOM_SCHEMA_ID, p1, 'binding');
        harness.emit(MEDIA_KEYS_SCHEMA_ID, null, 'custom-keybindings');
        assertEqual(notifications, 4);

        // Safe idempotent dispose
        dispose();
    });

    suite.test('returns unavailable result when reading custom-keybindings list throws', () => {
        const harness = createMockGSettingsHarness();
        const throwingSettingsFactory = (schema, path) => {
            const settings = harness.settingsFactory(schema, path);
            const schemaId = schema.get_id ? schema.get_id() : schema._schemaId;
            if (schemaId === MEDIA_KEYS_SCHEMA_ID) {
                return {
                    ...settings,
                    get_strv() {
                        throw new Error('simulated dconf read failure');
                    },
                };
            }
            return settings;
        };

        const backend = new GSettingsBackend(harness.schemaSource, throwingSettingsFactory);
        const result = backend.readCatalogEntry(getCustomCatalogEntry());

        assertEqual(result.available, false);
        assertDeepEqual(result.actions, []);
        assert(
            typeof result.error === 'string' &&
                result.error.includes('custom-keybindings') &&
                result.error.includes('simulated dconf read failure'),
            `expected descriptive read error, got: ${result.error}`
        );
    });

    return suite;
}
