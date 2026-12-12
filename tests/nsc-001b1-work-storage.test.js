const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(
    path.join(__dirname, "..", "app", "background.js"),
    "utf8"
);
const helperStart = source.indexOf("function isIncognitoStorageContext");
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

function createContext({ incognito, local, session, privateData = {}, privateOptions } = {}) {
    const localBacking = local || {};
    const sessionBacking = session || {};
    const chrome = {
        extension: { inIncognitoContext: Boolean(incognito) },
        storage: {
            local: createArea(localBacking),
            session: createArea(sessionBacking)
        }
    };
    const context = vm.createContext({ chrome, MeshPrivateStorage: privateData === null ? null : createArea(privateData, privateOptions) });
    vm.runInContext(
        `const LESSONS_RUN_STORAGE_KEY = "${keys.run}"; const LESSONS_CLOSE_TABS_STORAGE_KEY = "${keys.closeTabs}"; const BROWSER_SESSION_STORAGE_KEY = "${keys.browserSession}"; const REPORT_HISTORY_STORAGE_KEY = "${keys.report}"; const FINALIZED_RUN_IDS_STORAGE_KEY = "${keys.finalized}";\n${helperSource}`,
        context,
        { filename: "working-storage-helpers.js" }
    );
    return { api: context.workStorage, local: localBacking, session: sessionBacking, privateData, chrome };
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
    assert.equal(normal.privateData[keys.run], undefined);
});

test("private writes use the off-the-record area and do not change normal data", async () => {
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
    assert.deepEqual(session, sessionBefore);
    assert.equal(privateContext.privateData[keys.run].runId, "private-run");
    assert.equal(privateContext.privateData[keys.closeTabs][0].tabId, 81);
    assert.equal(privateContext.privateData[keys.report][0].id, "private-report");
    assert.deepEqual(privateContext.privateData[keys.finalized], ["private-finalized"]);
    assert.equal(privateContext.privateData[keys.browserSession], "private-session");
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
    assert.equal(privateContext.privateData[keys.run], undefined);
    assert.equal(privateContext.privateData[keys.closeTabs], undefined);
    assert.equal(privateContext.privateData[keys.report], undefined);
    assert.equal(privateContext.privateData[keys.finalized], undefined);
    assert.equal(privateContext.privateData[keys.browserSession], undefined);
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
    const reopenedWorker = createContext({ incognito: true, local, session, privateData: previousWorker.privateData });
    const stale = await reopenedWorker.api.readWorkingStorageValues(Object.values(keys));

    assert.equal(stale[keys.report][0].id, "stale-private-report");
    assert.equal(stale[keys.finalized][0], "stale-private-finalized");
    for (const key of [keys.run, keys.closeTabs, keys.browserSession]) {
        assert.equal(stale[key], undefined);
        assert.equal(reopenedWorker.privateData[key], undefined);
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
    const missing = createContext({ incognito: true, local, privateData: null });
    const failSetBacking = {};
    const failing = createContext({
        incognito: true,
        local,
        privateData: failSetBacking,
        privateOptions: { failSet: true }
    });
    const expectedCode = error => error?.code === "PRIVATE_STORAGE_UNAVAILABLE";

    await assert.rejects(missing.api.readWorkingStorageValues(keys.run), expectedCode);
    await assert.rejects(missing.api.writeWorkingStorageValues({ [keys.run]: { runId: "unsafe" } }), expectedCode);
    await assert.rejects(failing.api.writeWorkingStorageValues({ [keys.run]: { runId: "unsafe" } }), expectedCode);
    assert.equal(local[keys.run].runId, "must-not-read-or-write");
    assert.deepEqual(failSetBacking, {});
});

test("parallel private initialization and writes preserve settings until the off-the-record partition closes", async () => {
    const local = {};
    const session = {};
    const normal = createContext({ local, session });
    const first = createContext({ incognito: true, local, session });
    await Promise.all([
        normal.api.writeWorkingStorageValues({ [keys.report]: [{ id: "ordinary" }] }),
        first.api.writeWorkingStorageValues({ [keys.report]: [{ id: "private" }] }),
        first.api.writeWorkingStorageValues({ settings: { themeMode: "light" } })
    ]);

    // Windows of the same off-the-record profile share the partition.
    const reawakened = createContext({ incognito: true, local, session, privateData: first.privateData });
    const [reports, settings] = await Promise.all([
        reawakened.api.readWorkingStorageValues(keys.report),
        reawakened.api.readWorkingStorageValues("settings")
    ]);
    assert.equal(reports[keys.report][0].id, "private");
    assert.equal(settings.settings.themeMode, "light");

    // A new off-the-record profile has an empty partition even with the same normal backing.
    const newSession = createContext({ incognito: true, local, session });
    assert.equal(Object.keys(await newSession.api.readWorkingStorageValues([keys.report, "settings"])).length, 0);
    assert.equal((await normal.api.readWorkingStorageValues(keys.report))[keys.report][0].id, "ordinary");
});
