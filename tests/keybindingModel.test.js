import {
    CAPABILITIES,
    areBindingsEqual,
    createActionRecord,
    humanizeKeyName,
    normalizeAccelerator,
    sanitizeBindings,
} from '../dist/core/keybindingModel.js';
import {TestSuite, assertEqual, assertDeepEqual} from './testHarness.js';

export function buildKeybindingModelSuite() {
    const suite = new TestSuite('keybindingModel');

    suite.test('normalizes modifier ordering and aliases consistently', () => {
        assertEqual(
            normalizeAccelerator('<Shift><Super>Escape'),
            '<Shift><Super>Escape'
        );
        assertEqual(
            normalizeAccelerator('<Super><Shift>Escape'),
            '<Shift><Super>Escape'
        );
        assertEqual(
            normalizeAccelerator('<Ctrl><Alt>T'),
            '<Control><Alt>t'
        );
        assertEqual(
            normalizeAccelerator('<Primary><Mod1>t'),
            '<Control><Alt>t'
        );
    });

    suite.test('returns empty string for empty or disabled bindings', () => {
        assertEqual(normalizeAccelerator(''), '');
        assertEqual(normalizeAccelerator('   '), '');
        assertEqual(normalizeAccelerator('disabled'), '');
        assertEqual(normalizeAccelerator('Disabled'), '');
        assertEqual(normalizeAccelerator(null), '');
    });

    suite.test('sanitizes binding arrays and single strings', () => {
        assertDeepEqual(
            sanitizeBindings(['<Super>p', '', 'disabled', ' XF86Display ']),
            ['<Super>p', 'XF86Display']
        );
        assertDeepEqual(sanitizeBindings('disabled'), []);
        assertDeepEqual(sanitizeBindings('<Alt>F4'), ['<Alt>F4']);
    });

    suite.test('compares binding lists using normalized forms', () => {
        assertEqual(
            areBindingsEqual(['<Super><Shift>a'], ['<Shift><Super>A']),
            true
        );
        assertEqual(
            areBindingsEqual(['<Super>a'], ['<Super>a', '<Super>b']),
            false
        );
    });

    suite.test('compares binding lists independent of order', () => {
        assertEqual(
            areBindingsEqual(['<Control>a', '<Control>b'], ['<Control>b', '<Control>a']),
            true
        );
        assertEqual(
            areBindingsEqual(['<Control>a', '<Control>b'], ['<Control>a', '<Control>c']),
            false
        );
        assertEqual(areBindingsEqual([], []), true);
        assertEqual(areBindingsEqual([], ['<Control>a']), false);
        assertEqual(areBindingsEqual(['<Control>a'], []), false);
        assertEqual(areBindingsEqual(['disabled', ''], []), true);
        // Modifier-only strings normalize to empty and are ignored.
        assertEqual(areBindingsEqual(['<Super>'], []), true);
        assertEqual(areBindingsEqual(['<Super>', '<Control>a'], ['<Control>a']), true);
        assertEqual(
            areBindingsEqual(
                ['<Control>a', '<Control>b', '<Super>c'],
                ['<Super>c', '<Control>b', '<Control>a']
            ),
            true
        );
        assertEqual(
            areBindingsEqual(['<Control>a', '<Control>b'], ['<Control>a']),
            false
        );
        // Duplicates collapse, matching computeBindingDiff and parseBackup.
        assertEqual(areBindingsEqual(['<Control>a', '<Primary>A'], ['<Control>a']), true);
    });

    suite.test('humanizes kebab-case keys as fallback titles', () => {
        assertEqual(humanizeKeyName('switch-to-workspace-left'), 'Switch To Workspace Left');
    });

    suite.test('creates standardized ActionRecord and detects modification state', () => {
        const record = createActionRecord({
            schemaId: 'org.gnome.mutter.keybindings',
            groupId: 'mutter',
            groupTitle: 'Mutter Compositor',
            key: 'switch-monitor',
            title: '',
            bindings: ['<Super>p', 'XF86Display'],
            defaultBindings: ['<Super>p'],
            capability: CAPABILITIES.MULTI,
        });

        assertEqual(record.id, 'org.gnome.mutter.keybindings:switch-monitor');
        assertEqual(record.title, 'Switch Monitor');
        assertDeepEqual([...record.bindings], ['<Super>p', 'XF86Display']);
        assertEqual(record.isModified, true);
    });

    suite.test('creates custom-multi ActionRecord with primary path, customPaths, and isModified false', () => {
        assertEqual(CAPABILITIES.CUSTOM_MULTI, 'custom-multi');

        const schemaId = 'org.gnome.settings-daemon.plugins.media-keys.custom-keybinding';
        const record = createActionRecord({
            schemaId,
            groupId: 'custom',
            groupTitle: 'Custom Shortcuts',
            key: 'binding',
            customPaths: ['/p/0/', '/p/1/'],
            customName: 'Terminal',
            command: 'ptyxis',
            bindings: ['<Super>t', '<Ctrl><Alt>t'],
            capability: CAPABILITIES.CUSTOM_MULTI,
            valueType: 's',
        });

        assertEqual(record.path, '/p/0/');
        assertDeepEqual([...record.customPaths], ['/p/0/', '/p/1/']);
        assertEqual(record.customName, 'Terminal');
        assertEqual(record.command, 'ptyxis');
        assertEqual(record.isModified, false);
        assertEqual(record.id, `${schemaId}:/p/0/:binding`);
    });

    suite.test('preserves empty customName distinctly from fallback display title', () => {
        const schemaId = 'org.gnome.settings-daemon.plugins.media-keys.custom-keybinding';
        const record = createActionRecord({
            schemaId,
            groupId: 'custom',
            groupTitle: 'Custom Shortcuts',
            key: 'binding',
            customPaths: ['/p/0/'],
            customName: '',
            command: 'ptyxis',
            bindings: ['<Super>t'],
            capability: CAPABILITIES.CUSTOM_MULTI,
            valueType: 's',
        });

        assertEqual(record.customName, '');
        assertEqual(record.title, 'Binding');
        assertEqual(record.path, '/p/0/');
        assertEqual(record.isModified, false);
    });

    return suite;
}
