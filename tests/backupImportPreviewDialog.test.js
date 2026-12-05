import {
    bindImportConfirmSignals,
    bindPreviewDialogLifecycle,
    buildImportPreviewSummary,
    formatSkippedReason,
    normalizeImportConfirmDecision,
    shouldRequirePreviewForBackup,
} from '../dist/ui/backupImportPreviewDialog.js';
import {TestSuite, assert, assertDeepEqual, assertEqual} from './testHarness.js';

/**
 * Minimal stand-in for Adw.AlertDialog mirroring libadwaita's signal order:
 * AdwDialog::closed always fires before AdwAlertDialog::response.
 */
function createMockAlertDialog() {
    const listeners = new Map();

    return {
        connect(signal, callback) {
            const list = listeners.get(signal) ?? [];
            list.push(callback);
            listeners.set(signal, list);
            return list.length;
        },
        emit(signal, ...args) {
            for (const callback of listeners.get(signal) ?? [])
                callback(this, ...args);
        },
        respondLikeAdwAlertDialog(responseId) {
            this.emit('closed');
            this.emit('response', responseId);
        },
    };
}

export function buildBackupImportPreviewDialogSuite() {
    const suite = new TestSuite('backupImportPreviewDialog');

    suite.test('normalizeImportConfirmDecision maps import, preview, and fallback cancel', () => {
        assertEqual(normalizeImportConfirmDecision('import'), 'import');
        assertEqual(normalizeImportConfirmDecision('preview'), 'preview');
        assertEqual(normalizeImportConfirmDecision('cancel'), 'cancel');
        assertEqual(normalizeImportConfirmDecision('close'), 'cancel');
        assertEqual(normalizeImportConfirmDecision(''), 'cancel');
    });

    suite.test('delivers preview when Adw.AlertDialog emits closed before response', () => {
        const dialog = createMockAlertDialog();
        const decisions = [];

        bindImportConfirmSignals(dialog, decision => decisions.push(decision));
        dialog.respondLikeAdwAlertDialog('preview');

        assertDeepEqual(decisions, ['preview']);
    });

    suite.test('delivers import and cancel when Adw.AlertDialog emits closed before response', () => {
        const d1 = createMockAlertDialog();
        const res1 = [];
        bindImportConfirmSignals(d1, decision => res1.push(decision));
        d1.respondLikeAdwAlertDialog('import');
        assertDeepEqual(res1, ['import']);

        const d2 = createMockAlertDialog();
        const res2 = [];
        bindImportConfirmSignals(d2, decision => res2.push(decision));
        d2.respondLikeAdwAlertDialog('cancel');
        assertDeepEqual(res2, ['cancel']);
    });

    suite.test('ignores duplicate response emissions after first decision', () => {
        const dialog = createMockAlertDialog();
        const decisions = [];

        bindImportConfirmSignals(dialog, decision => decisions.push(decision));
        dialog.respondLikeAdwAlertDialog('preview');
        dialog.emit('response', 'import');

        assertDeepEqual(decisions, ['preview']);
    });

    suite.test('formatSkippedReason maps not-found and not-writable reasons', () => {
        assertEqual(formatSkippedReason('not-found'), 'Not available on this system');
        assertEqual(formatSkippedReason('not-writable'), 'Read-only or single-binding only');
    });

    suite.test(
        'buildImportPreviewSummary includes non-zero sections plus unchanged and skipped counts',
        () => {
            const summary = buildImportPreviewSummary({
                changes: [{action: {}, nextBindings: []}],
                unchanged: [{}, {}],
                skipped: [{schemaId: 's', key: 'k', reason: 'not-found'}],
                customCreates: [{name: 'A', command: 'echo 1 && echo 2', bindings: []}],
                customUpdates: [{action: {}, nextBindings: ['<Super>1']}],
                customUnchanged: [{}],
            });
            assert(summary.includes('1 built-in updated'));
            assert(summary.includes('1 custom created'));
            assert(summary.includes('1 custom updated'));
            assert(summary.includes('3 unchanged'));
            assert(summary.includes('1 skipped'));
        }
    );

    suite.test('shouldRequirePreviewForBackup requires preview whenever new custom commands are created', () => {
        assertEqual(
            shouldRequirePreviewForBackup({
                changes: [{action: {}, nextBindings: []}],
                unchanged: [],
                skipped: [],
                customCreates: [],
                customUpdates: [{action: {}, nextBindings: ['<Super>1']}],
                customUnchanged: [],
            }),
            false
        );
        assertEqual(
            shouldRequirePreviewForBackup({
                changes: [],
                unchanged: [],
                skipped: [],
                customCreates: [{name: 'Shell', command: 'sh -c id', bindings: ['<Super>x']}],
                customUpdates: [],
                customUnchanged: [],
            }),
            true
        );
    });

    suite.test('bindPreviewDialogLifecycle locks first button click during close animation', () => {
        const makeButton = () => {
            const listeners = [];
            return {
                sensitive: true,
                set_sensitive(v) {
                    this.sensitive = v;
                },
                connect(signal, cb) {
                    if (signal === 'clicked')
                        listeners.push(cb);
                },
                click() {
                    for (const cb of listeners)
                        cb();
                },
            };
        };

        const makeDialog = () => {
            const listeners = new Map();
            let closeCalls = 0;
            return {
                get closeCalls() {
                    return closeCalls;
                },
                connect(signal, cb) {
                    const list = listeners.get(signal) ?? [];
                    list.push(cb);
                    listeners.set(signal, list);
                },
                close() {
                    closeCalls++;
                },
                emitClosed() {
                    for (const cb of listeners.get('closed') ?? [])
                        cb();
                },
            };
        };

        // Clicking Cancel then Import before closed must NOT confirm
        const dlg1 = makeDialog();
        const cancel1 = makeButton();
        const import1 = makeButton();
        let confirmed1 = 0;
        let closed1 = 0;
        bindPreviewDialogLifecycle(dlg1, cancel1, import1, {
            onConfirm: () => confirmed1++,
            onClosed: () => closed1++,
        });
        cancel1.click();
        import1.click();
        dlg1.emitClosed();
        assertEqual(dlg1.closeCalls, 1);
        assertEqual(cancel1.sensitive, false);
        assertEqual(import1.sensitive, false);
        assertEqual(confirmed1, 0);
        assertEqual(closed1, 1);

        // Clicking Import then Cancel before closed must still confirm once
        const dlg2 = makeDialog();
        const cancel2 = makeButton();
        const import2 = makeButton();
        let confirmed2 = 0;
        let closed2 = 0;
        bindPreviewDialogLifecycle(dlg2, cancel2, import2, {
            onConfirm: () => confirmed2++,
            onClosed: () => closed2++,
        });
        import2.click();
        cancel2.click();
        dlg2.emitClosed();
        dlg2.emitClosed();
        assertEqual(dlg2.closeCalls, 1);
        assertEqual(confirmed2, 1);
        assertEqual(closed2, 1);

        // Blocked by canConfirm until trust is granted
        const dlg3 = makeDialog();
        const cancel3 = makeButton();
        const import3 = makeButton();
        let trusted = false;
        let confirmed3 = 0;
        let closed3 = 0;
        bindPreviewDialogLifecycle(dlg3, cancel3, import3, {
            canConfirm: () => trusted,
            onConfirm: () => confirmed3++,
            onClosed: () => closed3++,
        });
        import3.click();
        assertEqual(dlg3.closeCalls, 0, 'import click must be ignored while untrusted');
        assertEqual(import3.sensitive, true);
        trusted = true;
        import3.click();
        dlg3.emitClosed();
        assertEqual(dlg3.closeCalls, 1);
        assertEqual(confirmed3, 1);
        assertEqual(closed3, 1);
    });

    return suite;
}
