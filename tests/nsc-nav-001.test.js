/** NSC-NAV-001: synthetic navigation checks. No real Chrome or MES access. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const app = path.resolve(__dirname, '..', 'app');
const JOURNAL = 'https://school.mos.ru/';
const LIBRARY = 'https://uchebnik.mos.ru/';
const tab = (id, windowId, incognito, url, active = true) =>
    ({ id, windowId, incognito, url, active });

function load(tabs, stores, { split = false, incognito = false } = {}) {
    const calls = [];
    const handlers = [];
    const event = () => ({ addListener() {} });
    const query = async (filter = {}) => tabs.filter(t => {
        if (filter.windowId !== undefined && t.windowId !== filter.windowId) return false;
        if (filter.active !== undefined && t.active !== filter.active) return false;
        if (filter.url !== undefined) {
            const patterns = Array.isArray(filter.url) ? filter.url : [filter.url];
            if (!patterns.some(p => p.endsWith('*') ? t.url.startsWith(p.slice(0, -1)) : t.url === p)) return false;
        }
        return true;
    });
    const chrome = {
        extension: { inIncognitoContext: incognito },
        runtime: {
            getManifest: () => ({ incognito: split ? "split" : "spanning" }),
            onMessage: { addListener: fn => handlers.push(fn) },
            onInstalled: event(), onStartup: event(),
            getURL: file => `chrome-extension://synthetic/${file}`,
            sendMessage: async () => ({ ok: true })
        },
        storage: { local: { get: async () => ({}), set: async () => {}, remove: async () => {} } },
        alarms: { create() {}, clear() {}, onAlarm: event() },
        tabs: {
            query,
            get: async id => tabs.find(t => t.id === id),
            update: async (id, props) => { calls.push(['update', id, { ...props }]); },
            create: async props => { calls.push(['create', { ...props }]); },
            onActivated: event(), onUpdated: event(), onRemoved: event(),
            onDetached: event(), onAttached: event()
        },
        windows: {
            update: async (id, props) => { calls.push(['focus', id, { ...props }]); }
        },
        cookies: {
            onChanged: event(),
            getAllCookieStores: async () => stores,
            get: () => { calls.push(['cookie-read']); throw new Error('Navigation must not read auth cookies'); }
        }
    };
    const sandbox = vm.createContext({ chrome, URL, console, crypto: webcrypto,
        setTimeout, clearTimeout, setInterval, clearInterval,
        fetch: async () => { calls.push(['fetch']); throw new Error('Network disabled in test'); }
    });
    sandbox.importScripts = file => {
        assert.equal(file, 'js/subject-context.js');
        vm.runInContext(fs.readFileSync(path.join(app, file), 'utf8'), sandbox, { filename: file });
    };
    vm.runInContext(fs.readFileSync(path.join(app, 'background.js'), 'utf8'), sandbox,
        { filename: 'background.js' });
    return {
        calls, sandbox,
        send(message, sender) {
            return new Promise(resolve => handlers[0](message, sender, resolve));
        },
        async open(windowId, url = JOURNAL) {
            assert.equal(handlers.length, 1);
            handlers[0]({ action: 'open_url', windowId, url },
                { url: chrome.runtime.getURL('sidepanel.html') }, () => {});
            // The current open_url handler is fire-and-forget; drain its mocked promise chain.
            await new Promise(resolve => setImmediate(resolve));
        }
    };
}

const other = 'https://example.invalid/';
const stores = (...groups) => groups.map((tabIds, i) => ({ id: String(i), tabIds }));

test('open_url prefers its own window even if another same-session journal is active', async () => {
    const h = load([tab(11, 1, false, JOURNAL, false), tab(21, 2, false, JOURNAL)], stores([11, 21]));
    await h.open(1);
    assert.deepEqual(h.calls, [['update', 11, { active: true }]]);
});

test('open_url may focus another window in the same cookie store', async () => {
    const h = load([tab(11, 1, false, other), tab(21, 2, false, JOURNAL)], stores([11, 21]));
    await h.open(1);
    assert.deepEqual(h.calls, [['update', 21, { active: true }], ['focus', 2, { focused: true }]]);
});

for (const incognito of [false, true]) {
    test(`open_url cannot reuse journal across mode boundary (source incognito=${incognito})`, async () => {
        const h = load([tab(11, 1, incognito, other), tab(21, 2, !incognito, JOURNAL)], stores([11], [21]));
        await h.open(1);
        assert.deepEqual(h.calls, [['create', { url: JOURNAL, active: true, windowId: 1 }]]);
    });
}

test('library link cannot reuse a tab in another cookie store', async () => {
    const h = load([tab(11, 1, false, other), tab(21, 2, true, LIBRARY)], stores([11], [21]));
    await h.open(1, LIBRARY);
    assert.deepEqual(h.calls, [['create', { url: LIBRARY, active: true, windowId: 1 }]]);
});

test('unknown cookie store cannot authorize cross-window navigation', async () => {
    const h = load([tab(11, 1, false, other), tab(21, 2, true, JOURNAL)], stores([21]));
    await h.open(1);
    assert.deepEqual(h.calls, [['create', { url: JOURNAL, active: true, windowId: 1 }]]);
});

test('missing source window never falls back to any active journal', async () => {
    const h = load([tab(21, 2, true, JOURNAL)], stores([21]));
    await h.open(undefined);
    assert.equal(await h.sandbox.findSchoolMosTab(undefined), null);
    assert.deepEqual(h.calls, []);
});

test('strict window lookup does not widen to another same-session window', async () => {
    const h = load([tab(11, 1, false, other), tab(21, 2, false, JOURNAL)], stores([11, 21]));
    assert.equal(await h.sandbox.findSchoolMosTab(1, { requireWindow: true }), null);
    assert.deepEqual(h.calls, []);
});

for (const incognito of [false, true]) {
    test(`split worker rejects another mode even when its tab shares the reported store (private=${incognito})`, async () => {
        const h = load([tab(11, 1, incognito, other), tab(21, 2, !incognito, JOURNAL)],
            stores([11, 21]), { split: true, incognito });
        await h.open(1);
        assert.deepEqual(h.calls, [['create', { url: JOURNAL, active: true, windowId: 1 }]]);
    });

    test(`split worker cannot open or resolve a foreign-mode window (private=${incognito})`, async () => {
        const h = load([tab(21, 2, !incognito, JOURNAL)], stores([21]), { split: true, incognito });
        await h.open(2);
        assert.equal(await h.sandbox.findSchoolMosTab(2), null);
        assert.deepEqual(h.calls, []);
    });
}

test('split worker can focus another verified same-mode window in the same store', async () => {
    const h = load([tab(11, 1, true, other), tab(21, 2, true, JOURNAL)],
        stores([11, 21]), { split: true, incognito: true });
    await h.open(1);
    assert.deepEqual(h.calls, [['update', 21, { active: true }], ['focus', 2, { focused: true }]]);
});

test('split worker refuses unknown or mixed source window mode', async () => {
    for (const tabs of [
        [tab(11, 1, undefined, JOURNAL)],
        [tab(11, 1, false, JOURNAL), tab(12, 1, true, other)],
        []
    ]) {
        const h = load(tabs, stores([11, 12]), { split: true });
        await h.open(1);
        assert.equal(await h.sandbox.findSchoolMosTab(1), null);
        assert.deepEqual(h.calls, []);
    }
});

test('split worker refuses an ambiguous source store even for own-window navigation', async () => {
    const h = load([tab(11, 1, false, JOURNAL), tab(12, 1, false, other)],
        stores([11], [12]), { split: true });
    await h.open(1);
    assert.equal(await h.sandbox.findSchoolMosTab(1), null);
    assert.deepEqual(h.calls, []);
});

test('split worker refuses foreign sender mode or a contradictory sender window', async () => {
    const h = load([], [], { split: true });
    for (const sender of [
        { tab: tab(11, 1, true, JOURNAL), frameId: 0 },
        { tab: tab(11, 2, false, JOURNAL), frameId: 0 },
        { tab: tab(11, 1, undefined, JOURNAL), frameId: 0 }
    ]) {
        const reply = await h.send({ action: 'teacher_session:state', windowId: 1 }, sender);
        assert.equal(reply.state, 'missing');
        const blocked = await h.send({ action: 'smart_pick:lesson', windowId: 1 }, sender);
        assert.equal(blocked.code, 'PROFILE_CONTEXT_CHANGED');
    }
    assert.deepEqual(h.calls, []);
});

test('direct lesson-context read refuses foreign mode before cookie access', async () => {
    const h = load([], [], { split: true });
    await assert.rejects(h.sandbox.readLessonTabContext(tab(11, 1, true, JOURNAL)),
        error => error?.code === 'PROFILE_CONTEXT_MISSING');
    assert.deepEqual(h.calls, []);
});
