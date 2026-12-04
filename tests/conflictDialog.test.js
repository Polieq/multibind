import {
    bindConflictDialogSignals,
    normalizeConflictDecision,
} from '../dist/ui/conflictDialog.js';
import {TestSuite, assertDeepEqual, assertEqual} from './testHarness.js';

/**
 * Minimal stand-in for Adw.AlertDialog that mirrors libadwaita's real signal
 * emission order: AdwDialog::closed always fires before AdwAlertDialog::response.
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

export function buildConflictDialogSuite() {
    const suite = new TestSuite('conflictDialog');

    suite.test('normalizeConflictDecision maps keep, reassign, and fallback cancel', () => {
        assertEqual(normalizeConflictDecision('keep'), 'keep');
        assertEqual(normalizeConflictDecision('reassign'), 'reassign');
        assertEqual(normalizeConflictDecision('cancel'), 'cancel');
        assertEqual(normalizeConflictDecision('close'), 'cancel');
        assertEqual(normalizeConflictDecision(''), 'cancel');
    });

    suite.test('delivers keep when Adw.AlertDialog emits closed before response', () => {
        const dialog = createMockAlertDialog();
        const decisions = [];
        let closedCount = 0;

        bindConflictDialogSignals(
            dialog,
            decision => decisions.push(decision),
            () => {
                closedCount++;
            }
        );

        dialog.respondLikeAdwAlertDialog('keep');

        assertDeepEqual(decisions, ['keep'], 'keep decision must not be swallowed by closed');
        assertEqual(closedCount >= 1, true, 'onClosed should run');
    });

    suite.test('delivers reassign when Adw.AlertDialog emits closed before response', () => {
        const dialog = createMockAlertDialog();
        const decisions = [];
        let closedCount = 0;

        bindConflictDialogSignals(
            dialog,
            decision => decisions.push(decision),
            () => {
                closedCount++;
            }
        );

        dialog.respondLikeAdwAlertDialog('reassign');

        assertDeepEqual(
            decisions,
            ['reassign'],
            'reassign decision must not be swallowed by closed'
        );
        assertEqual(closedCount >= 1, true, 'onClosed should run');
    });

    suite.test('delivers cancel when Adw.AlertDialog emits closed before cancel response', () => {
        const dialog = createMockAlertDialog();
        const decisions = [];

        bindConflictDialogSignals(
            dialog,
            decision => decisions.push(decision),
            () => {}
        );

        dialog.respondLikeAdwAlertDialog('cancel');

        assertDeepEqual(decisions, ['cancel']);
    });

    suite.test('ignores duplicate response emissions after first decision', () => {
        const dialog = createMockAlertDialog();
        const decisions = [];

        bindConflictDialogSignals(
            dialog,
            decision => decisions.push(decision),
            () => {}
        );

        dialog.respondLikeAdwAlertDialog('reassign');
        dialog.emit('response', 'keep');

        assertDeepEqual(decisions, ['reassign']);
    });

    return suite;
}
