import {
    BACKUP_FORMAT,
    BACKUP_VERSION,
    createBackup,
    parseBackup,
    serializeBackup,
} from '../dist/core/backupCodec.js';
import {CAPABILITIES, createActionRecord} from '../dist/core/keybindingModel.js';
import {TestSuite, assert, assertDeepEqual, assertEqual} from './testHarness.js';

export function buildBackupCodecSuite() {
    const suite = new TestSuite('backupCodec');

    suite.test('exports only multi-binding actions sorted deterministically and round-trips cleanly', () => {
        const snapshot = {
            groups: [],
            actions: [
                createActionRecord({
                    schemaId: 'org.gnome.shell.keybindings',
                    groupId: 'shell',
                    groupTitle: 'GNOME Shell',
                    key: 'toggle-overview',
                    bindings: ['<Super>s'],
                    defaultBindings: ['<Super>s'],
                    capability: CAPABILITIES.MULTI,
                    valueType: 'as',
                }),
                createActionRecord({
                    schemaId: 'org.gnome.desktop.wm.keybindings',
                    groupId: 'wm',
                    groupTitle: 'Window Management',
                    key: 'close',
                    bindings: ['<Alt>F4', '<Super>q'],
                    defaultBindings: ['<Alt>F4'],
                    capability: CAPABILITIES.MULTI,
                    valueType: 'as',
                }),
                createActionRecord({
                    schemaId: 'org.gnome.settings-daemon.plugins.media-keys',
                    groupId: 'media-keys',
                    groupTitle: 'Media & System Keys',
                    key: 'volume-up-static',
                    bindings: ['XF86AudioRaiseVolume'],
                    defaultBindings: ['XF86AudioRaiseVolume'],
                    capability: CAPABILITIES.STATIC_READONLY,
                    valueType: 'as',
                }),
                createActionRecord({
                    schemaId: 'org.gnome.settings-daemon.plugins.media-keys.custom-keybinding',
                    groupId: 'custom',
                    groupTitle: 'Custom',
                    key: 'binding',
                    path: '/custom/0/',
                    bindings: ['<Super>t'],
                    defaultBindings: [],
                    capability: CAPABILITIES.SINGLE,
                    valueType: 's',
                }),
            ],
            conflicts: {
                byAccelerator: new Map(),
                byActionId: new Map(),
                totalConflictingAccelerators: 0,
                totalAffectedActions: 0,
            },
            stats: {
                totalActions: 4,
                multiCapable: 2,
                singleOnly: 1,
                staticReadonly: 1,
                assignedMultiple: 1,
                conflictingAccelerators: 0,
                affectedActions: 0,
            },
        };

        const backup = createBackup(snapshot, '2026-12-04T00:00:00.000Z');
        assertEqual(backup.format, BACKUP_FORMAT);
        assertEqual(backup.version, BACKUP_VERSION);
        assertEqual(backup.exportedAt, '2026-12-04T00:00:00.000Z');
        assertEqual(backup.entries.length, 2);
        assertEqual(backup.entries[0].schemaId, 'org.gnome.desktop.wm.keybindings');
        assertEqual(backup.entries[0].key, 'close');
        assertDeepEqual(backup.entries[0].bindings, ['<Alt>F4', '<Super>q']);
        assertEqual(backup.entries[1].schemaId, 'org.gnome.shell.keybindings');

        const json = serializeBackup(snapshot, '2026-12-04T00:00:00.000Z');
        const parsed = parseBackup(json);
        assertEqual(parsed.ok, true);
        assertDeepEqual(parsed.backup, backup);
    });

    suite.test('sanitizes disabled entries and deduplicates normalized bindings during parse', () => {
        const raw = JSON.stringify({
            format: BACKUP_FORMAT,
            version: BACKUP_VERSION,
            exportedAt: '2026-12-04T00:00:00.000Z',
            entries: [
                {
                    schemaId: 'org.gnome.desktop.wm.keybindings',
                    key: 'close',
                    bindings: ['<Control>q', '<Ctrl>Q', 'disabled', '   ', '<Alt>F4'],
                },
            ],
        });

        const parsed = parseBackup(raw);
        assertEqual(parsed.ok, true);
        assertDeepEqual(parsed.backup.entries[0].bindings, ['<Control>q', '<Alt>F4']);
    });

    suite.test('rejects malformed JSON, unsupported versions, invalid entries, and duplicate keys', () => {
        assertEqual(parseBackup('{not valid json').ok, false);
        assertEqual(parseBackup(JSON.stringify({format: 'other', version: 1, entries: []})).ok, false);
        assertEqual(parseBackup(JSON.stringify({format: BACKUP_FORMAT, version: 99, entries: []})).ok, false);
        assertEqual(parseBackup(JSON.stringify({format: BACKUP_FORMAT, version: 1, entries: 'nope'})).ok, false);

        const badEntry = parseBackup(JSON.stringify({
            format: BACKUP_FORMAT,
            version: 1,
            entries: [{schemaId: '', key: 'close', bindings: []}],
        }));
        assertEqual(badEntry.ok, false);

        const badBindings = parseBackup(JSON.stringify({
            format: BACKUP_FORMAT,
            version: 1,
            entries: [{schemaId: 'org.gnome.desktop.wm.keybindings', key: 'close', bindings: [123]}],
        }));
        assertEqual(badBindings.ok, false);

        const dupKeys = parseBackup(JSON.stringify({
            format: BACKUP_FORMAT,
            version: 1,
            entries: [
                {schemaId: 'org.gnome.desktop.wm.keybindings', key: 'close', bindings: ['<Alt>F4']},
                {schemaId: 'org.gnome.desktop.wm.keybindings', key: 'close', bindings: ['<Super>q']},
            ],
        }));
        assertEqual(dupKeys.ok, false);
        assert(dupKeys.error.toLowerCase().includes('duplicate'), 'expected duplicate entry error');
    });

    return suite;
}
