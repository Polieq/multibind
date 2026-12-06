import GLib from 'gi://GLib?version=2.0';

import {
    createBanner,
    createShortcutLabel,
    createWrapBox,
    setBannerTitle,
    supportsBannerUseMarkup,
} from '../dist/ui/compat.js';
import {TestSuite, assert, assertDeepEqual, assertEqual} from './testHarness.js';

export function buildCompatSuite() {
    const suite = new TestSuite('compat');

    suite.test('supportsBannerUseMarkup detects set_use_markup on prototype', () => {
        assertEqual(supportsBannerUseMarkup({set_use_markup() {}}), true);
        assertEqual(supportsBannerUseMarkup({}), false);
        assertEqual(supportsBannerUseMarkup(null), false);
        assertEqual(supportsBannerUseMarkup(undefined), false);
    });

    suite.test('createShortcutLabel prefers Adw.ShortcutLabel when available', () => {
        const calls = [];
        class MockAdwShortcutLabel {
            constructor(props) {
                calls.push({kind: 'adw', props});
                this.props = props;
            }
        }
        class MockGtkShortcutLabel {
            constructor(props) {
                calls.push({kind: 'gtk', props});
            }
        }

        const widget = createShortcutLabel(
            {
                accelerator: '<Super>t',
                disabledText: 'Disabled',
                valign: 3,
                marginTop: 6,
                marginBottom: 6,
            },
            {
                Adw: {ShortcutLabel: MockAdwShortcutLabel},
                Gtk: {ShortcutLabel: MockGtkShortcutLabel},
            }
        );

        assert(widget instanceof MockAdwShortcutLabel);
        assertEqual(calls.length, 1);
        assertDeepEqual(calls[0], {
            kind: 'adw',
            props: {
                accelerator: '<Super>t',
                disabled_text: 'Disabled',
                valign: 3,
                margin_top: 6,
                margin_bottom: 6,
            },
        });
    });

    suite.test('createShortcutLabel falls back to Gtk.ShortcutLabel when Adw.ShortcutLabel is absent', () => {
        const calls = [];
        class MockGtkShortcutLabel {
            constructor(props) {
                calls.push(props);
                this.props = props;
            }
        }

        const widget = createShortcutLabel(
            {
                accelerator: '<Primary><Alt>Delete',
                disabledText: 'None',
                halign: 3,
            },
            {
                Adw: {},
                Gtk: {ShortcutLabel: MockGtkShortcutLabel},
            }
        );

        assert(widget instanceof MockGtkShortcutLabel);
        assertDeepEqual(calls, [
            {
                accelerator: '<Primary><Alt>Delete',
                disabled_text: 'None',
                halign: 3,
            },
        ]);
    });

    suite.test('createShortcutLabel falls back to Gtk.Label with set_accelerator when both are absent', () => {
        class MockGtkLabel {
            constructor(props) {
                this.props = props;
                this.label = props.label;
            }
            set_label(next) {
                this.label = next;
            }
        }

        const widget = createShortcutLabel(
            {
                accelerator: '',
                disabledText: 'None',
                valign: 3,
            },
            {
                Adw: {},
                Gtk: {Label: MockGtkLabel},
            }
        );

        assert(widget instanceof MockGtkLabel);
        assertEqual(widget.label, 'None');
        assertEqual(typeof widget.set_accelerator, 'function');
        widget.set_accelerator('<Super>Return');
        assertEqual(widget.label, '<Super>Return');
        widget.set_accelerator('');
        assertEqual(widget.label, 'None');
    });

    suite.test('createBanner passes use_markup: false when supported and avoids escaping', () => {
        const calls = [];
        class MockBanner {
            constructor(props) {
                calls.push(props);
            }
            set_use_markup() {}
        }

        const raw = 'Command "a && b" <unsafe>';
        createBanner(
            {title: raw, revealed: true},
            {Adw: {Banner: MockBanner}, GLib}
        );

        assertDeepEqual(calls, [
            {
                title: raw,
                revealed: true,
                use_markup: false,
            },
        ]);
    });

    suite.test('createBanner escapes Pango markup and omits use_markup on libadwaita < 1.7', () => {
        const calls = [];
        class MockLegacyBanner {
            constructor(props) {
                calls.push(props);
            }
        }

        const raw = 'Command "a && b" <unsafe>';
        createBanner(
            {title: raw, revealed: false},
            {Adw: {Banner: MockLegacyBanner}, GLib}
        );

        assertEqual(calls.length, 1);
        assertEqual('use_markup' in calls[0], false);
        assertEqual(calls[0].revealed, false);
        assertEqual(calls[0].title, GLib.markup_escape_text(raw, -1));
    });

    suite.test('setBannerTitle escapes title only when use_markup is unsupported', () => {
        const titles = [];
        const banner = {
            set_title(value) {
                titles.push(value);
            },
        };

        class ModernBanner {
            set_use_markup() {}
        }
        class LegacyBanner {}

        const raw = 'A & B <tag>';
        setBannerTitle(banner, raw, {Adw: {Banner: ModernBanner}, GLib});
        setBannerTitle(banner, raw, {Adw: {Banner: LegacyBanner}, GLib});

        assertDeepEqual(titles, [raw, GLib.markup_escape_text(raw, -1)]);
    });

    suite.test('createWrapBox uses Adw.WrapBox when present and falls back to horizontal Gtk.Box', () => {
        const wrapCalls = [];
        class MockWrapBox {
            constructor(props) {
                wrapCalls.push(props);
            }
        }
        const boxCalls = [];
        class MockGtkBox {
            constructor(props) {
                boxCalls.push(props);
            }
        }

        const mockGtk = {
            Box: MockGtkBox,
            Orientation: {HORIZONTAL: 0},
        };

        const modern = createWrapBox(
            {childSpacing: 8, lineSpacing: 6, valign: 3, marginTop: 4, marginBottom: 4},
            {Adw: {WrapBox: MockWrapBox}, Gtk: mockGtk}
        );
        assert(modern instanceof MockWrapBox);
        assertDeepEqual(wrapCalls, [
            {
                child_spacing: 8,
                line_spacing: 6,
                valign: 3,
                margin_top: 4,
                margin_bottom: 4,
            },
        ]);

        const legacy = createWrapBox(
            {childSpacing: 8, lineSpacing: 6, valign: 3, marginTop: 4, marginBottom: 4},
            {Adw: {}, Gtk: mockGtk}
        );
        assert(legacy instanceof MockGtkBox);
        assertDeepEqual(boxCalls, [
            {
                orientation: 0,
                spacing: 8,
                valign: 3,
                margin_top: 4,
                margin_bottom: 4,
            },
        ]);
    });

    return suite;
}
