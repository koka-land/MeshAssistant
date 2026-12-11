const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function load(env, file) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "app", file), "utf8"), env, { filename: file });
}

function harness({ cookie = "aupd_token=mock-token; profile_id=901; aid=81", incognito = false } = {}) {
    const local = new Map([["schoolMarkRules", { mark5: 99, updatedAt: new Date().toISOString() }]]);
    const storageCalls = [];
    const calls = [];
    const timers = [];
    const listeners = {};
    const tab = { id: 20, url: "https://school.mos.ru/teacher/account/schedule" };
    const state = {
        cookie,
        integrationId: 711,
        profile() { return { school_id: 799, school_integration_id: state.integrationId, syntheticField: "never stored" }; },
        settings() { return { rounding_limits_for_estimates_for_5: 4.65 }; },
        location: new URL(tab.url)
    };
    const chrome = {
        extension: { inIncognitoContext: incognito },
        storage: { local: {
            async get(key) {
                storageCalls.push({ type: "get", key });
                return { [key]: structuredClone(local.get(key)) };
            },
            async set(values) {
                storageCalls.push({ type: "set", keys: Object.keys(values) });
                for (const [key, value] of Object.entries(values)) local.set(key, structuredClone(value));
            }
        } },
        runtime: { onMessage: { addListener(fn) { listeners.content = fn; } }, async sendMessage() {} }
    };
    const env = vm.createContext({
        window: { get location() { return state.location; } },
        document: { get cookie() { return state.cookie; }, querySelector() { return null; } },
        chrome, URL, console,
        setTimeout(fn) { timers.push(fn); return fn; },
        clearTimeout(fn) {
            const index = timers.indexOf(fn);
            if (index >= 0) timers.splice(index, 1);
        },
        async fetch(url, { headers }) {
            const endpoint = new URL(url);
            assert.equal(endpoint.origin, "https://school.mos.ru");
            calls.push({ endpoint, headers });
            const data = await (endpoint.pathname.includes("/teacher_profiles/")
                ? state.profile(endpoint) : state.settings(endpoint));
            return data?.errorStatus ? { ok: false, status: data.errorStatus } : { ok: true, json: async () => data };
        }
    });
    const files = ["js/subject-context.js", "js/settings.js", "js/content-core.js", "js/journal-static.js", "content.js"];
    const inject = () => files.forEach(file => load(env, file));
    const sync = (force = false) => new Promise(resolve => {
        listeners.content({ action: "sync_school_mark_rules", force }, {}, result => resolve(result.rules));
    });
    const flush = () => new Promise(resolve => setImmediate(resolve));
    const dispatchNavigation = pathname => {
        state.location = new URL(pathname, tab.url);
        listeners.content({ action: "school_rules_context_changed" }, {}, () => {});
    };
    return { env, local, calls, storageCalls, state, timers, listeners, tab, inject, sync, flush, dispatchNavigation };
}

test("MA-REL-002 uses the verified profile, integration ID and aid, including manual refresh", async () => {
    const h = harness();
    h.inject();
    await h.flush();
    const latest = await h.sync();
    assert.equal(latest.mark5, 4.65);
    const profileCall = h.calls.find(call => call.endpoint.pathname.includes("/teacher_profiles/"));
    const settingCall = h.calls.find(call => call.endpoint.pathname.endsWith("/get_setting"));
    assert.ok(profileCall.endpoint.pathname.endsWith("/901"));
    assert.equal(profileCall.endpoint.searchParams.get("with_assigned_groups"), "true");
    assert.equal(profileCall.endpoint.searchParams.get("with_replacement_groups"), "true");
    assert.equal(settingCall.endpoint.searchParams.get("organization_id"), "711");
    assert.equal(settingCall.endpoint.searchParams.get("academic_year_id"), "81");
    assert.equal(settingCall.headers["profile-id"], "901");
    assert.equal(h.calls.filter(call => call.endpoint.pathname.endsWith("/get_setting")).length, 1);
    h.state.settings = () => ({ rounding_limits_for_estimates_for_5: 4.75 });
    assert.equal((await h.sync(true)).mark5, 4.75);
    assert.doesNotMatch(JSON.stringify([...h.local]), /mock-token|never stored/);
});

test("incognito school-rule cache is ephemeral and never reads or writes local cache keys", async () => {
    const h = harness({ incognito: true });
    h.inject();
    await h.flush();

    assert.equal((await h.sync()).mark5, 4.65);
    assert.equal((await h.sync()).mark5, 4.65);
    assert.equal(h.calls.filter(call => call.endpoint.pathname.endsWith("/get_setting")).length, 1);
    assert.equal(h.local.get("schoolMarkRules").mark5, 99);
    assert.equal(h.storageCalls.some(call =>
        call.key === "schoolMarkRules" || call.key?.startsWith("schoolMarkRules:") ||
        call.keys?.some(key => key === "schoolMarkRules" || key.startsWith("schoolMarkRules:"))
    ), false);

    h.state.integrationId = 712;
    h.state.settings = () => ({ rounding_limits_for_estimates_for_5: 4.75 });
    assert.equal((await h.sync()).mark5, 4.75);
    assert.equal(h.calls.filter(call => call.endpoint.pathname.endsWith("/get_setting")).length, 2);
});

