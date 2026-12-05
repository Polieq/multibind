import {
    BACKUP_FORMAT,
    BACKUP_VERSION,
    MAX_ACCELERATOR_LENGTH,
    MAX_BACKUP_CUSTOM_COMMANDS,
    MAX_BACKUP_ENTRIES,
    MAX_BACKUP_FILE_BYTES,
    MAX_BINDINGS_PER_ENTRY,
    MAX_CUSTOM_FIELD_LENGTH,
    createBackup,
    hasUnsafeControlOrBidiChars,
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
                customCommands: 0,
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
            customCommands: [],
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

    suite.test('exports v2 backups with sorted complete customCommands and omits incomplete custom entries', () => {
        const customSchema = 'org.gnome.settings-daemon.plugins.media-keys.custom-keybinding';
        const snapshot = {
            groups: [],
            actions: [
                createActionRecord({
                    schemaId: 'org.gnome.desktop.wm.keybindings',
                    groupId: 'wm',
                    groupTitle: 'Window Management',
                    key: 'close',
                    bindings: ['<Alt>F4'],
                    defaultBindings: ['<Alt>F4'],
                    capability: CAPABILITIES.MULTI,
                    valueType: 'as',
                }),
                createActionRecord({
                    schemaId: customSchema,
                    groupId: 'custom',
                    groupTitle: 'Custom Shortcuts',
                    key: 'binding',
                    path: '/custom/0/',
                    customPaths: ['/custom/0/'],
                    customName: 'Zed',
                    command: 'zed',
                    bindings: ['<Super>z'],
                    defaultBindings: [],
                    capability: CAPABILITIES.CUSTOM_MULTI,
                    valueType: 's',
                }),
                createActionRecord({
                    schemaId: customSchema,
                    groupId: 'custom',
                    groupTitle: 'Custom Shortcuts',
                    key: 'binding',
                    path: '/custom/1/',
                    customPaths: ['/custom/1/', '/custom/2/'],
                    customName: 'App',
                    command: 'app-b',
                    bindings: ['<Control>a', '<Ctrl>A', 'disabled', '<Super>b'],
                    defaultBindings: [],
                    capability: CAPABILITIES.CUSTOM_MULTI,
                    valueType: 's',
                }),
                createActionRecord({
                    schemaId: customSchema,
                    groupId: 'custom',
                    groupTitle: 'Custom Shortcuts',
                    key: 'binding',
                    path: '/custom/3/',
                    customPaths: ['/custom/3/'],
                    customName: 'App',
                    command: 'app-a',
                    bindings: [],
                    defaultBindings: [],
                    capability: CAPABILITIES.CUSTOM_MULTI,
                    valueType: 's',
                }),
                createActionRecord({
                    schemaId: customSchema,
                    groupId: 'custom',
                    groupTitle: 'Custom Shortcuts',
                    key: 'binding',
                    path: '/custom/4/',
                    customPaths: ['/custom/4/'],
                    customName: '',
                    command: 'orphan-cmd',
                    bindings: ['<Super>1'],
                    defaultBindings: [],
                    capability: CAPABILITIES.CUSTOM_MULTI,
                    valueType: 's',
                }),
                createActionRecord({
                    schemaId: customSchema,
                    groupId: 'custom',
                    groupTitle: 'Custom Shortcuts',
                    key: 'binding',
                    path: '/custom/5/',
                    customPaths: ['/custom/5/'],
                    customName: 'NoCmd',
                    command: '   ',
                    bindings: ['<Super>2'],
                    defaultBindings: [],
                    capability: CAPABILITIES.CUSTOM_MULTI,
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
                totalActions: 6,
                multiCapable: 1,
                customCommands: 5,
                singleOnly: 0,
                staticReadonly: 0,
                assignedMultiple: 1,
                conflictingAccelerators: 0,
                affectedActions: 0,
            },
        };

        assertEqual(BACKUP_VERSION, 2);
        const backup = createBackup(snapshot, '2026-12-04T12:00:00.000Z');
        assertEqual(backup.version, 2);
        assertEqual(backup.entries.length, 1);
        assertDeepEqual(backup.customCommands, [
            {name: 'App', command: 'app-a', bindings: []},
            {name: 'App', command: 'app-b', bindings: ['<Control>a', '<Super>b']},
            {name: 'Zed', command: 'zed', bindings: ['<Super>z']},
        ]);

        const json = serializeBackup(snapshot, '2026-12-04T12:00:00.000Z');
        const parsed = parseBackup(json);
        assertEqual(parsed.ok, true);
        assertDeepEqual(parsed.backup, backup);
    });

    suite.test('accepts v1 payloads with empty customCommands and valid v2 payloads with customCommands', () => {
        const v1Json = JSON.stringify({
            format: BACKUP_FORMAT,
            version: 1,
            exportedAt: '2026-12-04T00:00:00.000Z',
            entries: [
                {
                    schemaId: 'org.gnome.desktop.wm.keybindings',
                    key: 'close',
                    bindings: ['<Alt>F4'],
                },
            ],
        });

        const parsedV1 = parseBackup(v1Json);
        assertEqual(parsedV1.ok, true);
        assertEqual(parsedV1.backup.version, 1);
        assertEqual(parsedV1.backup.entries.length, 1);
        assertDeepEqual(parsedV1.backup.customCommands, []);

        const v2Json = JSON.stringify({
            format: BACKUP_FORMAT,
            version: 2,
            exportedAt: '2026-12-04T12:00:00.000Z',
            entries: [],
            customCommands: [
                {
                    name: ' Terminal ',
                    command: ' ptyxis ',
                    bindings: ['<Control><Alt>t', '<Ctrl><Alt>T', 'disabled', '<Super>t'],
                },
            ],
        });

        const parsedV2 = parseBackup(v2Json);
        assertEqual(parsedV2.ok, true);
        assertEqual(parsedV2.backup.version, 2);
        assertDeepEqual(parsedV2.backup.customCommands, [
            {
                name: 'Terminal',
                command: 'ptyxis',
                bindings: ['<Control><Alt>t', '<Super>t'],
            },
        ]);
    });

    suite.test('rejects invalid v2 customCommands payloads and unsupported version 3', () => {
        const unsupportedV3 = parseBackup(JSON.stringify({
            format: BACKUP_FORMAT,
            version: 3,
            entries: [],
            customCommands: [],
        }));
        assertEqual(unsupportedV3.ok, false);

        const missingCustom = parseBackup(JSON.stringify({
            format: BACKUP_FORMAT,
            version: 2,
            entries: [],
        }));
        assertEqual(missingCustom.ok, false);

        const nonArrayCustom = parseBackup(JSON.stringify({
            format: BACKUP_FORMAT,
            version: 2,
            entries: [],
            customCommands: 'nope',
        }));
        assertEqual(nonArrayCustom.ok, false);

        const nonObjectItem = parseBackup(JSON.stringify({
            format: BACKUP_FORMAT,
            version: 2,
            entries: [],
            customCommands: ['bad'],
        }));
        assertEqual(nonObjectItem.ok, false);

        const emptyName = parseBackup(JSON.stringify({
            format: BACKUP_FORMAT,
            version: 2,
            entries: [],
            customCommands: [{name: '   ', command: 'ptyxis', bindings: []}],
        }));
        assertEqual(emptyName.ok, false);

        const emptyCommand = parseBackup(JSON.stringify({
            format: BACKUP_FORMAT,
            version: 2,
            entries: [],
            customCommands: [{name: 'Terminal', command: '', bindings: []}],
        }));
        assertEqual(emptyCommand.ok, false);

        const nonArrayBindings = parseBackup(JSON.stringify({
            format: BACKUP_FORMAT,
            version: 2,
            entries: [],
            customCommands: [{name: 'Terminal', command: 'ptyxis', bindings: '<Super>t'}],
        }));
        assertEqual(nonArrayBindings.ok, false);

        const nonStringBinding = parseBackup(JSON.stringify({
            format: BACKUP_FORMAT,
            version: 2,
            entries: [],
            customCommands: [{name: 'Terminal', command: 'ptyxis', bindings: [123]}],
        }));
        assertEqual(nonStringBinding.ok, false);

        const dupCustom = parseBackup(JSON.stringify({
            format: BACKUP_FORMAT,
            version: 2,
            entries: [],
            customCommands: [
                {name: 'Terminal', command: 'ptyxis', bindings: ['<Super>t']},
                {name: ' Terminal ', command: ' ptyxis ', bindings: ['<Ctrl><Alt>t']},
            ],
        }));
        assertEqual(dupCustom.ok, false);
        assert(
            dupCustom.error.toLowerCase().includes('duplicate'),
            'expected duplicate custom command error'
        );

        const sameNameDiffCmd = parseBackup(JSON.stringify({
            format: BACKUP_FORMAT,
            version: 2,
            entries: [],
            customCommands: [
                {name: 'a:b', command: 'c', bindings: ['<Super>1']},
                {name: 'a', command: 'b:c', bindings: ['<Super>2']},
            ],
        }));
        assertEqual(sameNameDiffCmd.ok, true);
    });

    suite.test('hasUnsafeControlOrBidiChars flags control bytes and BiDi overrides while allowing UTF-8', () => {
        assertEqual(hasUnsafeControlOrBidiChars('ptyxis --new-window'), false);
        assertEqual(hasUnsafeControlOrBidiChars('Özel Komut — Запуск'), false);
        assertEqual(hasUnsafeControlOrBidiChars('cmd\0hidden'), true);
        assertEqual(hasUnsafeControlOrBidiChars('cmd\nrm -rf /'), true);
        assertEqual(hasUnsafeControlOrBidiChars('cmd\r\nfoo'), true);
        assertEqual(hasUnsafeControlOrBidiChars('safe \u202e evil'), true);
        assertEqual(hasUnsafeControlOrBidiChars('safe \u2066 evil'), true);
        assertEqual(hasUnsafeControlOrBidiChars('safe \u200f evil'), true);
        assertEqual(hasUnsafeControlOrBidiChars('safe \u061c evil'), true);
    });

    suite.test('rejects control characters and BiDi spoofing in entries, custom commands, and bindings', () => {
        const payloads = [
            {
                entries: [{schemaId: 'org.gnome.wm\0bad', key: 'close', bindings: []}],
                customCommands: [],
            },
            {
                entries: [{schemaId: 'org.gnome.wm', key: 'close\nfoo', bindings: []}],
                customCommands: [],
            },
            {
                entries: [{schemaId: 'org.gnome.wm', key: 'close', bindings: ['<Alt>F4\u202e']}],
                customCommands: [],
            },
            {
                entries: [],
                customCommands: [{name: 'Term\0', command: 'ptyxis', bindings: []}],
            },
            {
                entries: [],
                customCommands: [{name: 'Term', command: 'ptyxis\nwhoami', bindings: []}],
            },
            {
                entries: [],
                customCommands: [{name: 'Term', command: 'echo \u202e hidden', bindings: []}],
            },
            {
                entries: [],
                customCommands: [{name: 'Term', command: 'ptyxis', bindings: ['<Super>t\x1b']}],
            },
        ];

        for (const payload of payloads) {
            const res = parseBackup(JSON.stringify({
                format: BACKUP_FORMAT,
                version: 2,
                ...payload,
            }));
            assertEqual(res.ok, false, `expected unsafe payload to fail: ${JSON.stringify(payload)}`);
        }
    });

    suite.test('enforces size, entry count, custom command count, binding count, and field length caps', () => {
        const oversizedJson = ' '.repeat(MAX_BACKUP_FILE_BYTES + 1);
        assertEqual(parseBackup(oversizedJson).ok, false);

        const tooManyEntries = Array.from({length: MAX_BACKUP_ENTRIES + 1}, (_, i) => ({
            schemaId: 'org.gnome.desktop.wm.keybindings',
            key: `k-${i}`,
            bindings: [],
        }));
        assertEqual(
            parseBackup(JSON.stringify({
                format: BACKUP_FORMAT,
                version: 2,
                entries: tooManyEntries,
                customCommands: [],
            })).ok,
            false
        );

        const tooManyCustom = Array.from({length: MAX_BACKUP_CUSTOM_COMMANDS + 1}, (_, i) => ({
            name: `Cmd ${i}`,
            command: `echo ${i}`,
            bindings: [],
        }));
        assertEqual(
            parseBackup(JSON.stringify({
                format: BACKUP_FORMAT,
                version: 2,
                entries: [],
                customCommands: tooManyCustom,
            })).ok,
            false
        );

        const tooManyBindings = Array.from(
            {length: MAX_BINDINGS_PER_ENTRY + 1},
            (_, i) => `<Super>F${i + 1}`
        );
        assertEqual(
            parseBackup(JSON.stringify({
                format: BACKUP_FORMAT,
                version: 2,
                entries: [],
                customCommands: [{name: 'Flood', command: 'echo hi', bindings: tooManyBindings}],
            })).ok,
            false
        );

        const tooLongCommand = parseBackup(JSON.stringify({
            format: BACKUP_FORMAT,
            version: 2,
            entries: [],
            customCommands: [
                {name: 'Long', command: 'a'.repeat(MAX_CUSTOM_FIELD_LENGTH + 1), bindings: []},
            ],
        }));
        assertEqual(tooLongCommand.ok, false);

        const tooLongAccel = parseBackup(JSON.stringify({
            format: BACKUP_FORMAT,
            version: 2,
            entries: [
                {
                    schemaId: 'org.gnome.desktop.wm.keybindings',
                    key: 'close',
                    bindings: ['<Super>' + 'a'.repeat(MAX_ACCELERATOR_LENGTH)],
                },
            ],
            customCommands: [],
        }));
        assertEqual(tooLongAccel.ok, false);
    });

    return suite;
}
