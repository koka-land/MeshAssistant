/** NSC-001B3: no-homework private write gate. Synthetic, no live MES requests. */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");

const app = path.resolve(__dirname, "..", "app");
function load(env, file) {
    vm.runInContext(fs.readFileSync(path.join(app, file), "utf8"), env, { filename: file });
}

function worker({ incognito = false, targetPrivate = incognito } = {}) {
    const calls = [];
    let handler;
    const event = { addListener() {} };
    const tab = { id: 11, windowId: 7, active: true, incognito: targetPrivate, url: "https://school.mos.ru/" };
    const storeId = targetPrivate ? "1" : "0";
    const area = { get: async () => ({}), set: async () => {}, remove: async () => {} };
    const chrome = {
        extension: { inIncognitoContext: incognito },
        runtime: {
            id: "synthetic",
            getURL: f => "chrome-extension://synthetic/" + f,
            onMessage: { addListener(fn) { handler = fn; } },
            onInstalled: event, onStartup: event,
            sendMessage: async () => ({ ok: true })
        },
        storage: { local: area, session: area },
        alarms: { create() {}, clear() {}, onAlarm: event },
        tabs: {
            query: async () => { calls.push("query"); return [tab]; },
            onActivated: event, onUpdated: event, onRemoved: event,
            onAttached: event, onDetached: event,
            sendMessage() { calls.push("dispatch"); throw new Error("Unexpected dispatch"); }
        },
        cookies: {
            onChanged: event,
            getAllCookieStores: async () => [{ id: storeId, tabIds: [tab.id] }],
            get(details, cb) { calls.push("cookie"); cb(null); }
        }
    };
    const env = vm.createContext({
        chrome, URL, console, crypto: webcrypto,
        setTimeout, clearTimeout, setInterval, clearInterval,
        fetch: async () => { calls.push("fetch"); throw new Error("Network disabled"); }
    });
    env.importScripts = name => load(env, name);
    load(env, "background.js");
    return {
        calls,
        apply(confirmed = true) {
            return new Promise(resolve => handler({
                target: "content", windowId: 7,
                payload: { action: "apply_no_homework", confirmed, scope: "all" }
            }, { url: chrome.runtime.getURL("sidepanel.html") }, resolve));
        }
    };
}

function content(incognito) {
    let handler;
    const calls = [];
    const window = {
        meshNoHomeworkReadPending: true,
        MeshCore: {
            reportJournalContext() {},
            captureApiContext() { calls.push("capture"); throw new Error("Unexpected API context"); }
        }
    };
    const chrome = {
        extension: { inIncognitoContext: incognito },
        runtime: { id: "synthetic", onMessage: { addListener(fn) { handler = fn; } } }
    };
    const env = vm.createContext({ window, chrome, console });
    load(env, "content.js");
    return {
        calls,
        send(action, confirmed = true) {
            let result;
            handler({ action, confirmed, scope: "all" }, { id: chrome.runtime.id }, reply => { result = reply; });
            return result;
        }
    };
}

test("private worker denies homework apply before tab lookup or network access", async () => {
    const h = worker({ incognito: true });
    assert.equal((await h.apply()).code, "PRIVATE_WRITE_UNAVAILABLE");
    assert.deepEqual(h.calls, []);
});

test("spanning worker cannot forward homework apply to a private target tab", async () => {
    const h = worker({ incognito: false, targetPrivate: true });
    assert.equal((await h.apply()).code, "PRIVATE_WRITE_UNAVAILABLE");
    assert.ok(h.calls.includes("query"));
    assert.ok(!h.calls.some(call => ["cookie", "fetch", "dispatch"].includes(call)));
});

test("normal worker still requires explicit confirmation", async () => {
    const h = worker();
    assert.equal((await h.apply(false)).code, "CONFIRMATION_REQUIRED");
    assert.deepEqual(h.calls, []);
});

test("confirmed normal apply still reaches the existing authorization boundary", async () => {
    const h = worker();
    assert.equal((await h.apply()).code, "PROFILE_CONTEXT_MISSING");
    assert.ok(h.calls.includes("cookie"));
    assert.ok(!h.calls.some(call => ["fetch", "dispatch"].includes(call)));
});

test("direct private content apply is refused before busy state or API access", () => {
    const h = content(true);
    assert.equal(h.send("apply_no_homework").code, "PRIVATE_WRITE_UNAVAILABLE");
    assert.deepEqual(h.calls, []);
});

test("private preview is not blocked by the write restriction", () => {
    const h = content(true);
    assert.equal(h.send("preview_no_homework").code, "BUSY");
    assert.deepEqual(h.calls, []);
});

test("normal content apply retains confirmation and busy checks", () => {
    const h = content(false);
    assert.equal(h.send("apply_no_homework", false).code, "CONFIRMATION_REQUIRED");
    assert.equal(h.send("apply_no_homework", true).code, "BUSY");
    assert.deepEqual(h.calls, []);
});
