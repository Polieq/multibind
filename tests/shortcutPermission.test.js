import GLib from 'gi://GLib?version=2.0';

import {
    createShortcutPermissionClient,
    isNotFoundDBusError,
    resolvePermissionStatus,
} from '../dist/core/shortcutPermission.js';
import {TestSuite, assert, assertDeepEqual, assertEqual} from './testHarness.js';

function createMockBus(initialPermissions = {}, options = {}) {
    const calls = [];
    const subscriptions = new Map();
    let nextSubId = 1;
    let permissions = {...initialPermissions};
    let lookupError = options.lookupError ?? null;
    let deleteError = options.deleteError ?? null;

    return {
        calls,
        subscriptions,
        setLookupError(err) {
            lookupError = err;
        },
        setPermissions(next) {
            permissions = {...next};
        },
        call(
            busName,
            objectPath,
            iface,
            method,
            parameters,
            _replyType,
            _flags,
            _timeout,
            _cancellable,
            callback
        ) {
            calls.push({
                busName,
                objectPath,
                iface,
                method,
                args: parameters ? parameters.recursiveUnpack() : [],
            });

            if (method === 'Lookup') {
                callback(this, {method, lookupError, permissions: {...permissions}});
                return;
            }
            if (method === 'DeletePermission') {
                const [, , appKey] = parameters.recursiveUnpack();
                if (!deleteError)
                    delete permissions[appKey];
                callback(this, {method, deleteError});
            }
        },
        call_finish(res) {
            if (res.method === 'Lookup') {
                if (res.lookupError)
                    throw res.lookupError;
                return {
                    recursiveUnpack: () => [res.permissions, null],
                };
            }
            if (res.method === 'DeletePermission') {
                if (res.deleteError)
                    throw res.deleteError;
                return null;
            }
            return null;
        },
        signal_subscribe(sender, iface, member, path, arg0, _flags, callback) {
            const id = nextSubId++;
            subscriptions.set(id, {sender, iface, member, path, arg0, callback});
            return id;
        },
        signal_unsubscribe(id) {
            subscriptions.delete(id);
        },
        emitChanged(table, id, deleted, nextPermissions) {
            const payload = {
                recursiveUnpack: () => [table, id, deleted, null, nextPermissions],
            };
            for (const sub of subscriptions.values())
                sub.callback(this, sub.sender, sub.path, sub.iface, sub.member, payload);
        },
    };
}

export function buildShortcutPermissionSuite() {
    const suite = new TestSuite('shortcutPermission');

    suite.test('resolvePermissionStatus detects GRANTED, DENIED, and missing entries', () => {
        const appId = 'io.github.polieq.MultiBind';

        assertDeepEqual(
            resolvePermissionStatus({'io.github.polieq.MultiBind.desktop': ['GRANTED']}, appId),
            {status: 'granted', matchedKey: 'io.github.polieq.MultiBind.desktop'}
        );

        assertDeepEqual(
            resolvePermissionStatus({'io.github.polieq.MultiBind.desktop': ['DENIED']}, appId),
            {status: 'denied', matchedKey: 'io.github.polieq.MultiBind.desktop'}
        );

        assertDeepEqual(
            resolvePermissionStatus({'io.github.polieq.MultiBind': ['granted']}, appId),
            {status: 'granted', matchedKey: 'io.github.polieq.MultiBind'}
        );

        assertDeepEqual(
            resolvePermissionStatus({'other.App.desktop': ['DENIED']}, appId),
            {status: 'not-set', matchedKey: null}
        );

        assertDeepEqual(resolvePermissionStatus(null, appId), {
            status: 'not-set',
            matchedKey: null,
        });
    });

    suite.test('resolvePermissionStatus prefers .desktop key over bare appId', () => {
        const appId = 'io.github.polieq.MultiBind';
        const result = resolvePermissionStatus(
            {
                'io.github.polieq.MultiBind.desktop': ['DENIED'],
                'io.github.polieq.MultiBind': ['GRANTED'],
            },
            appId
        );
        assertDeepEqual(result, {
            status: 'denied',
            matchedKey: 'io.github.polieq.MultiBind.desktop',
        });
    });

    suite.test('isNotFoundDBusError identifies portal NotFound errors', () => {
        assert(
            isNotFoundDBusError(
                new Error('GDBus.Error:org.freedesktop.portal.Error.NotFound: No entry')
            )
        );
        assert(!isNotFoundDBusError(new Error('org.freedesktop.DBus.Error.ServiceUnknown')));
    });

    suite.test('client lookupAsync, resetPermissionAsync, and watch use PermissionStore safely', () => {
        const appId = 'io.github.polieq.MultiBind';
        const bus = createMockBus({
            'io.github.polieq.MultiBind.desktop': ['DENIED'],
        });
        const client = createShortcutPermissionClient(appId, bus);

        let resolvedLookup = null;
        client.lookupAsync().then(state => {
            resolvedLookup = state;
        });

        let resetDone = false;
        client.resetPermissionAsync('io.github.polieq.MultiBind.desktop').then(() => {
            resetDone = true;
        });

        // Drain microtask queue via GLib main context iteration
        const ctx = GLib.MainContext.default();
        while (ctx.pending())
            ctx.iteration(false);

        assertDeepEqual(resolvedLookup, {
            status: 'denied',
            matchedKey: 'io.github.polieq.MultiBind.desktop',
        });
        assert(resetDone, 'resetPermissionAsync should resolve');
        assertEqual(bus.calls[1].method, 'DeletePermission');
        assertDeepEqual(bus.calls[1].args, [
            'gnome',
            'shortcuts-inhibitor',
            'io.github.polieq.MultiBind.desktop',
        ]);

        // Verify NotFound maps to not-set
        bus.setLookupError(
            new Error('GDBus.Error:org.freedesktop.portal.Error.NotFound: No entry')
        );
        let notFoundState = null;
        client.lookupAsync().then(state => {
            notFoundState = state;
        });
        while (ctx.pending())
            ctx.iteration(false);
        assertDeepEqual(notFoundState, {status: 'not-set', matchedKey: null});

        // Verify watch filters unrelated IDs and cleans up on dispose
        const updates = [];
        const dispose = client.watch(state => updates.push(state));
        assertEqual(bus.subscriptions.size, 1);

        bus.emitChanged('gnome', 'other-id', false, {
            'io.github.polieq.MultiBind.desktop': ['GRANTED'],
        });
        assertEqual(updates.length, 0);

        bus.emitChanged('gnome', 'shortcuts-inhibitor', false, {
            'io.github.polieq.MultiBind.desktop': ['GRANTED'],
        });
        assertDeepEqual(updates[0], {
            status: 'granted',
            matchedKey: 'io.github.polieq.MultiBind.desktop',
        });

        bus.emitChanged('gnome', 'shortcuts-inhibitor', true, {});
        assertDeepEqual(updates[1], {status: 'not-set', matchedKey: null});

        dispose();
        dispose();
        assertEqual(bus.subscriptions.size, 0);
    });

    return suite;
}