test("MA-REL-002 waits through missing and invalid aid, then retries after it appears", async () => {
    const h = harness({ cookie: "aupd_token=mock-token; profile_id=901" });
    h.inject();
    assert.equal(h.timers.length, 3);
    for (const invalid of ["", "; aid=2026", "; aid=%", "; aid=invalid"]) {
        h.state.cookie = "aupd_token=mock-token; profile_id=901" + invalid;
        assert.match((await h.sync()).lastError, /учебного года/);
        assert.equal(h.calls.length, 0);
    }
    h.state.cookie = "aupd_token=mock-token; profile_id=901; aid=82";
    h.timers.shift()();
    await h.flush();
    assert.equal(h.local.get("schoolMarkRules:901:711:82").mark5, 4.65);
});

test("MA-REL-002 isolates profile, organization and academic year changes and refuses unknown profiles", async () => {
    const h = harness();
    h.inject();
    await h.flush();
    for (const [profile, org, year] of [[901, 712, 81], [902, 712, 81], [902, 712, 82]]) {
        h.state.cookie = `aupd_token=mock-token; profile_id=${profile}; aid=${year}`;
        h.state.integrationId = org;
        h.state.settings = () => ({});
        const failed = await h.sync();
        assert.equal(failed.updatedAt, undefined);
        assert.equal(failed.mark5, undefined);
        assert.match(failed.lastError, /некорректные данные/);
        h.state.settings = () => ({ rounding_limits_for_estimates_for_5: 4.7 });
        assert.equal((await h.sync()).mark5, 4.7);
        assert.ok(h.local.has(`schoolMarkRules:${profile}:${org}:${year}`));
    }
    h.state.integrationId = undefined;
    const calls = h.calls.length;
    const result = await h.sync();
    assert.match(result.lastError, /идентификатор интеграции/);
    assert.equal(result.updatedAt, undefined);
    assert.equal(h.calls.length, calls + 1);
});

test("MA-REL-002 keeps the last successful timestamp on 403 or network error and retries immediately", async () => {
    const h = harness();
    h.inject();
    await h.flush();
    const rules = await h.sync();
    h.state.settings = () => ({ errorStatus: 403 });
    const denied = await h.sync(true);
    assert.match(denied.lastError, /403/);
    assert.equal(denied.updatedAt, rules.updatedAt);
    h.state.settings = () => { throw Error("synthetic transport failure"); };
    const disconnected = await h.sync(true);
    assert.match(disconnected.lastError, /связаться/);
    assert.equal(disconnected.updatedAt, rules.updatedAt);
    h.state.settings = () => ({ rounding_limits_for_estimates_for_5: 4.75 });
    assert.equal((await h.sync(true)).mark5, 4.75);
});

test("MA-REL-002 discards a pending response if authorization changes", async () => {
    const h = harness();
    h.inject();
    await h.flush();
    for (const failure of [false, true]) {
        let respond, reject;
        h.state.settings = () => new Promise((resolve, rejectRequest) => { respond = resolve; reject = rejectRequest; });
        const pending = h.sync(true);
        await h.flush();
        h.state.cookie = "aupd_token=new-mock-token; profile_id=902; aid=82";
        if (failure) reject(Error("synthetic transport failure"));
        else respond({ rounding_limits_for_estimates_for_5: 4.1 });
        const changed = await pending;
        assert.match(changed.lastError, /Контекст МЭШ изменился/);
        assert.equal(changed.updatedAt, undefined);
        assert.equal(h.local.get("schoolMarkRules:901:711:81").mark5, 4.65);
        h.state.cookie = "aupd_token=mock-token; profile_id=901; aid=81";
    }
});

test("MA-REL-002 starts a fresh context check on navigation across teacher sections", async () => {
    const h = harness();
    h.inject();
    await h.flush();
    for (const route of ["/teacher/account/desktop", "/teacher/account/classes", "/journal/my/901", "/teacher/account/schedule"]) {
        const before = h.calls.length;
        h.dispatchNavigation(route);
        await h.flush();
        assert.ok(h.calls.length > before);
        assert.equal((await h.sync()).mark5, 4.65);
    }
    h.dispatchNavigation("/login");
    const before = h.calls.length;
    assert.match((await h.sync(true)).lastError, /раздел учителя/);
    assert.equal(h.calls.length, before);
});

test("MA-REL-002 install and update inject and initialize an already open teacher tab", async () => {
    for (const reason of ["install", "update"]) {
        const h = harness();
        let installed, injected = 0;
        const event = { addListener() {} };
        const worker = vm.createContext({
            URL, Date, console,
            chrome: {
                storage: { local: { async get() { return {}; } } },
                runtime: {
                    onInstalled: { addListener(fn) { installed = fn; } },
                    onMessage: event
                },
                scripting: { async executeScript({ target, files }) {
                    assert.equal(target.tabId, h.tab.id);
                    assert.ok(files.includes("js/journal-static.js"));
                    injected++;
                    h.inject();
                } },
                tabs: {
                    query(query, callback) {
                        assert.equal(query.url[0], "https://school.mos.ru/*");
                        callback?.([h.tab]);
                    },
                    sendMessage(id, message, callback) {
                        assert.equal(id, h.tab.id);
                        h.listeners.content(message, {}, callback);
                    },
                    onActivated: event, onUpdated: event, onRemoved: event
                }
            }
        });
        worker.importScripts = name => load(worker, name);
        load(worker, "background.js");
        installed({ reason });
        await h.flush();
        assert.equal(injected, 1);
        assert.equal(h.local.get("schoolMarkRules:901:711:81").mark5, 4.65);
    }
});
