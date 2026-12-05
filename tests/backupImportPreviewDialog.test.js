import {
    bindImportConfirmSignals,
    buildImportPreviewSummary,
    formatSkippedReason,
    normalizeImportConfirmDecision,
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
                customUpdates: [],
                customUnchanged: [{}],
            });
            assert(summary.includes('1 built-in updated'));
            assert(summary.includes('1 custom created'));
            assert(summary.includes('3 unchanged'));
            assert(summary.includes('1 skipped'));
        }
    );

    return suite;
}
