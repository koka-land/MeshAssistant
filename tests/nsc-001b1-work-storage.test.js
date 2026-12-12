const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(
    path.join(__dirname, "..", "app", "background.js"),
    "utf8"
);
const helperStart = source.indexOf("const INCOGNITO_WORK_STORAGE_PREFIX");
const helperEnd = source.indexOf("const REPORT_RESULTS", helperStart);
assert.ok(helperStart >= 0 && helperEnd > helperStart, "working storage helpers must be present");
const helperSource = source.slice(helperStart, helperEnd) + `
globalThis.workStorage = {
    readWorkingStorageValues,
    writeWorkingStorageValues,
    removeWorkingStorageValues,
    resolveWorkingStorageTarget
};`;

const keys = {
    run: "meshLessonsRunState",
    closeTabs: "meshLessonsPendingCloseTabs",
    report: "reportHistory",
    finalized: "meshFinalizedRunIds",
    browserSession: "meshBrowserSessionId"
};
const privatePrefix = "meshAssistant:incognito:";

function createArea(backing, { failGet = false, failSet = false, failRemove = false } = {}) {
    return {
        async get(requested) {
            if (failGet) throw new Error("synthetic get failure");
            if (requested === null) {
                return Object.fromEntries(Object.entries(backing)
                    .map(([name, value]) => [name, structuredClone(value)]));
            }
            const names = Array.isArray(requested) ? requested : [requested];
            return Object.fromEntries(names.filter(name => Object.hasOwn(backing, name))
                .map(name => [name, structuredClone(backing[name])]));
        },
        async set(values) {
            if (failSet) throw new Error("synthetic set failure");
            Object.assign(backing, structuredClone(values));
        },
        async remove(requested) {
            if (failRemove) throw new Error("synthetic remove failure");
            for (const name of Array.isArray(requested) ? requested : [requested]) {
                delete backing[name];
            }
        }
    };
}

function createContext({ incognito, local, session, sessionOptions } = {}) {
    const localBacking = local || {};
    const sessionBacking = session || {};
    const chrome = {
        extension: { inIncognitoContext: Boolean(incognito) },
        storage: {
            local: createArea(localBacking),
            session: session === null ? null : createArea(sessionBacking, sessionOptions)
        }
    };
    const context = vm.createContext({ chrome });
    vm.runInContext(
        `const BROWSER_SESSION_STORAGE_KEY = "${keys.browserSession}"; const REPORT_HISTORY_STORAGE_KEY = "${keys.report}"; const FINALIZED_RUN_IDS_STORAGE_KEY = "${keys.finalized}";\n${helperSource}`,
        context,
        { filename: "working-storage-helpers.js" }
    );
    return { api: context.workStorage, local: localBacking, session: sessionBacking, chrome };
}

test("normal mode reads and writes legacy keys and preserves existing values", async () => {
    const local = {
        [keys.run]: { runId: "normal-old" },
        [keys.closeTabs]: [{ tabId: 7 }],
        [keys.report]: [{ id: "normal-report" }],
        [keys.finalized]: ["normal-finalized"]
    };
    const session = { [keys.browserSession]: "normal-session-old" };
    const normal = createContext({ incognito: false, local, session });

    const old = await normal.api.readWorkingStorageValues(Object.values(keys));
    assert.equal(old[keys.run].runId, "normal-old");
    assert.equal(old[keys.closeTabs][0].tabId, 7);
    assert.equal(old[keys.report][0].id, "normal-report");
    assert.deepEqual(old[keys.finalized], ["normal-finalized"]);
    assert.equal(old[keys.browserSession], "normal-session-old");

    await normal.api.writeWorkingStorageValues({
        [keys.run]: { runId: "normal-new" },
        [keys.browserSession]: "normal-session-new"
    });
    assert.equal(normal.local[keys.run].runId, "normal-new");
    assert.equal(normal.session[keys.browserSession], "normal-session-new");
    assert.equal(normal.local[privatePrefix + keys.run], undefined);
});

test("private writes use namespaced storage.session and do not change normal data", async () => {
    const local = { [keys.run]: { runId: "normal-run" } };
    const session = { [keys.browserSession]: "normal-session" };
    const normal = createContext({ incognito: false, local, session });
    const privateContext = createContext({ incognito: true, local, session });
    const localBefore = structuredClone(local);
    const sessionBefore = structuredClone(session);

    await privateContext.api.writeWorkingStorageValues({
        [keys.run]: { runId: "private-run" },
        [keys.closeTabs]: [{ tabId: 81 }],
        [keys.report]: [{ id: "private-report" }],
        [keys.finalized]: ["private-finalized"],
        [keys.browserSession]: "private-session"
    });

    assert.deepEqual(local, localBefore);
    assert.equal(session[keys.browserSession], sessionBefore[keys.browserSession]);
    assert.equal(session[privatePrefix + keys.run].runId, "private-run");
    assert.equal(session[privatePrefix + keys.closeTabs][0].tabId, 81);
    assert.equal(session[privatePrefix + keys.report][0].id, "private-report");
    assert.deepEqual(session[privatePrefix + keys.finalized], ["private-finalized"]);
    assert.equal(session[privatePrefix + keys.browserSession], "private-session");
});

