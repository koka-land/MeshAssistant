/** MA-003D2.1: actual worker, content controller and lessons panel, with synthetic I/O. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const app = path.resolve(__dirname, "..", "app");
const load = (env, name) => vm.runInContext(
    fs.readFileSync(path.join(app, name), "utf8"), env, { filename: name }
);
const sourceUrl = "https://school.mos.ru/journal";
const runKey = "meshLessonsRunState";
const token = "synthetic-secret-never-in-messages";
process.env.TZ = "America/Los_Angeles";
const now = Date.parse("2026-12-05T07:00:00Z");
const profileContext = { profileId: "901", academicYearId: "15" };
const scenarioUrl = id => "https://uchebnik.mos.ru/composer3/lesson/" + id + "/management";
const ok = data => ({ ok: true, json: async () => data });
const nopEvent = { addListener() {} };

function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}

function invoke(handler, message, sender = {}) {
    return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(Error("No response: " + (message.action || message.target))), 2000);
        const done = response => {
            clearTimeout(timeout);
            resolve(response);
        };
        try {
            if (!handler(message, sender, done)) done();
        } catch (error) {
            clearTimeout(timeout);
            reject(error);
        }
    });
}

function createHarness({ split = false, incognito = false, local = new Map(), session = new Map() } = {}) {
    const tabs = [
        { id: 11, windowId: 7, active: true, url: sourceUrl },
        { id: 12, windowId: 7, active: false, url: sourceUrl },
        { id: 21, windowId: 8, active: true, url: sourceUrl }
    ];
    const defaultStore = incognito ? "1" : "0";
    const privateData = new Map();
    const tabStores = new Map(tabs.map(tab => [tab.id, defaultStore]));
    for (const tab of tabs) tab.incognito = incognito;
    const created = [];
    const removed = [];
    const traffic = [];
    const reads = [];
    const cookieReads = [];
    const diagnostics = [];
    const content = new Map();
    const io = { clock: now, profile: "901", workerFetch: async () => ok([]), onStorageWrite: null };
    let workerMessage, cookieChange, activateTab, attachTab, removeTab;
    let deliverToPanel;

    class Clock extends Date {
        constructor(...args) { super(...(args.length ? args : [io.clock])); }
        static now() { return io.clock; }
    }

    function storage(map) {
        return {
            async get(key) {
                const keys = key === null ? [...map.keys()] : Array.isArray(key) ? key : [key];
                return Object.fromEntries(keys.map(name => [name, structuredClone(map.get(name))]));
            },
            async set(values) {
                io.beforeStorageWrite?.(values);
                for (const [key, value] of Object.entries(values)) map.set(key, structuredClone(value));
                io.onStorageWrite?.(values);
            },
            async remove(key) { for (const name of [key].flat()) map.delete(name); }
        };
    }

    function cookieValues() {
        return { aupd_token: io.signedOut ? "" : token, profile_id: io.profile, aid: "15" };
    }

    const workerChrome = {
        extension: { inIncognitoContext: incognito },
        runtime: {
            getManifest: () => ({ incognito: split ? "split" : "spanning" }),
            onMessage: { addListener(fn) { workerMessage = fn; } },
            async sendMessage(message) {
                traffic.push(structuredClone(message));
                deliverToPanel?.(message, {});
            }
        },
        storage: { local: storage(local), session: storage(session) },
        alarms: { create() {}, clear() {}, onAlarm: nopEvent },
        cookies: {
            async getAllCookieStores() {
                return ["0", "1"].map(id => ({
                    id, tabIds: tabs.filter(tab => tabStores.get(tab.id) === id).map(tab => tab.id)
                }));
            },
            get({ name, storeId }, callback) {
                cookieReads.push({ name, storeId });
                const value = storeId === "1" && io.otherStoreSignedOut ? null : cookieValues()[name];
                callback(value ? { value, storeId: storeId ?? defaultStore } : null);
            },
            onChanged: { addListener(fn) { cookieChange = fn; } }
        },
        tabs: {
            async query(queryInfo = {}) {
                const urlPatterns = Array.isArray(queryInfo.url)
                    ? queryInfo.url
                    : queryInfo.url ? [queryInfo.url] : null;
                const matchesUrl = url => !urlPatterns || urlPatterns.some(pattern => {
                    if (typeof pattern !== "string") return false;
                    const wildcard = pattern.indexOf("*");
                    return wildcard < 0
                        ? url === pattern
                        : url.startsWith(pattern.slice(0, wildcard));
                });
                const targetWindowId = Number.isInteger(queryInfo.windowId)
                    ? queryInfo.windowId
                    : queryInfo.currentWindow === true ? 7 : null;
                return tabs.filter(tab =>
                    (targetWindowId === null || tab.windowId === targetWindowId) &&
                    (queryInfo.active === undefined || tab.active === queryInfo.active) &&
                    matchesUrl(tab.url)
                ).map(tab => ({ ...tab }));
            },
            get(id, callback) { callback(tabs.find(tab => tab.id === id)); },
            create(options, callback) {
                assert.equal(options.windowId, io.expectedOpenWindow ?? 7);
                if (io.failOpening) {
                    workerChrome.runtime.lastError = { message: "Synthetic create failure " + token };
                    callback();
                    delete workerChrome.runtime.lastError;
                    return;
                }
                created.push(structuredClone(options));
                io.onCreateTab?.();
                callback({ id: 100 + created.length });
            },
            remove(id, callback) { removed.push(id); callback(); },
            sendMessage(id, message, callback) {
                const handler = content.get(id);
                if (!handler) {
                    workerChrome.runtime.lastError = { message: "Synthetic tab has no receiver" };
                    callback();
                    delete workerChrome.runtime.lastError;
                    return;
                }
                invoke(handler, message).then(response => {
                    io.afterContentReply?.(response);
                    callback(response);
                });
            },
            onActivated: { addListener(fn) { activateTab = fn; } },
            onUpdated: nopEvent,
            onAttached: { addListener(fn) { attachTab = fn; } },
            onRemoved: { addListener(fn) { removeTab = fn; } }
        }
    };

    function startWorker() {
        const env = vm.createContext({
            chrome: workerChrome, URL, Date: Clock, console, crypto: require("node:crypto"),
            setInterval() { return 1; }, clearInterval() {}, setTimeout() { return 1; },
            fetch(url, options) {
                reads.push({ url: new URL(url), options });
                assert.equal(new URL(url).hostname, "school.mos.ru");
                return io.workerFetch(new URL(url), options);
            }
        });
        env.importScripts = name => load(env, name);
        load(env, "background.js");
        if (incognito) env.MeshPrivateStorage = storage(privateData);
        return env;
    }

    function send(message, tab) {
        traffic.push(structuredClone(message));
        return invoke(workerMessage, message, tab ? { tab: { ...tab }, frameId: 0 } : {});
    }

    function attachContent(tab, respond) {
        const env = vm.createContext({
            window: {},
            document: {
                get cookie() {
                    const values = cookieValues();
                    if (io.documentProfile) values.profile_id = io.documentProfile;
                    return Object.entries(values).map(([key, value]) => key + "=" + value).join("; ");
                }
            },
            URL, Date: Clock, console: { log() {}, warn(...args) { diagnostics.push(args); }, error() {} },
            chrome: { runtime: {
                onMessage: { addListener(fn) { content.set(tab.id, fn); } },
                sendMessage(message, callback) { send(message, tab).then(callback); }
            } },
            async fetch(url, options) {
                const endpoint = new URL(url);
                assert.equal(endpoint.hostname, "school.mos.ru");
                if (endpoint.pathname.endsWith("/sessions")) {
                    return ok({ profiles: [{ id: io.contentTeacherId ?? Number(io.profile), type: "teacher" }] });
                }
                return respond(endpoint, options);
            }
        });
        for (const file of ["js/subject-context.js", "js/settings.js", "js/content-core.js", "js/assistants/lessons.js"]) {
            load(env, file);
        }
        env.window.MeshCore.reportJournalContext = () => {};
        env.window.MeshCore.sendPanelUpdate = message => diagnostics.push(structuredClone(message));
        load(env, "content.js");
        return env.window.MeshLessons;
    }

    function attachPanel() {
        const nodes = {};
        const node = () => ({
            children: [], style: {}, classList: { toggle() {}, add() {}, remove() {} },
            appendChild(child) { this.children.push(child); },
            set innerHTML(value) { this.html = value; this.children = []; },
            get innerHTML() { return this.html; },
            addEventListener() {}, closest() { return null; }
        });
        let tick;
        const env = vm.createContext({
            window: { addEventListener() {} },
            document: {
                getElementById(id) { return nodes[id] ??= node(); },
                createElement: node, addEventListener() {}
            },
            chrome: { runtime: { onMessage: { addListener(fn) { deliverToPanel = fn; } } } },
            currentWindowId: 7,
            currentIsClassJournal: true, journalWindowId: null,
            schoolRulesRequest: 0,
            requestTeacherSession() {}, refreshSchoolRulesUI() {}, invalidateSkillsClasses() {},
            reportsRequest: 0, reportsViewProfile: null,
            renderReportsGrid() {}, resetClearReportsArm() {}, refreshLastReportLink() {},
            Date: Clock, console, setInterval(fn) { tick = fn; return 1; }
        });
        load(env, "js/subject-context.js");
        load(env, "js/lessons-ui.js");
        const panel = env.window.MeshLessonsUI;
        // Load the actual panel listener. Other UI branches are outside lessons routing.
        const panelSource = fs.readFileSync(path.join(app, "sidepanel.js"), "utf8");
        const listenerStart = panelSource.indexOf("chrome.runtime.onMessage.addListener((msg, sender) => {");
        const listenerEnd = panelSource.indexOf('    if (msg.type === "reports:updated")', listenerStart);
        assert.ok(listenerStart >= 0 && listenerEnd > listenerStart);
        vm.runInContext(panelSource.slice(listenerStart, listenerEnd) +
            "window.MeshLessonsUI.handleMessage(msg); });", env);
        panel.init({ onSendRunCommand: message => send({ ...message, windowId: 7 }), onFetchSchedule: () => send({
            windowId: 7, target: "content", payload: { action: "fetch_today_schedule" }
        }) });
        return { panel, list: nodes.lessonsList, nodes, tick: () => tick() };
    }

    return {
        tabs, tabStores, local, created, removed, reads, cookieReads, traffic, diagnostics, io,
        worker: startWorker(), startWorker, send, attachContent, attachPanel,
        changeProfile(profile) {
            io.profile = profile;
            cookieChange({ cookie: { domain: ".school.mos.ru", name: "profile_id", storeId: "0" } });
        },
        replyFrom(id, reply) {
            content.set(id, (message, sender, respond) => {
                respond(reply(message));
                return true;
            });
        },
        move(id, windowId) {
            tabs.find(tab => tab.id === id).windowId = windowId;
            attachTab(id, { newWindowId: windowId });
        },
        close(id) {
            const index = tabs.findIndex(tab => tab.id === id);
            const [tab] = tabs.splice(index, 1);
            removeTab(id, { windowId: tab.windowId });
        },
        signOut() {
            io.signedOut = true;
            cookieChange({ cookie: { domain: ".school.mos.ru", name: "aupd_token", storeId: "0" } });
        },
        activate(id) {
            for (const tab of tabs.filter(tab => tab.windowId === 7)) tab.active = tab.id === id;
            activateTab({ tabId: id, windowId: 7 });
        }
    };
}

const smartPick = {
    action: "smart_pick:lesson", profileContext,
    payload: { academicYearId: 15, teacherId: 701, subjectId: 801, groupId: 802, lessonId: 10 }
};
const planned = [{
    id: 1, subject_id: 801, class_level_id: 99,
    modules: [{ id: 1, topics: [{ lessons: [{ id: 10, scripts: [{ uuid: "synthetic-10" }] }] }] }]
}];
const material = { uuid: "synthetic-10", original_uuid: "888", id: 888, type: "LessonTemplate" };

function useKtp(harness) {
    harness.io.workerFetch = async url => ok(url.pathname.endsWith("lesson_plans") ? planned : [material]);
}

function row(title) {
    return {
        id: 10, subject_id: 801, group_id: 802, subject_name: title, class_unit_name: "7-A",
        begin_at: now + 60000, end_at: now + 2700000, replaced: false,
        scripts_new: [{ uuid: "synthetic-10" }]
    };
}

function start(harness) {
    return harness.send({
        action: "lessons_run:start", profileContext, scheduleDate: "2026-12-05",
        queue: [888, 889].map(id => ({
            id, launchUrl: scenarioUrl(id), displayTitle: "Synthetic " + id,
            scheduledStartAt: now - 60000, scheduledEndAt: now + 2700000, headers: { Authorization: token }
        }))
    }, harness.tabs[0]);
}

const tests = [
    ["Smart Pick accepts the initiating profile and returns KTP with a distinct teacher ID", async () => {
        const h = createHarness();
        useKtp(h);
        const response = await h.send(smartPick, h.tabs[0]);
        assert.equal(response.result?.source, "ktp_direct");
        assert.equal(response.result.scenario.id, "888");
        assert.equal(h.reads.length, 2);
        assert.ok(h.cookieReads.some(read => read.name === "profile_id" && read.storeId === "0"));
        assert.ok(h.cookieReads.every(read => read.name === "aupd_token" || read.storeId === "0"));
        for (const { options } of h.reads) {
            assert.equal(options.headers["profile-id"], "901");
            assert.equal(options.headers.aid, "15");
        }
    }],
    ["Smart Pick refuses mismatch, missing initiator and a different cookie store before fetch", async () => {
        const h = createHarness();
        assert.equal((await h.send({ ...smartPick, profileContext: { ...profileContext, profileId: "902" } }, h.tabs[0])).code,
            "PROFILE_CONTEXT_CHANGED");
        assert.equal((await h.send(smartPick)).code, "PROFILE_CONTEXT_MISSING");
        h.tabStores.set(12, "1");
        assert.equal((await h.send(smartPick, h.tabs[1])).code, "PROFILE_CONTEXT_MISSING");
        assert.equal(h.reads.length, 0);
    }],
    ["Matching school store does not authorize the library", async () => {
        const h = createHarness();
        const payload = {
            ...smartPick.payload, subjectProgramIds: [17], programStatus: "known", classLevelId: 99,
            lessonName: "Synthetic"
        };
        const response = await h.send({ ...smartPick, payload }, h.tabs[0]);
        assert.equal(response.result?.reason, "SUBJECT_PROGRAMS_UNAVAILABLE");
        const verified = await h.worker.readLessonTabContext(h.tabs[0]);
        const withTrustedSyntheticPrograms = await h.worker.pickScenarioForLesson(payload, verified);
        assert.equal(withTrustedSyntheticPrograms.reason, "PROFILE_CONTEXT_MISSING");
        assert.deepEqual(h.reads.map(read => read.url.pathname.split("/").at(-1)), ["lesson_plans", "lesson_plans"]);
    }],
    ["Worker rejects a profile change during Smart Pick bulk reading", async () => {
        const h = createHarness();
        useKtp(h);
        const original = h.io.workerFetch;
        h.io.workerFetch = async (...args) => {
            const response = await original(...args);
            if (args[0].pathname.endsWith("uuids")) h.changeProfile("902");
            return response;
        };
        const result = await h.send(smartPick, h.tabs[0]);
        assert.equal(result.code, "PROFILE_CONTEXT_CHANGED");
        assert.equal(result.result, undefined);
    }],
    ["Content aborts preparation on profile change during attached material lookup", async () => {
        const h = createHarness();
        h.io.contentTeacherId = Number(profileContext.profileId);
        const lessons = h.attachContent(h.tabs[0], async url => {
            if (url.pathname.endsWith("schedule_items")) return ok([row("First profile")]);
            h.changeProfile("902");
            return ok([material]);
        });
        assert.equal((await lessons.prepareAndStartLessons({ allRemaining: true })).code, "PROFILE_CONTEXT_CHANGED");
        assert.ok(!h.traffic.some(message => message.action === "lessons_run:start"));
        assert.equal(h.created.length, 0);
    }],
    ["Queue refuses a prepared owner before start and rechecks after persisting opening", async () => {
        const h = createHarness();
        h.changeProfile("902");
        assert.equal((await start(h)).code, "PROFILE_CONTEXT_CHANGED");
        h.changeProfile("901");
        h.io.onStorageWrite = values => {
            if (values[runKey]?.queue[0].state === "opening") h.changeProfile("902");
        };
        assert.equal((await start(h)).code, "PROFILE_CONTEXT_CHANGED");
        assert.equal(h.created.length, 0);
        assert.equal(h.local.has(runKey), false);
    }],
    ["Queue rejects resume after profile change during pause", async () => {
        const h = createHarness();
        assert.equal((await start(h)).ok, true);
        assert.equal((await h.send({ action: "lessons_run:pause", windowId: 7 })).ok, true);
        h.changeProfile("902");
        assert.equal((await h.send({ action: "lessons_run:resume", windowId: 7 })).ok, false);
        assert.equal(h.created.length, 1);
        assert.equal(h.local.has(runKey), false);
    }],
    ["NSC-003: one window remains usable when another window has an independent session", async () => {
        const h = createHarness();
        const ask = windowId => h.send({ action: "teacher_session:state", windowId });
        assert.equal((await ask(99)).state, "missing");
        h.io.signedOut = true;
        assert.equal((await ask(7)).state, "signed_out");
        assert.equal(h.reads.length, 0);
        h.io.signedOut = false;
        // A second cookie store in a different window must not make window 7 ambiguous.
        h.tabStores.set(21, "1");
        h.io.workerFetch = async url => {
            assert.match(url.pathname, /teacher_profiles\/901$/);
            return ok({ school_integration_id: 711 });
        };
        const confirmed = await ask(7);
        assert.equal(confirmed.state, "authorized");
        assert.equal(h.reads.length, 1);
        assert.equal(confirmed.profileId, undefined);
        h.signOut();
        assert.equal((await ask(7)).state, "signed_out");
        assert.equal(h.reads.length, 1);
    }],
    ["NSC-003: a genuinely ambiguous window with multiple cookie stores fails closed", async () => {
        const h = createHarness();
        h.tabStores.set(12, "1");
        const result = await h.send({ action: "teacher_session:state", windowId: 7 });
        assert.equal(result.state, "ambiguous");
        assert.equal(h.reads.length, 0);
    }],
    ["NSC-003: stale and failed verification cannot unlock the workspace or start a write", async () => {
        const h = createHarness();
        const deferredCheck = deferred();
        const started = deferred();
        h.io.workerFetch = async () => { started.resolve(); return deferredCheck.promise; };
        const pending = h.send({ action: "teacher_session:state", windowId: 7 });
        await started.promise;
        h.changeProfile("902");
        deferredCheck.resolve(ok({ school_integration_id: 711 }));
        assert.equal((await pending).state, "checking");
        h.io.workerFetch = async () => ({ status: 403, ok: false });
        assert.equal((await h.send({ action: "teacher_session:state", windowId: 7 })).state, "signed_out");
        let forwarded = 0;
        h.replyFrom(11, () => { forwarded++; return { ok: true }; });
        const refused = await h.send({ target: "content", windowId: 7,
            payload: { action: "start", profileContext: { ...profileContext, profileId: "902" } } });
        assert.equal(refused.code, "TEACHER_NOT_AUTHORIZED");
        assert.equal(forwarded, 0);
    }],
    ["NSC-B4: closing the last journal and reopening a login page cannot restore old authorization", async () => {
        const h = createHarness();
        h.close(12);
        h.close(21);
        const ask = () => h.send({ action: "teacher_session:state", windowId: 7 });
        const started = deferred(), response = deferred();
        h.io.workerFetch = async () => { started.resolve(); return response.promise; };
        const previous = ask();
        await started.promise;
        h.close(11);
        assert.equal((await ask()).state, "missing");
        h.tabs.push({ id: 31, windowId: 7, active: true, url: "https://school.mos.ru/" });
        h.tabStores.set(31, "0");
        response.resolve(ok({ school_integration_id: 711 }));
        assert.notEqual((await previous).state, "authorized");
        assert.equal((await ask()).state, "signed_out");
        assert.equal((await h.send({ action: "reports:list", windowId: 7 })).ok, false);
        h.changeProfile("902");
        h.tabs[0].url = sourceUrl;
        h.io.workerFetch = async url => {
            assert.match(url.pathname, /teacher_profiles\/902$/);
            return ok({ school_integration_id: 711 });
        };
        assert.equal((await ask()).state, "authorized");
    }],
    ["NSC-B5: panel and reports block an active login page, follow the journal from an unrelated tab", async () => {
        const h = createHarness({ split: true });
        h.io.workerFetch = async () => ok({ school_integration_id: 711 });
        h.tabs[0].url = "https://school.mos.ru/";
        const journal = h.tabs[1];
        const ask = () => h.send({ action: "teacher_session:state", windowId: 7 });
        const list = () => h.send({ action: "reports:list", windowId: 7 });
        const saved = await h.send({ action: "reports:save", profileContext,
            report: { assistantId: "skills", summary: { classes: 1 }, items: [] } }, journal);
        assert.equal(saved.ok, true);
        assert.equal((await ask()).state, "workspace_missing");
        assert.equal((await list()).ok, false);
        h.tabs[0].url = "https://example.org/";
        assert.equal((await ask()).state, "authorized");
        h.move(12, 8);
        assert.equal((await ask()).state, "authorized");
        assert.equal((await list()).reports[0].id, saved.id);
        for (const id of [12, 21]) h.replyFrom(id, () => ({ ok: true, classes: [], profileContext }));
        assert.equal((await h.send({ target: "content", windowId: 7,
            payload: { action: "fetch_skills_classes" } })).ok, true);
        h.changeProfile("902");
        assert.equal((await list()).reports.length, 0);
        h.tabs.find(tab => tab.id === 12).incognito = true;
        h.tabs.find(tab => tab.id === 21).incognito = true;
        assert.equal((await ask()).state, "missing");
    }],
    ["NSC-B5: concurrent normal and private reports remain separate after a worker restart", async () => {
        const local = new Map(), session = new Map();
        const normal = createHarness({ split: true, local, session });
        const privateMode = createHarness({ split: true, incognito: true, local, session });
        const [first, second] = await Promise.all([normal, privateMode].map((h, index) => {
            h.io.workerFetch = async () => ok({ school_integration_id: 711 });
            return h.send({ action: "reports:save", profileContext,
                report: { assistantId: "skills", summary: { classes: index + 1 }, items: [] } }, h.tabs[0]);
        }));
        assert.equal(first.ok, true);
        assert.equal(second.ok, true);
        privateMode.startWorker();
        const [a, b] = await Promise.all([normal, privateMode].map(h => h.send({ action: "reports:list", windowId: 7 })));
        assert.equal(a.reports.length, 1);
        assert.equal(b.reports.length, 1);
        assert.equal(a.reports[0].id, first.id);
        assert.equal(b.reports[0].id, second.id);
        assert.equal((await normal.send({ action: "reports:get", windowId: 7, id: second.id })).code, "REPORT_NOT_FOUND");
        assert.equal((await privateMode.send({ action: "reports:get", windowId: 7, id: first.id })).code, "REPORT_NOT_FOUND");
    }],
    ["MA-REL-002.1: confirmed settings are routed across windows and reject another profile", async () => {
        const h = createHarness();
        h.tabs[0].url = h.tabs[1].url = "https://school.mos.ru/";
        const tab = h.tabs[2];
        tab.url = "https://school.mos.ru/teacher/account/schedule";
        tab.active = false;
        h.replyFrom(tab.id, ({ action }) => {
            assert.equal(action, "sync_school_mark_rules");
            return { ok: true, rules: { ...profileContext, updatedAt: "2026-12-05", mark5: 4.65 } };
        });
        const request = { target: "content", windowId: 7, payload: { action: "sync_school_mark_rules" } };
        assert.equal((await h.send(request)).rules.mark5, 4.65);
        h.changeProfile("902");
        assert.equal((await h.send(request)).code, "PROFILE_CONTEXT_CHANGED");
        h.tabStores.set(tab.id, "1");
        assert.equal((await h.send(request)).ok, false);
    }],
    ["MA-LESSON-001.1: tab activation, transfer and closing the panel preserve one timer", async () => {
        const h = createHarness();
        assert.equal((await start(h)).ok, true);
        const initial = h.local.get(runKey);
        h.activate(12);
        h.move(11, 9);
        h.io.expectedOpenWindow = 9;
        // The worker has no attached side panel during this tick.
        h.io.clock = now + 60_000;
        await h.worker.tickLessonsRun();
        const recovered = await h.send({ action: "lessons_run:state", windowId: 9 });
        assert.equal(recovered.state.runId, initial.runId);
        assert.equal(recovered.state.lessonEndsAt, initial.lessonEndsAt);
        assert.equal(recovered.state.remainingSec, 540);
        assert.equal(h.created.length, 1);
        assert.equal((await h.send({ action: "lessons_run:state", windowId: 7 })).active, false);
        h.io.clock = now + 601_000;
        await h.worker.tickLessonsRun();
        assert.equal((await h.send({ action: "lessons_run:state", windowId: 9 })).state.currentIndex, 1);
        assert.equal(h.created.length, 2);
    }],
    ["NSC-B4: closing the original tab stops the queue with another journal still open", async () => {
        const h = createHarness();
        assert.equal((await start(h)).ok, true);
        h.close(11);
        assert.equal((await h.send({ action: "lessons_run:state", windowId: 7 })).active, false);
        assert.equal(h.local.has(runKey), false);
        assert.equal(h.local.get("reportHistory")[0].lessons[0].technicalResult, "interrupted_unknown");
        assert.equal(h.created.length, 1);
    }],
    ["MA-LESSON-001.2: authorization loss protects the stopped run and records interruption", async () => {
        const h = createHarness();
        assert.equal((await start(h)).ok, true);
        h.signOut();
        assert.equal((await h.send({ action: "lessons_run:state", windowId: 7 })).active, false);
        assert.equal(h.local.has(runKey), false);
        assert.equal(h.local.get("reportHistory")[0].lessons[0].technicalResult, "interrupted_unknown");
        const stop = h.traffic.find(message => message.protectedStop);
        assert.equal(stop.type, "error");
        assert.equal(stop.counterText, undefined);
        assert.equal(stop.reportId, undefined);
    }],
    ["Queue rechecks the owner after persisting opening for the next lesson", async () => {
        const h = createHarness();
        assert.equal((await start(h)).ok, true);
        h.io.onStorageWrite = values => {
            if (values[runKey]?.queue[1].state === "opening") h.changeProfile("902");
        };
        h.io.clock = now + 601000;
        await h.worker.tickLessonsRun();
        assert.equal(h.created.length, 1);
        assert.equal(h.local.has(runKey), false);
    }],
    ["Restart preserves a matching owner and blocks an ownerless old queue", async () => {
        const h = createHarness();
        assert.equal((await start(h)).ok, true);
        const state = h.local.get(runKey);
        h.startWorker();
        const recovered = await h.send({ action: "lessons_run:state", windowId: 7 });
        assert.equal(recovered.active, true);
        assert.equal(recovered.state.runId, state.runId);
        assert.equal(h.created.length, 1);
        h.changeProfile("902");
        h.startWorker();
        const mismatched = await h.send({ action: "lessons_run:state", windowId: 7 });
        assert.ok(!mismatched.active);
        assert.equal(h.local.has(runKey), false);
        assert.equal(h.created.length, 1);
        h.changeProfile("901");
        delete state.owner;
        h.local.set(runKey, state);
        h.startWorker();
        const refused = await h.send({ action: "lessons_run:state", windowId: 7 });
        assert.ok(!refused.active);
        assert.equal(h.local.has(runKey), false);
        assert.equal(h.created.length, 1);
    }],
    ["Schedule keeps the newer of two replies delivered in reverse order", async () => {
        const h = createHarness();
        const entered = deferred();
        const old = deferred();
        let calls = 0;
        h.attachContent(h.tabs[0], () => {
            if (++calls === 1) { entered.resolve(); return old.promise; }
            return ok([row("Newest schedule")]);
        });
        const { panel, list } = h.attachPanel();
        const first = panel.requestTodaySchedule(true);
        await entered.promise;
        await panel.requestTodaySchedule(true);
        old.resolve(ok([row("Old schedule")]));
        await first;
        assert.match(list.children[0].innerHTML, /Newest schedule/);
    }],
    ["Schedule rejects another tab in the same window and never falls back to another window", async () => {
        const h = createHarness();
        const entered = deferred();
        const old = deferred();
        h.attachContent(h.tabs[0], () => { entered.resolve(); return old.promise; });
        h.attachContent(h.tabs[1], () => ok([row("Second tab")]));
        const { panel, list } = h.attachPanel();
        const first = panel.requestTodaySchedule(true);
        await entered.promise;
        h.activate(12);
        await panel.requestTodaySchedule(true);
        await h.send({ target: "sidepanel", type: "today_schedule", lessons: [{ displayTitle: "First tab push" }] }, h.tabs[0]);
        old.resolve(ok([row("First tab")]));
        await first;
        assert.match(list.children[0].innerHTML, /Second tab/);
        const reply = await h.send({ target: "content", windowId: 999, payload: { action: "fetch_today_schedule" } });
        assert.equal(reply.ok, false);
        assert.equal(reply.isSchoolMos, false);
    }],
    ["A profile change clears rows, rejects late old data and renders distinct new data", async () => {
        const h = createHarness();
        const entered = deferred();
        const old = deferred();
        let calls = 0;
        h.attachContent(h.tabs[0], () => {
            if (++calls === 2) { entered.resolve(); return old.promise; }
            return ok([row(h.io.profile === "901" ? "Previous profile" : "Replacement profile")]);
        });
        const { panel, list } = h.attachPanel();
        await panel.requestTodaySchedule(true);
        assert.match(list.children[0].innerHTML, /Previous profile/);
        const pending = panel.requestTodaySchedule(true);
        await entered.promise;
        h.changeProfile("902");
        assert.equal(list.children.length, 0);
        await panel.requestTodaySchedule(true);
        assert.match(list.children[0].innerHTML, /Replacement profile/);
        old.resolve(ok([row("Late previous profile")]));
        await pending;
        assert.match(list.children[0].innerHTML, /Replacement profile/);
    }],
    ["Queue closes a tab created during a profile change and publishes no success", async () => {
        const h = createHarness();
        h.io.onCreateTab = () => h.changeProfile("902");
        const response = await start(h);
        assert.equal(response.code, "PROFILE_CONTEXT_CHANGED");
        assert.deepEqual(h.removed, [101]);
        assert.equal(h.local.has(runKey), false);
        assert.ok(!h.traffic.some(message => message.type === "progress"));
    }],
    ["Resume rechecks the context after storing RUNNING", async () => {
        const h = createHarness();
        assert.equal((await start(h)).ok, true);
        assert.equal((await h.send({ action: "lessons_run:pause", windowId: 7 })).ok, true);
        h.io.onStorageWrite = values => {
            if (values[runKey]?.status === "running") h.changeProfile("902");
        };
        assert.equal((await h.send({ action: "lessons_run:resume", windowId: 7 })).code, "PROFILE_CONTEXT_CHANGED");
        assert.equal(h.local.has(runKey), false);
        assert.ok(!h.traffic.some(message => message.type === "paused" && !message.isPaused));
    }],
    ["Pause and state reads withhold snapshots if the profile changes during persistence", async () => {
        for (const action of ["pause", "state"]) {
            const h = createHarness();
            assert.equal((await start(h)).ok, true);
            if (action === "state") h.io.clock = now + 601000;
            h.io.onStorageWrite = values => {
                if (values[runKey]) h.changeProfile("902");
            };
            const response = await h.send({ action: "lessons_run:" + action, windowId: 7 });
            assert.equal(response.code, "PROFILE_CONTEXT_CHANGED");
            assert.equal(response.state, undefined);
            assert.equal(h.local.has(runKey), false);
            assert.ok(!h.traffic.some(message => message.type === "paused"));
        }
    }],
    ["Visible panel refreshes automatically and ignores invalidation from another window", async () => {
        const h = createHarness();
        let calls = 0;
        h.attachContent(h.tabs[0], () => {
            calls += 1;
            return ok([row("Profile " + h.io.profile)]);
        });
        const { panel, list } = h.attachPanel();
        const flush = () => new Promise(resolve => setImmediate(resolve));
        panel.setVisible(true);
        await flush();
        assert.match(list.children[0].innerHTML, /Profile 901/);
        await h.send({ target: "sidepanel", type: "lessons_schedule_invalidated", windowId: 8 });
        await flush();
        assert.equal(calls, 1);
        h.changeProfile("902");
        await flush();
        assert.equal(calls, 2);
        assert.match(list.children[0].innerHTML, /Profile 902/);
    }],
    ["The worker rejects an old tab reply even without panel request generation", async () => {
        const h = createHarness();
        const entered = deferred();
        const old = deferred();
        h.attachContent(h.tabs[0], () => { entered.resolve(); return old.promise; });
        const pending = h.send({
            windowId: 7, target: "content", payload: { action: "fetch_today_schedule" }
        });
        await entered.promise;
        h.activate(12);
        old.resolve(ok([row("Old tab")]));
        const response = await pending;
        assert.equal(response.code, "PROFILE_CONTEXT_CHANGED");
        assert.equal(response.lessons, undefined);
    }],
    ["Unscoped and foreign window commands cannot read or open the queue", async () => {
        const h = createHarness();
        assert.equal((await start(h)).ok, true);
        assert.equal((await h.send({ action: "lessons_run:state" })).code, "PROFILE_CONTEXT_MISSING");
        const foreign = await h.send({ action: "lessons_run:state", windowId: 8 });
        assert.equal(foreign.state, null);
        assert.equal((await h.send({ action: "lessons_run:open_screen", windowId: 8 })).code, "PROFILE_CONTEXT_CHANGED");
        assert.equal(h.created.length, 1);
        assert.ok(h.traffic.filter(message => message.assistantId === "lessons")
            .every(message => message.windowId === 7));
    }],
    ["The worker rejects a profile change after a successful content reply", async () => {
        const h = createHarness();
        h.attachContent(h.tabs[0], () => ok([row("Old content")]));
        h.io.afterContentReply = response => {
            assert.equal(response.ok, true);
            h.changeProfile("902");
        };
        const response = await h.send({
            windowId: 7, target: "content", payload: { action: "fetch_today_schedule" }
        });
        assert.equal(response.code, "PROFILE_CONTEXT_CHANGED");
        assert.equal(response.lessons, undefined);
    }],
    ["The document cannot read a different profile under a stable worker profile", async () => {
        const h = createHarness();
        h.io.documentProfile = "902";
        h.attachContent(h.tabs[0], () => { throw Error("Unexpected schedule read"); });
        const response = await h.send({
            windowId: 7, target: "content", payload: { action: "fetch_today_schedule" }
        });
        assert.equal(response.code, "PROFILE_CONTEXT_CHANGED");
        assert.equal(response.lessons, undefined);
    }],
    ["Smart Pick cannot relay a raw material URL without an accepted identifier", async () => {
        const h = createHarness();
        h.io.workerFetch = async url => ok(url.pathname.endsWith("lesson_plans") ? planned : [{
            uuid: "synthetic-10", type: "LessonTemplate", url: scenarioUrl(888) + "?auth=" + token
        }]);
        const response = await h.send(smartPick, h.tabs[0]);
        assert.equal(response.result?.ok, false);
        assert.doesNotMatch(JSON.stringify(response), /synthetic-secret/);
    }],
    ["Schedule sends separate class number and dictionary ID and unknown program provenance", async () => {
        for (const classLevelId of [99, undefined]) {
            const h = createHarness();
            useKtp(h);
            const lessons = h.attachContent(h.tabs[0], url => {
                assert.ok(url.pathname.endsWith("schedule_items"));
                return ok([{ ...row("Synthetic subject"), class_level_id: classLevelId,
                    scripts_new: [], subject_program_ids: [301] }]);
            });
            assert.equal((await lessons.prepareAndStartLessons({ allRemaining: true, autoAttach: true })).ok, true);
            const request = h.traffic.find(message => message.action === "smart_pick:lesson");
            assert.equal(request.payload.classLevelId, classLevelId ?? null);
            assert.equal(request.payload.classNumber, 7);
            assert.equal(request.payload.classLevel, undefined);
            assert.equal(request.payload.programStatus, "unknown");
            assert.deepEqual(request.payload.subjectProgramIds, []);
        }
    }],
    ["Attached material must be requested, complete, explicitly typed and match the original ID", async () => {
        for (const [response, code] of [
            [ok([{ ...material, uuid: "unrelated" }]), "INVALID_MATERIALS_RESPONSE"],
            [ok([material, material]), "INVALID_MATERIALS_RESPONSE"],
            [ok([]), "MATERIALS_RESPONSE_INCOMPLETE"],
            [ok([{ ...material, type: undefined }]), "ATTACHED_MATERIAL_UNVERIFIED"],
            [ok([{ ...material, type: "Document" }]), "ATTACHED_MATERIAL_UNVERIFIED"],
            [ok([{ ...material, original_uuid: "889" }]), "ATTACHED_MATERIAL_UNVERIFIED"],
            [{ ok: false }, "MATERIALS_READ_FAILED"]
        ]) {
            const h = createHarness();
            h.io.contentTeacherId = Number(profileContext.profileId);
            const lessons = h.attachContent(h.tabs[0], (url, options) => {
                if (url.pathname.endsWith("schedule_items")) return ok([{
                    ...row("Synthetic"), scripts_new: [{ uuid: "synthetic-10", original_uuid: "888" }]
                }]);
                assert.deepEqual(JSON.parse(options.body), ["synthetic-10"]);
                return response;
            });
            const result = await lessons.prepareAndStartLessons({ allRemaining: true });
            assert.equal(result.code, code);
            assert.equal(h.created.length, 0);
            assert.ok(!h.traffic.some(message => message.action === "lessons_run:start"));
        }
    }],
    ["KTP fallback reads only neighbors of the same confirmed subject, plan and unique module", async () => {
        for (const [planId, targetModuleId, neighborModuleId, isSame] of [
            [1, 21, "021", true], [1, undefined, 21, false], [undefined, 21, 21, false],
            [1, 21, 22, false], [1, 21, 21, false]
        ]) {
            const h = createHarness();
            const target = { id: 10, ordinal: 1, scripts: [] };
            const neighbor = { id: 11, ordinal: 2, scripts: [{ uuid: "synthetic-10" }] };
            const module = (id, lessons) => ({ id, topics: [{ lessons }] });
            const modules = isSame || planId === undefined
                ? [module(neighborModuleId, [target, neighbor])]
                : [module(targetModuleId, [target]), module(neighborModuleId, [neighbor])];
            h.io.workerFetch = async url => ok(url.pathname.endsWith("lesson_plans")
                ? [{ id: planId, subject_id: 801, class_level_id: 99, modules }]
                : [material]);
            const verified = await h.worker.readLessonTabContext(h.tabs[0]);
            const response = await h.worker.pickScenarioForLesson({
                ...smartPick.payload, programStatus: "known", subjectProgramIds: [17]
            }, verified);
            assert.equal(response.ok, isSame);
            if (isSame) assert.equal(response.source, "ktp_fallback");
            assert.equal(h.reads.length, isSame ? 2 : 1);
        }
    }],
    ["Unverified programs in the schedule or message cannot enable alternative lookups", async () => {
        const h = createHarness();
        h.io.contentTeacherId = 701;
        const lessons = h.attachContent(h.tabs[0], url => {
            assert.ok(url.pathname.endsWith("schedule_items"));
            return ok([{ ...row("Unconfirmed programs"), scripts_new: [], subject_program_ids: [301] }]);
        });
        const response = await lessons.prepareAndStartLessons({ allRemaining: true, autoAttach: true });
        assert.equal(response.code, "PROFILE_CONTEXT_MISSING");
        const forgedStatus = await h.send({ ...smartPick, payload: {
            ...smartPick.payload, programStatus: "known", subjectProgramIds: [301]
        } }, h.tabs[0]);
        assert.equal(forgedStatus.result?.reason, "SUBJECT_PROGRAMS_UNAVAILABLE");
        assert.ok(h.reads.every(read => read.url.pathname.endsWith("lesson_plans")));
        assert.equal(h.created.length, 0);
    }],
    ["An attached lesson with unverified group or subject never reads materials", async () => {
        for (const ids of [{ group_id: null }, { subject_id: "bad" }]) {
            const h = createHarness();
            let materialReads = 0;
            const lessons = h.attachContent(h.tabs[0], url => {
                if (url.pathname.endsWith("schedule_items")) return ok([{ ...row("Unverified subject"), ...ids }]);
                materialReads += 1;
                return ok([material]);
            });
            assert.equal((await lessons.prepareAndStartLessons({ allRemaining: true })).code, "SUBJECT_CONTEXT_MISSING");
            assert.equal(materialReads, 0);
            assert.equal(h.created.length, 0);
        }
    }],
    ["Attached selection follows request order and autoAttach can independently use verified KTP", async () => {
        for (const refuse of [false, true]) {
            const h = createHarness();
            h.io.contentTeacherId = Number(profileContext.profileId);
            useKtp(h);
            const second = { ...material, uuid: "synthetic-11", original_uuid: "889" };
            const lessons = h.attachContent(h.tabs[0], url => url.pathname.endsWith("schedule_items")
                ? ok([{ ...row("Two attachments"), scripts_new: [{ uuid: material.uuid }, { uuid: second.uuid }] }])
                : refuse ? ok([]) : ok([second, material]));
            const response = await lessons.prepareAndStartLessons({ allRemaining: true, autoAttach: true });
            assert.equal(response.ok, true);
            assert.equal(response.state.queue[0].materialId, "888");
            assert.equal(response.state.queue[0].pickedBySmartPick, refuse);
        }
    }],
    ["Moscow midnight refreshes the query, panel date and rows in a different browser timezone", async () => {
        const h = createHarness();
        h.io.clock = Date.parse("2026-12-05T20:59:15Z");
        assert.notEqual(new Date(h.io.clock).getHours(), 23);
        const dates = [];
        h.attachContent(h.tabs[0], url => {
            const from = url.searchParams.get("from");
            assert.equal(url.searchParams.get("to"), from);
            dates.push(from);
            const begin = Date.parse(from + "T10:00:00+03:00");
            return ok([{ ...row("Day " + from), begin_at: begin, end_at: begin + 2700000 }]);
        });
        const { panel, nodes, list, tick } = h.attachPanel();
        await panel.requestTodaySchedule(true);
        assert.match(nodes.lessonsDateLabel.textContent, /05\.12/);
        assert.match(list.children[0].innerHTML, /Day 2026-12-05/);
        h.io.clock = Date.parse("2026-12-05T21:00:00Z");
        tick();
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(dates, ["2026-12-05", "2026-12-06"]);
        assert.match(nodes.lessonsDateLabel.textContent, /06\.12/);
        assert.match(list.children[0].innerHTML, /Day 2026-12-06/);
    }],
    ["Absolute endpoints control display and launch even when duration disagrees", async () => {
        const h = createHarness();
        const fixture = {
            ...row("Absolute lesson"),
            begin_at: "2026-12-05T07:00:00Z",
            end_at: "2026-12-05T07:02:00Z",
            duration: 45
        };
        let materialReads = 0;
        const lessons = h.attachContent(h.tabs[0], url => {
            if (url.pathname.endsWith("schedule_items")) return ok([fixture]);
            materialReads += 1;
            return ok([material]);
        });
        const { panel, nodes, list, tick } = h.attachPanel();
        await panel.requestTodaySchedule(true);
        assert.match(list.children[0].innerHTML, /10:00.*10:02/s);
        assert.match(list.children[0].className, /is-current/);
        assert.equal(nodes.startLessonsBtn.disabled, false);
        h.io.clock = now + 120000;
        tick();
        assert.match(list.children[0].className, /is-past/);
        assert.equal(nodes.startLessonsBtn.disabled, true);
        assert.equal((await lessons.prepareAndStartLessons({ allRemaining: true })).code, "NO_ELIGIBLE_LESSONS");
        assert.equal(materialReads, 0);
    }],
    ["An old-day route reply is dropped and retried once on the new day", async () => {
        const h = createHarness();
        h.io.clock = Date.parse("2026-12-05T20:59:59Z");
        const entered = deferred();
        const old = deferred();
        const dates = [];
        h.attachContent(h.tabs[0], url => {
            const day = url.searchParams.get("from");
            dates.push(day);
            if (day === "2026-12-05") { entered.resolve(); return old.promise; }
            return ok([{ ...row("New-day response"), begin_at: now + 86400000, end_at: now + 89100000 }]);
        });
        const { panel, list } = h.attachPanel();
        const request = panel.requestTodaySchedule(true);
        await entered.promise;
        h.io.clock += 1000;
        old.resolve(ok([row("Late previous day")]));
        await request;
        assert.deepEqual(dates, ["2026-12-05", "2026-12-06"]);
        assert.match(list.children[0].innerHTML, /New-day response/);
    }],
    ["Midnight clears displayed rows before a forced refresh settles and blocks start", async () => {
        const h = createHarness();
        h.io.clock = Date.parse("2026-12-05T20:59:58Z");
        const old = deferred();
        const entered = deferred();
        const fresh = deferred();
        let calls = 0;
        h.attachContent(h.tabs[0], () => {
            calls += 1;
            if (calls === 1) return ok([row("Old visible row")]);
            if (calls === 2) { entered.resolve(); return old.promise; }
            return fresh.promise;
        });
        const { panel, nodes, list, tick } = h.attachPanel();
        await panel.requestTodaySchedule(true);
        assert.match(list.children[0].innerHTML, /Old visible row/);
        const pending = panel.requestTodaySchedule(true);
        await entered.promise;
        h.io.clock += 2000;
        tick();
        assert.equal(list.children.length, 0);
        assert.equal(nodes.startLessonsBtn.disabled, true);
        assert.match(nodes.lessonsDateLabel.textContent, /06\.12/);
        old.resolve(ok([row("Delayed old row")]));
        await pending;
        assert.equal(list.children.length, 0);
        fresh.resolve(ok([{ ...row("New visible row"), begin_at: now + 86400000, end_at: now + 89100000 }]));
        await new Promise(resolve => setImmediate(resolve));
        assert.match(list.children[0].innerHTML, /New visible row/);
    }],
    ["Malformed calendar/clock/duration and off-day rows cannot reach preparation", async () => {
        for (const [fields, code] of [
            [{ begin_at: "2026-02-30T10:00:00+03:00" }, "SCHEDULE_REVIEW_REQUIRED"],
            [{ begin_at: "2026-12-05T24:00:00+03:00" }, "SCHEDULE_REVIEW_REQUIRED"],
            [{ begin_at: null, time: [null, 15] }, "SCHEDULE_REVIEW_REQUIRED"],
            [{ begin_at: null, time: ["", 15] }, "SCHEDULE_REVIEW_REQUIRED"],
            [{ end_at: null, duration: 0 }, "SCHEDULE_REVIEW_REQUIRED"],
            [{ end_at: null, duration: "bad" }, "SCHEDULE_REVIEW_REQUIRED"],
            [{ begin_at: now + 86400000, end_at: now + 89100000 }, "INVALID_SCHEDULE_RESPONSE"]
        ]) {
            const h = createHarness();
            const lessons = h.attachContent(h.tabs[0], url => {
                assert.ok(url.pathname.endsWith("schedule_items"));
                return ok([{ ...row("Wrong interval"), ...fields }]);
            });
            assert.equal((await lessons.prepareAndStartLessons({ allRemaining: true })).code, code);
            assert.equal(h.created.length, 0);
        }
    }],
    ["First opening is refused if the Moscow day changes during worker persistence", async () => {
        const h = createHarness();
        h.io.clock = Date.parse("2026-12-05T20:59:59Z");
        h.io.onStorageWrite = values => {
            if (values[runKey]?.queue[0].state === "opening") h.io.clock += 1000;
        };
        const response = await h.send({
            action: "lessons_run:start", profileContext, scheduleDate: "2026-12-05",
            queue: [{ id: 888, launchUrl: scenarioUrl(888), scheduledStartAt: h.io.clock - 60000, scheduledEndAt: h.io.clock + 2700000 }]
        }, h.tabs[0]);
        assert.equal(response.code, "SCHEDULE_DAY_CHANGED");
        assert.equal(h.created.length, 0);
        assert.equal(h.local.has(runKey), false);
    }],
    ["Service worker cannot restore an unconfirmed first opening after Moscow midnight", async () => {
        const h = createHarness();
        h.io.clock = Date.parse("2026-12-05T20:59:59Z");
        let intermediate;
        h.io.onStorageWrite = values => {
            if (values[runKey]?.queue[0].state === "opening") intermediate = structuredClone(values[runKey]);
        };
        const response = await h.send({
            action: "lessons_run:start", profileContext, scheduleDate: "2026-12-05",
            queue: [{ id: 888, launchUrl: scenarioUrl(888), scheduledStartAt: h.io.clock - 60000, scheduledEndAt: h.io.clock + 2700000 }]
        }, h.tabs[0]);
        assert.equal(response.ok, true);
        assert.equal(intermediate.startingScheduleDate, "2026-12-05");
        h.local.set(runKey, intermediate);
        h.io.clock += 1000;
        h.startWorker();
        const recovered = await h.send({ action: "lessons_run:resume", windowId: 7 });
        assert.equal(recovered.ok, false);
        assert.equal(h.created.length, 1);
        assert.equal(h.local.has(runKey), false);
    }],
    ["Resuming a restored first opening rechecks the draft day at the next opening", async () => {
        const h = createHarness();
        h.io.clock = Date.parse("2026-12-05T20:59:58Z");
        let intermediate;
        h.io.onStorageWrite = values => {
            if (values[runKey]?.queue[0].state === "opening") intermediate = structuredClone(values[runKey]);
        };
        const response = await h.send({
            action: "lessons_run:start", profileContext, scheduleDate: "2026-12-05",
            queue: [888, 889].map(id => ({
                id, launchUrl: scenarioUrl(id), scheduledStartAt: h.io.clock - 60000, scheduledEndAt: h.io.clock + 2700000
            }))
        }, h.tabs[0]);
        assert.equal(response.ok, true);
        h.local.set(runKey, intermediate);
        h.startWorker();
        h.io.onStorageWrite = values => {
            if (values[runKey]?.queue[1].state === "opening") h.io.clock += 2000;
        };
        const resumed = await h.send({ action: "lessons_run:resume", windowId: 7 });
        assert.equal(resumed.code, "SCHEDULE_DAY_CHANGED");
        assert.equal(h.created.length, 1);
        assert.equal(h.local.has(runKey), false);
    }],
    ["Routing selects the active tab and reports when its content receiver is missing", async () => {
        const h = createHarness();
        h.tabs[0].url += "?synthetic-private-route";
        let otherReads = 0;
        h.attachContent(h.tabs[1], () => { otherReads += 1; return ok([row("Other tab")]); });
        const request = { windowId: 7, target: "content", payload: { action: "fetch_today_schedule" } };
        const unavailable = await h.send(request);
        assert.equal(unavailable.ok, false);
        assert.match(unavailable.error, /Нет связи/);
        assert.doesNotMatch(JSON.stringify(unavailable), /synthetic-private-route/);
        assert.equal(otherReads, 0);
        h.activate(12);
        const recovered = await h.send(request);
        assert.equal(recovered.ok, true);
        assert.equal(otherReads, 1);
    }],
    ["An all-failed lessons report is readable only by the verified owner", async () => {
        const h = createHarness();
        h.io.failOpening = true;
        const reply = await start(h);
        assert.equal(reply.code, "OPEN_TAB_FAILED");
        assert.equal(reply.error, "TAB_CREATE_FAILED");
        assert.doesNotMatch(JSON.stringify([reply, h.traffic.filter(message => message.target === "sidepanel"), [...h.local]]), /synthetic-secret/);
        assert.ok(reply.reportId);
        const page = { action: "reports:get", windowId: 7, id: reply.reportId };
        assert.equal((await h.send(page)).report.id, reply.reportId);
        h.changeProfile("902");
        assert.equal((await h.send(page)).code, "REPORT_NOT_FOUND");
    }],
    ["Skills start refuses a different profile or missing source window before forwarding", async () => {
        const h = createHarness();
        const request = { target: "content", windowId: 7, payload: {
            action: "start", profileContext, selectedClasses: [{ groupIds: [21] }]
        } };
        h.changeProfile("902");
        assert.equal((await h.send(request)).code, "PROFILE_CONTEXT_CHANGED");
        const withoutSource = await h.send({ ...request, windowId: 999 });
        assert.equal(withoutSource.isSchoolMos, false);
    }],
    ["Report quota errors never keep a terminal lessons queue active", async () => {
        for (const action of ["stop", "timer", "failed-start"]) {
            const h = createHarness();
            const old = [{ id: "legacy-unowned", assistantId: "lessons" }];
            h.local.set("reportHistory", old);
            let rejected = 0;
            h.io.beforeStorageWrite = values => {
                if (values.reportHistory) {
                    rejected += 1;
                    assert.ok(Array.isArray(values.meshFinalizedRunIds));
                    throw Error("QUOTA_BYTES " + token);
                }
            };
            let result;
            if (action === "failed-start") {
                h.io.failOpening = true;
                result = await start(h);
                assert.equal(result.code, "OPEN_TAB_FAILED");
            } else {
                const started = await h.send({
                    action: "lessons_run:start", profileContext, scheduleDate: "2026-12-05",
                    queue: [{ id: 888, launchUrl: scenarioUrl(888), scheduledStartAt: now - 60000, scheduledEndAt: now + 2700000 }]
                }, h.tabs[0]);
                assert.equal(started.ok, true);
                if (action === "stop") {
                    result = await h.send({ action: "lessons_run:stop", windowId: 7 });
                    assert.equal(result.ok, true);
                } else {
                    h.io.clock = now + 601000;
                    await h.worker.tickLessonsRun();
                }
            }
            const notice = h.traffic.find(message => message.reportErrorCode === "REPORT_STORAGE_ERROR");
            assert.match(notice.summary, /Не удалось сохранить отчёт/);
            assert.equal(notice.reportId, null);
            if (result) {
                assert.equal(result.reportErrorCode, "REPORT_STORAGE_ERROR");
                assert.equal(result.reportId, null);
            }
            assert.equal(h.local.has(runKey), false);
            assert.deepEqual(h.local.get("reportHistory"), old);
            assert.equal(h.local.has("meshFinalizedRunIds"), false);
            assert.equal(rejected, 1);
            assert.doesNotMatch(JSON.stringify([notice, result]), /QUOTA_BYTES|synthetic-secret/);
        }
    }],
    ["A profile change during final report storage withholds old run metadata", async () => {
        for (const action of ["stop", "timer", "failed-start"]) {
            const h = createHarness();
            h.io.beforeStorageWrite = values => {
                if (values.reportHistory) h.changeProfile("902");
            };
            let result;
            if (action === "failed-start") {
                h.io.failOpening = true;
                result = await start(h);
            } else {
                const started = await h.send({
                    action: "lessons_run:start", profileContext, scheduleDate: "2026-12-05",
                    queue: [{ id: 888, launchUrl: scenarioUrl(888), scheduledStartAt: now - 60000, scheduledEndAt: now + 2700000 }]
                }, h.tabs[0]);
                assert.equal(started.ok, true);
                if (action === "stop") result = await h.send({ action: "lessons_run:stop", windowId: 7 });
                else {
                    h.io.clock = now + 601000;
                    await h.worker.tickLessonsRun();
                }
            }
            const stored = h.local.get("reportHistory")[0];
            assert.equal(stored.owner.profileId, "901");
            if (result) {
                assert.equal(result.code, "PROFILE_CONTEXT_CHANGED");
                assert.equal(result.reportId, undefined);
            }
            assert.ok(!h.traffic.some(message => message.type === "finish" || message.reportId));
            assert.equal(h.local.has(runKey), false);
            const view = await h.send({ action: "reports:list", windowId: 7 });
            assert.equal(view.reports.length, 0);
        }
    }],
    ["Authorization stays in API headers, outside stored state, normal messages and diagnostics", async () => {
        const h = createHarness();
        h.io.contentTeacherId = Number(profileContext.profileId);
        const lessons = h.attachContent(h.tabs[0], url => ok(url.pathname.endsWith("schedule_items")
            ? [row("Synthetic launch")] : [material]));
        const response = await lessons.prepareAndStartLessons({ allRemaining: true });
        assert.equal(response.ok, true);
        assert.deepEqual(h.local.get(runKey).owner, { ...profileContext, tabId: 11, windowId: 7, storeId: "0" });
        await h.send({ ...smartPick, profileContext: {} }, h.tabs[0]);
        for (const data of [h.traffic, h.diagnostics, [...h.local], response]) {
            assert.doesNotMatch(JSON.stringify(data), /synthetic-secret|Authorization|aupd_token|auth-token/);
        }
        // Unrecognized fields from a queue message are never persisted.
        const raw = createHarness();
        assert.equal((await start(raw)).ok, true);
        assert.doesNotMatch(JSON.stringify(raw.local.get(runKey)), /synthetic-secret|Authorization/);
    }]
];

for (const [name, run] of tests) test(name, { timeout: 5000 }, run);
