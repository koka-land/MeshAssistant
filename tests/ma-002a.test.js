/**
 * Синтетические тесты этапа MA-002A (без обращения к боевому API МЭШ).
 * Запуск: node tests/ma-002a.test.js
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");

const BACKGROUND_PATH = path.resolve(__dirname, "..", "app", "background.js");
const BACKGROUND_SOURCE = fs.readFileSync(BACKGROUND_PATH, "utf8");

const testSourceTab = { id: 901, windowId: 7, url: "https://school.mos.ru/journal" };
const testProfile = { profileId: "901", academicYearId: "15" };

function createMockChrome({ storageDelayMs = 0, tabCreateDelayMs = 0, initialStore = null } = {}) {
    const store = new Map();
    if (initialStore && typeof initialStore === "object") {
        for (const [k, v] of Object.entries(initialStore)) {
            store.set(k, structuredClone(v));
        }
    }
    const createdTabs = [];
    const removedTabs = [];
    const sentMessages = [];
    const listeners = {
        onMessage: [],
        onAlarm: [],
        onInstalled: [],
        onActivated: [],
        onUpdated: [],
        onRemoved: []
    };

    const delay = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

    let nextTabId = 100;
    const chrome = {
        runtime: {
            lastError: null,
            onMessage: { addListener: (fn) => listeners.onMessage.push(fn) },
            onInstalled: { addListener: (fn) => listeners.onInstalled.push(fn) },
            sendMessage: async (msg) => {
                sentMessages.push(msg);
                return { ok: true };
            }
        },
        storage: {
            local: {
                get: async (keys) => {
                    await delay(storageDelayMs);
                    if (typeof keys === "string") {
                        return store.has(keys) ? { [keys]: structuredClone(store.get(keys)) } : {};
                    }
                    const out = {};
                    const list = Array.isArray(keys) ? keys : Object.keys(keys || {});
                    for (const k of list) {
                        if (store.has(k)) out[k] = structuredClone(store.get(k));
                    }
                    return out;
                },
                set: async (obj) => {
                    await delay(storageDelayMs);
                    for (const [k, v] of Object.entries(obj)) {
                        store.set(k, structuredClone(v));
                    }
                },
                remove: async (keys) => {
                    await delay(storageDelayMs);
                    const list = Array.isArray(keys) ? keys : [keys];
                    for (const k of list) store.delete(k);
                }
            }
        },
        alarms: {
            create: () => {},
            clear: () => {},
            onAlarm: { addListener: (fn) => listeners.onAlarm.push(fn) }
        },
        tabs: {
            create: (opts, cb) => {
                const finish = () => {
                    const tab = { id: nextTabId++, url: opts.url, active: Boolean(opts.active) };
                    createdTabs.push(tab);
                    cb?.(tab);
                };
                if (tabCreateDelayMs > 0) setTimeout(finish, tabCreateDelayMs);
                else finish();
            },
            remove: (tabId, cb) => {
                removedTabs.push(tabId);
                cb?.();
            },
            query: async () => [],
            get: (id, cb) => cb?.(id === testSourceTab.id ? testSourceTab : null),
            onActivated: { addListener: (fn) => listeners.onActivated.push(fn) },
            onUpdated: { addListener: (fn) => listeners.onUpdated.push(fn) },
            onRemoved: { addListener: (fn) => listeners.onRemoved.push(fn) }
        },
        cookies: {
            getAllCookieStores: async () => [{ id: "0", tabIds: [testSourceTab.id] }],
            get: ({ name }, cb) => {
                const value = { aupd_token: "synthetic", profile_id: "901", aid: "15" }[name];
                cb(value ? { value, storeId: "0" } : null);
            }
        },
        sidePanel: {
            setPanelBehavior: async () => {}
        }
    };

    return { chrome, store, createdTabs, removedTabs, sentMessages, listeners };
}

function loadBackground(mockOpts = {}) {
    const env = createMockChrome(mockOpts);
    const activeIntervals = [];
    const activeTimeouts = [];

    const sandbox = {
        chrome: env.chrome,
        crypto,
        URL,
        console,
        Date,
        Map,
        Set,
        Promise,
        setInterval: (fn, ms) => {
            const id = setInterval(fn, ms);
            activeIntervals.push(id);
            return id;
        },
        clearInterval: (id) => clearInterval(id),
        setTimeout: (fn, ms) => {
            const id = setTimeout(fn, ms);
            activeTimeouts.push(id);
            return id;
        },
        clearTimeout: (id) => clearTimeout(id)
    };
    sandbox.globalThis = sandbox;

    vm.createContext(sandbox);
    sandbox.importScripts = name => {
        assert.ok(["js/subject-context.js", "js/private-storage.js", "js/assistants/cdz-read.js"].includes(name));
        vm.runInContext(fs.readFileSync(path.resolve(__dirname, "..", "app", name), "utf8"), sandbox, { filename: name });
    };
    vm.runInContext(BACKGROUND_SOURCE, sandbox, { filename: "background.js" });

    function dispatchMessage(msg) {
        return new Promise((resolve) => {
            const handler = env.listeners.onMessage[0];
            let settled = false;
            const done = (res) => {
                if (!settled) {
                    settled = true;
                    resolve(res);
                }
            };
            const starting = msg.action === "lessons_run:start";
            const day = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Moscow" }).format(new Date());
            const payload = starting ? { ...msg, profileContext: testProfile, scheduleDate: day } : { windowId: 7, ...msg };
            const sender = starting ? { tab: testSourceTab, frameId: 0 } : {};
            const isAsync = handler(payload, sender, done);
            if (!isAsync) done(undefined);
        });
    }

    function cleanup() {
        for (const id of activeIntervals) clearInterval(id);
        for (const id of activeTimeouts) clearTimeout(id);
    }

    return { sandbox, env, dispatchMessage, cleanup };
}

function sampleQueue(count = 2) {
    const now = Date.now();
    return Array.from({ length: count }, (_, i) => ({
        id: `lesson_${i + 1}`,
        startTime: `${String(9 + i).padStart(2, "0")}:00`,
        endTime: `${String(9 + i).padStart(2, "0")}:45`,
        scheduledStartAt: now + i * 60 * 60 * 1000,
        scheduledEndAt: now + (i + 1) * 60 * 60 * 1000,
        className: `8-${String.fromCharCode(65 + i)}`,
        subjectName: "Информатика",
        displayTitle: `8-${String.fromCharCode(65 + i)} · Информатика`,
        launchUrl: `https://uchebnik.mos.ru/composer3/lesson/${1000 + i}/management`,
        pickedBySmartPick: i % 2 === 1,
        scenarioTitle: i % 2 === 1 ? "Тестовый сценарий" : ""
    }));
}

async function runTest(name, fn) {
    try {
        await fn();
        console.log(`PASS: ${name}`);
    } catch (err) {
        console.error(`FAIL: ${name}`);
        console.error(err);
        process.exitCode = 1;
    }
}

async function main() {
    // Тест 1: runId и монотонный рост revision (start -> pause -> resume -> stop)
    await runTest("1. runId и монотонный рост revision", async () => {
        const ctx = loadBackground();
        try {
            const startRes = await ctx.dispatchMessage({
                action: "lessons_run:start",
                queue: sampleQueue(2),
                allRemaining: true,
                autoAttach: true
            });
            assert.equal(startRes.ok, true);
            assert.equal(typeof startRes.state.runId, "string");
            assert.ok(startRes.state.runId.startsWith("run_"));
            const r0 = startRes.state.revision;
            assert.ok(r0 >= 1);

            const pauseRes = await ctx.dispatchMessage({ action: "lessons_run:pause" });
            assert.equal(pauseRes.ok, true);
            assert.equal(pauseRes.state.runId, startRes.state.runId);
            assert.equal(pauseRes.state.revision, r0 + 1);

            const resumeRes = await ctx.dispatchMessage({ action: "lessons_run:resume" });
            assert.equal(resumeRes.ok, true);
            assert.equal(resumeRes.state.runId, startRes.state.runId);
            assert.equal(resumeRes.state.revision, r0 + 2);

            const stopRes = await ctx.dispatchMessage({ action: "lessons_run:stop" });
            assert.equal(stopRes.ok, true);
            assert.equal(ctx.env.store.has("meshLessonsRunState"), false);

            const history = ctx.env.store.get("reportHistory");
            assert.equal(history.length, 1);
            assert.equal(history[0].runId, startRes.state.runId);
            assert.equal(history[0].revision, r0 + 3);
            assert.equal(history[0].finalized, true);
        } finally {
            ctx.cleanup();
        }
    });

    // Тест 2: Защита от повторного старта (MA-002.5)
    await runTest("2. Повторный lessons_run:start не перезаписывает активную очередь", async () => {
        const ctx = loadBackground();
        try {
            const first = await ctx.dispatchMessage({
                action: "lessons_run:start",
                queue: sampleQueue(2)
            });
            assert.equal(first.ok, true);
            const tabsBefore = ctx.env.createdTabs.length;

            const second = await ctx.dispatchMessage({
                action: "lessons_run:start",
                queue: sampleQueue(1)
            });
            assert.equal(second.ok, false);
            assert.equal(second.code, "RUN_ALREADY_ACTIVE");
            assert.equal(second.activeRunId, first.state.runId);
            assert.equal(ctx.env.createdTabs.length, tabsBefore);

            const stored = ctx.env.store.get("meshLessonsRunState");
            assert.equal(stored.runId, first.state.runId);
            assert.equal(stored.revision, first.state.revision);
            assert.equal(stored.queue.length, 2);
        } finally {
            ctx.cleanup();
        }
    });

    // Тест 3: Параллельный двойной старт сериализуется через withRunStateLock
    await runTest("3. Конкурентный двойной lessons_run:start пропускает ровно один запуск", async () => {
        const ctx = loadBackground({ storageDelayMs: 15, tabCreateDelayMs: 10 });
        try {
            const [r1, r2] = await Promise.all([
                ctx.dispatchMessage({ action: "lessons_run:start", queue: sampleQueue(2) }),
                ctx.dispatchMessage({ action: "lessons_run:start", queue: sampleQueue(1) })
            ]);
            const successes = [r1, r2].filter((r) => r.ok);
            const rejected = [r1, r2].filter((r) => !r.ok);
            assert.equal(successes.length, 1);
            assert.equal(rejected.length, 1);
            assert.equal(rejected[0].code, "RUN_ALREADY_ACTIVE");
            assert.equal(ctx.env.createdTabs.length, 1);
        } finally {
            ctx.cleanup();
        }
    });

    // Тест 4: Гонка tickLessonsRun vs lessons_run:stop (MA-002.3)
    await runTest("4. Гонка tick vs stop: остановленная очередь не воскрешается", async () => {
        const ctx = loadBackground({ storageDelayMs: 20, tabCreateDelayMs: 10 });
        try {
            const started = await ctx.dispatchMessage({
                action: "lessons_run:start",
                queue: sampleQueue(2)
            });
            assert.equal(started.ok, true);

            // Подкручиваем окончание слота в прошлое, чтобы тик пытался переключить урок
            const st = ctx.env.store.get("meshLessonsRunState");
            st.lessonEndsAt = Date.now() - 5000;
            ctx.env.store.set("meshLessonsRunState", st);

            await Promise.all([
                ctx.sandbox.tickLessonsRun({ allowBgTab: true }),
                ctx.dispatchMessage({ action: "lessons_run:stop" })
            ]);

            assert.equal(ctx.env.store.has("meshLessonsRunState"), false);
            const history = ctx.env.store.get("reportHistory");
            assert.equal(history.length, 1);
            assert.equal(history[0].runId, started.state.runId);
        } finally {
            ctx.cleanup();
        }
    });

    // Тест 5: Идемпотентное сохранение отчёта и защита окончательного отчёта от устаревшего состояния
    await runTest("5. Идемпотентность saveLessonsReport и защита finalized от устаревшего revision", async () => {
        const ctx = loadBackground();
        try {
            const baseState = {
                runId: "run_fixed_123",
                revision: 5,
                queue: sampleQueue(2).map((item) => ({
                    ...item,
                    state: "timer_completed",
                    launchOpened: true,
                    timerCompleted: true,
                    openFailed: false
                }))
            };

            const id1 = await ctx.sandbox.saveLessonsReport(baseState, {
                completedCount: 2,
                stopped: false,
                finalized: true
            });
            // Повторный вызов с тем же runId и тем же revision
            const id2 = await ctx.sandbox.saveLessonsReport(baseState, {
                completedCount: 2,
                stopped: false,
                finalized: true
            });
            // Попытка перезаписать окончательный отчёт устаревшим состоянием (revision: 2, completedCount: 0)
            const id3 = await ctx.sandbox.saveLessonsReport(
                { ...baseState, revision: 2 },
                { completedCount: 0, stopped: true, finalized: true }
            );
            // Попытка перезаписать уже финализированный отчёт даже более высоким revision
            const id4 = await ctx.sandbox.saveLessonsReport(
                { ...baseState, revision: 9 },
                { completedCount: 1, stopped: true, finalized: true }
            );

            assert.equal(id2, id1);
            assert.equal(id3, id1);
            assert.equal(id4, id1);

            const history = ctx.env.store.get("reportHistory");
            assert.equal(history.length, 1);
            assert.equal(history[0].id, id1);
            assert.equal(history[0].summaryStats.timerCompleted, 2);
            assert.equal(history[0].stopped, false);
            assert.equal(history[0].finalized, true);
        } finally {
            ctx.cleanup();
        }
    });

    // Тест 6 (R-012): Аварийное завершение SW после сохранения finalized-отчёта, но до удаления meshLessonsRunState
    await runTest("6. R-012: завершённый запуск с finalized-отчётом не восстанавливается после рестарта SW", async () => {
        const crashedRunId = "run_crashed_after_report";
        const now = Date.now();
        const ctx = loadBackground({
            initialStore: {
                meshLessonsRunState: {
                    runId: crashedRunId,
                    revision: 4,
                    createdAt: now - 60000,
                    updatedAt: now - 1000,
                    status: "running",
                    paused: false,
                    completedCount: 0,
                    currentIndex: 0,
                    durationSec: 600,
                    remainingSec: 540,
                    lessonStartedAt: now - 60000,
                    lessonEndsAt: now + 540000,
                    bgTabOpenedForIndex: 0,
                    allRemaining: true,
                    autoAttach: false,
                    queue: sampleQueue(2)
                },
                reportHistory: [
                    {
                        id: "rep_existing_1",
                        runId: crashedRunId,
                        revision: 5,
                        finalized: true,
                        assistantId: "lessons",
                        assistant: "Запуск уроков",
                        createdAt: new Date(now - 500).toISOString(),
                        stopped: false,
                        summaryStats: { total: 2, conducted: 2, added: 1, skipped: 0, stopped: false },
                        lessons: []
                    }
                ]
            }
        });
        try {
            // Запрос состояния сериализуется в withRunStateLock сразу после top-level init
            const stateRes = await ctx.dispatchMessage({ action: "lessons_run:state" });
            assert.equal(stateRes.ok, true);
            assert.equal(stateRes.active, false);
            assert.equal(stateRes.state, null);

            // Устаревшее состояние очищено, вкладки не открывались, дубликат отчёта не создан
            assert.equal(ctx.env.store.has("meshLessonsRunState"), false);
            assert.equal(ctx.env.createdTabs.length, 0);
            const history = ctx.env.store.get("reportHistory");
            assert.equal(history.length, 1);
            assert.equal(history[0].id, "rep_existing_1");

            // После очистки новый запуск стартует штатно (без ложного RUN_ALREADY_ACTIVE)
            const freshStart = await ctx.dispatchMessage({
                action: "lessons_run:start",
                queue: sampleQueue(1)
            });
            assert.equal(freshStart.ok, true);
            assert.notEqual(freshStart.state.runId, crashedRunId);
        } finally {
            ctx.cleanup();
        }
    });

    if (!process.exitCode) {
        console.log("\nALL MA-002A TESTS PASSED");
    }
}

main();