test("removing private keys never removes normal keys", async () => {
    const local = {
        [keys.run]: { runId: "normal-run" },
        [keys.closeTabs]: [{ tabId: 18 }],
        [keys.report]: [{ id: "normal-report" }],
        [keys.finalized]: ["normal-finalized"]
    };
    const session = { [keys.browserSession]: "normal-session" };
    const privateContext = createContext({ incognito: true, local, session });

    // Initialize this worker, then seed its active private state for the remove check.
    await privateContext.api.readWorkingStorageValues(keys.run);
    await privateContext.api.writeWorkingStorageValues({
        [keys.run]: { runId: "private-run" },
        [keys.closeTabs]: [{ tabId: 81 }],
        [keys.report]: [{ id: "private-report" }],
        [keys.finalized]: ["private-finalized"],
        [keys.browserSession]: "private-session"
    });
    await privateContext.api.removeWorkingStorageValues(Object.values(keys));

    assert.equal(local[keys.run].runId, "normal-run");
    assert.equal(local[keys.closeTabs][0].tabId, 18);
    assert.equal(local[keys.report][0].id, "normal-report");
    assert.deepEqual(local[keys.finalized], ["normal-finalized"]);
    assert.equal(session[keys.browserSession], "normal-session");
    assert.equal(session[privatePrefix + keys.run], undefined);
    assert.equal(session[privatePrefix + keys.closeTabs], undefined);
    assert.equal(session[privatePrefix + keys.report], undefined);
    assert.equal(session[privatePrefix + keys.finalized], undefined);
    assert.equal(session[privatePrefix + keys.browserSession], undefined);
});

test("a new private worker preserves reports without restoring a private queue", async () => {
    const local = {
        [keys.run]: { runId: "normal-run" },
        [keys.report]: [{ id: "normal-report" }]
    };
    const session = { [keys.browserSession]: "normal-session" };
    const previousWorker = createContext({ incognito: true, local, session });
    await previousWorker.api.writeWorkingStorageValues({
        [keys.run]: { runId: "stale-private-run" },
        [keys.closeTabs]: [{ tabId: 991 }],
        [keys.report]: [{ id: "stale-private-report" }],
        [keys.finalized]: ["stale-private-finalized"],
        [keys.browserSession]: "stale-private-session"
    });

    // A fresh worker keeps history. Report routes verify the current owner.
    const reopenedWorker = createContext({ incognito: true, local, session });
    const stale = await reopenedWorker.api.readWorkingStorageValues(Object.values(keys));

    assert.equal(stale[keys.report][0].id, "stale-private-report");
    assert.equal(stale[keys.finalized][0], "stale-private-finalized");
    for (const key of [keys.run, keys.closeTabs, keys.browserSession]) {
        assert.equal(stale[key], undefined);
        assert.equal(session[privatePrefix + key], undefined);
    }
    assert.equal(local[keys.run].runId, "normal-run");
    assert.equal(local[keys.report][0].id, "normal-report");
    assert.equal(session[keys.browserSession], "normal-session");
});

test("report history, finalized IDs, and lesson queues remain separate by mode", async () => {
    const local = {};
    const session = {};
    const normal = createContext({ incognito: false, local, session });
    const privateContext = createContext({ incognito: true, local, session });

    await normal.api.writeWorkingStorageValues({
        [keys.run]: { runId: "normal-run" },
        [keys.report]: [{ id: "normal-report" }],
        [keys.finalized]: ["normal-finalized"]
    });
    await privateContext.api.writeWorkingStorageValues({
        [keys.run]: { runId: "private-run" },
        [keys.report]: [{ id: "private-report" }],
        [keys.finalized]: ["private-finalized"]
    });

    const normalValues = await normal.api.readWorkingStorageValues([keys.run, keys.report, keys.finalized]);
    const privateValues = await privateContext.api.readWorkingStorageValues([keys.run, keys.report, keys.finalized]);
    assert.equal(normalValues[keys.run].runId, "normal-run");
    assert.equal(normalValues[keys.report][0].id, "normal-report");
    assert.deepEqual(normalValues[keys.finalized], ["normal-finalized"]);
    assert.equal(privateValues[keys.run].runId, "private-run");
    assert.equal(privateValues[keys.report][0].id, "private-report");
    assert.deepEqual(privateValues[keys.finalized], ["private-finalized"]);
});

test("missing or failing private session storage refuses access without local fallback", async () => {
    const local = { [keys.run]: { runId: "must-not-read-or-write" } };
    const missing = createContext({ incognito: true, local, session: null });
    const failSetBacking = {};
    const failing = createContext({
        incognito: true,
        local,
        session: failSetBacking,
        sessionOptions: { failSet: true }
    });
    const expectedCode = error => error?.code === "PRIVATE_STORAGE_UNAVAILABLE";

    await assert.rejects(missing.api.readWorkingStorageValues(keys.run), expectedCode);
    await assert.rejects(missing.api.writeWorkingStorageValues({ [keys.run]: { runId: "unsafe" } }), expectedCode);
    await assert.rejects(failing.api.writeWorkingStorageValues({ [keys.run]: { runId: "unsafe" } }), expectedCode);
    assert.equal(local[keys.run].runId, "must-not-read-or-write");
    assert.deepEqual(failSetBacking, {});
});
