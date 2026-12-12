/** NSC-001B3.3: synthetic split-cookie and live-tab authorization checks. */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const app = path.resolve(__dirname, "..", "app");
function load(env, file) {
    vm.runInContext(fs.readFileSync(path.join(app, file), "utf8"), env, { filename: file });
}

function harness({ incognito = true, split = true, stores, url = "https://school.mos.ru/teacher/journal" } = {}) {
    const calls = [];
    const modeStore = incognito ? "1" : "0";
    const state = {
        tab: { id: 11, windowId: 7, incognito, active: true, url },
        stores: stores ?? [{ id: "0", tabIds: incognito ? [21] : [11] }],
        values: { aupd_token: "synthetic-token", profile_id: "901", aid: "82", subsystem_id: "9", aupd_current_role: "9:9" },
        cookieOverride: null,
        afterFetch: null,
        afterRead: null
    };
    const event = { addListener() {} };
    const area = { get: async () => ({}), set: async () => {}, remove: async () => {} };
    const chrome = {
        extension: { inIncognitoContext: incognito },
        runtime: {
            getManifest: () => ({ incognito: split ? "split" : "spanning" }),
            onMessage: event, onInstalled: event, onStartup: event,
            getURL: f => "chrome-extension://synthetic/" + f,
            sendMessage: async () => ({ ok: true })
        },
        storage: { local: area, session: area },
        alarms: { create() {}, clear() {}, onAlarm: event },
        tabs: {
            query: async query => state.tab && (query.windowId === undefined || query.windowId === state.tab.windowId)
                ? [{ ...state.tab }] : [],
            get(id, cb) { cb(state.tab?.id === id ? { ...state.tab } : undefined); },
            onActivated: event, onUpdated: event, onRemoved: event, onAttached: event, onDetached: event
        },
        cookies: {
            onChanged: event,
            getAllCookieStores: async () => state.stores,
            get(details, cb) {
                calls.push({ type: "cookie", ...details });
                const value = state.values[details.name];
                let cookie = value ? { value, storeId: details.storeId ?? modeStore } : null;
                if (state.cookieOverride) cookie = state.cookieOverride(details, cookie);
                cb(cookie);
                state.afterRead?.(details);
            }
        }
    };
    const env = vm.createContext({
        chrome, URL, console, crypto: require("node:crypto"),
        setTimeout, clearTimeout, setInterval, clearInterval,
        async fetch(url, options) {
            calls.push({ type: "fetch", url, options });
            assert.equal(new URL(url).pathname, "/api/ej/core/teacher/v1/teacher_profiles/901");
            assert.equal(options.credentials, "include");
            assert.equal(options.headers.Authorization, "Bearer synthetic-token");
            state.afterFetch?.();
            return { ok: true, status: 200, json: async () => ({ school_integration_id: 711 }) };
        }
    });
    env.importScripts = name => load(env, name);
    load(env, "background.js");
    return { env, state, calls, context: () => env.readLessonTabContext({ ...state.tab }) };
}
const code = expected => error => error?.code === expected;

test("split private live tab authorizes using default cookies when store enumeration omits its store", async () => {
    const h = harness();
    const result = await h.context();
    assert.equal(result.owner.storeId, "1");
    assert.equal(result.owner.profileId, "901");
    assert.equal(result.owner.academicYearId, "82");
    assert.ok(h.calls.some(c => c.type === "cookie" && c.url.endsWith("/teacher/journal")));
    assert.ok(h.calls.every(c => c.type !== "cookie" || !Object.hasOwn(c, "storeId")));
    assert.equal((await h.env.readPanelTeacherSession(7)).state, "authorized");
    assert.equal(h.calls.filter(c => c.type === "fetch").length, 1);
    assert.ok(h.calls.every(c => c.type !== "cookie" || !Object.hasOwn(c, "storeId")));
});

