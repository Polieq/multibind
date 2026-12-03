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

    return suite;
}
