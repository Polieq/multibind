import {GSettingsBackend} from '../dist/core/gsettingsBackend.js';
import {CAPABILITIES, createActionRecord} from '../dist/core/keybindingModel.js';
import {KeybindingService} from '../dist/core/keybindingService.js';
import {TestSuite, assert, assertEqual} from './testHarness.js';

class MockBackend {
    constructor(entriesByGroup) {
        this._entriesByGroup = entriesByGroup;
    }

    readCatalogEntry(entry) {
        return this._entriesByGroup[entry.groupId] ?? {
            available: false,
            actions: [],
            error: `Missing schema: ${entry.schemaId}`,
        };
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

    return suite;
}