test("split private context rejects a contradictory enumerated store membership", async () => {
    const h = harness({ stores: [{ id: "0", tabIds: [11] }] });
    await assert.rejects(h.context(), code("PROFILE_CONTEXT_MISSING"));
    assert.ok(!h.calls.some(c => c.type === "fetch"));
});

test("split private context rejects ambiguous membership even when one store matches", async () => {
    const h = harness({ stores: [{ id: "0", tabIds: [11] }, { id: "1", tabIds: [11] }] });
    await assert.rejects(h.context(), code("PROFILE_CONTEXT_MISSING"));
});

test("split private context rejects a cookie returned from a different store", async () => {
    const h = harness();
    h.state.cookieOverride = (details, cookie) => details.name === "subsystem_id"
        ? { ...cookie, storeId: "0" } : cookie;
    await assert.rejects(h.context(), code("PROFILE_CONTEXT_CHANGED"));
    assert.equal((await h.env.readPanelTeacherSession(7)).state, "checking");
    assert.ok(!h.calls.some(c => c.type === "fetch"));
});

test("split private context rejects profile mismatch between origin and document URL", async () => {
    const h = harness();
    h.state.cookieOverride = (details, cookie) => details.name === "profile_id" && details.url.endsWith("/teacher/journal")
        ? { ...cookie, value: "902" } : cookie;
    await assert.rejects(h.context(), code("PROFILE_CONTEXT_CHANGED"));
});

test("split private context rejects unknown or changed live-tab mode before reading cookies", async () => {
    for (const incognito of [undefined, false]) {
        const h = harness();
        const original = { ...h.state.tab };
        h.state.tab.incognito = incognito;
        await assert.rejects(h.env.readLessonTabContext(original), code("PROFILE_CONTEXT_CHANGED"));
        assert.deepEqual(h.calls, []);
    }
});

test("split private context rejects navigation while collecting cookies", async () => {
    const h = harness();
    h.state.afterRead = () => { h.state.tab.url = "https://school.mos.ru/teacher/other"; };
    await assert.rejects(h.context(), code("PROFILE_CONTEXT_CHANGED"));
    assert.ok(!h.calls.some(c => c.type === "fetch"));
});

test("split private confirmation rejects profile changes during teacher read", async () => {
    const h = harness();
    h.state.afterFetch = () => { h.state.values.profile_id = "902"; };
    assert.equal((await h.env.readPanelTeacherSession(7)).state, "checking");
    assert.equal(h.calls.filter(c => c.type === "fetch").length, 1);
});

test("split private context rejects missing academic year", async () => {
    const h = harness();
    delete h.state.values.aid;
    await assert.rejects(h.context(), code("ACADEMIC_YEAR_MISSING"));
});

test("normal split retains store membership and explicit cookie checks", async () => {
    const h = harness({ incognito: false });
    assert.equal((await h.context()).owner.storeId, "0");
    assert.ok(h.calls.some(c => c.type === "cookie" && c.storeId === "0"));
    const missing = harness({ incognito: false, stores: [{ id: "0", tabIds: [21] }] });
    await assert.rejects(missing.context(), code("PROFILE_CONTEXT_MISSING"));
});

test("normal split refuses conflicting cookie store membership", async () => {
    const h = harness({ incognito: false, stores: [{ id: "0", tabIds: [11] }, { id: "1", tabIds: [11] }] });
    await assert.rejects(h.context(), code("PROFILE_CONTEXT_MISSING"));
    assert.ok(!h.calls.some(call => call.storeId !== undefined || call.type === "fetch"));
});

test("spanning mode cannot use the private split exception", async () => {
    const h = harness({ split: false });
    await assert.rejects(h.context(), code("PROFILE_CONTEXT_MISSING"));
});

test("private queue does not rebind automatically when the original tab is missing", async () => {
    const h = harness();
    const owner = (await h.context()).owner;
    h.state.tab = null;
    const count = h.calls.length;
    await assert.rejects(h.env.resolveRunOwner(owner), code("RUN_CONTEXT_UNAVAILABLE"));
    assert.equal(h.calls.length, count);
});
