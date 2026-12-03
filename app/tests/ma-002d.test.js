/**
 * Синтетические тесты этапа MA-002D (достоверная отчётность v2, единый владелец истории R-013, R-028 — R-032).
 * Запуск: node app/tests/ma-002d.test.js
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");

const BACKGROUND_PATH = path.resolve(__dirname, "..", "background.js");
const BACKGROUND_SOURCE = fs.readFileSync(BACKGROUND_PATH, "utf8");

function createMockChrome({ initialLocal = null, storageDelayMs = 0 } = {}) {
    const delay = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());
    const localStore = new Map();
    if (initialLocal && typeof initialLocal === "object") {
        for (const [k, v] of Object.entries(initialLocal)) {
            localStore.set(k, structuredClone(v));
        }
    }

    const sessionStore = new Map();
    const createdTabs = [];
    const sentMessages = [];
    const listeners = {
        onMessage: [],
        onAlarm: [],
        onInstalled: [],
        onActivated: [],
        onUpdated: [],
        onRemoved: []
    };

    let nextTabId = 700;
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
                        return localStore.has(keys) ? { [keys]: structuredClone(localStore.get(keys)) } : {};
                    }
                    const out = {};
                    const list = Array.isArray(keys) ? keys : Object.keys(keys || {});
                    for (const k of list) {
                        if (localStore.has(k)) out[k] = structuredClone(localStore.get(k));
                    }
                    return out;
                },
                set: async (obj) => {
                    await delay(storageDelayMs);
                    for (const [k, v] of Object.entries(obj)) {
                        localStore.set(k, structuredClone(v));
                    }
                },
                remove: async (keys) => {
                    await delay(storageDelayMs);
                    const list = Array.isArray(keys) ? keys : [keys];
                    for (const k of list) localStore.delete(k);
                }
            },
            session: {
                get: async (keys) => {
                    if (typeof keys === "string") {
                        return sessionStore.has(keys) ? { [keys]: structuredClone(sessionStore.get(keys)) } : {};
                    }
                    return {};
                },
                set: async (obj) => {
                    for (const [k, v] of Object.entries(obj)) {
                        sessionStore.set(k, structuredClone(v));
                    }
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
                const tab = { id: nextTabId++, url: opts.url, active: Boolean(opts.active) };
                createdTabs.push(tab);
                cb?.(tab);
            },
            get: (_id, cb) => cb?.(null),
            remove: (_id, cb) => cb?.(),
            query: async () => [],
            onActivated: { addListener: (fn) => listeners.onActivated.push(fn) },
            onUpdated: { addListener: (fn) => listeners.onUpdated.push(fn) },
            onRemoved: { addListener: (fn) => listeners.onRemoved.push(fn) }
        },
        cookies: { get: (_details, cb) => cb?.(null) },
        sidePanel: { setPanelBehavior: async () => {} }
    };

    return { chrome, localStore, createdTabs, sentMessages, listeners };
}

function loadBackground(mockOpts = {}) {
    const env = createMockChrome(mockOpts);
    const activeIntervals = [];
    const activeTimeouts = [];

    const sandbox = {
        chrome: env.chrome,
        crypto,
        URL,
        console: { log: () => {}, warn: () => {}, error: (...args) => console.error(...args) },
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
    vm.runInContext(BACKGROUND_SOURCE, sandbox, { filename: "background.js" });

    function dispatchMessage(msg, sender = {}) {
        return new Promise((resolve) => {
            const handler = env.listeners.onMessage[0];
            let settled = false;
            const done = (res) => {
                if (!settled) {
                    settled = true;
                    resolve(res);
                }
            };
            const isAsync = handler(msg, sender, done);
            if (!isAsync) done(undefined);
        });
    }

    function cleanup() {
        for (const id of activeIntervals) clearInterval(id);
        for (const id of activeTimeouts) clearTimeout(id);
    }

    return { sandbox, env, dispatchMessage, cleanup };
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
    // 1. R-028, R-029, R-030: 5 взаимоисключающих исходов, boolean | null, scenarioPicked, остановка пользователем
    await runTest("1. R-028/R-029/R-030: отчёт v2 формирует 5 взаимоисключающих исходов, boolean|null и scenarioPicked", async () => {
        const ctx = loadBackground();
        try {
            const state = {
                runId: "run_v2_all_outcomes",
                revision: 4,
                status: "stopped",
                queue: [
                    {
                        id: "u1",
                        className: "8-А",
                        state: "timer_completed",
                        launchOpened: true,
                        timerCompleted: true,
                        openFailed: false,
                        pickedBySmartPick: true,
                        scenarioTitle: "Сценарий А"
                    },
                    {
                        id: "u2",
                        className: "8-Б",
                        state: "open_failed",
                        launchOpened: false,
                        timerCompleted: false,
                        openFailed: true,
                        errorReason: "TAB_CREATE_FAILED",
                        pickedBySmartPick: true
                    },
                    {
                        id: "u3",
                        className: "8-В",
                        state: "stopped",
                        launchOpened: true,
                        timerCompleted: false,
                        openFailed: false,
                        pickedBySmartPick: false
                    },
                    {
                        id: "u4",
                        className: "8-Г",
                        state: "opening",
                        launchOpened: false,
                        timerCompleted: false,
                        openFailed: false
                    },
                    {
                        id: "u5",
                        className: "8-Д",
                        state: "skipped",
                        launchOpened: false,
                        timerCompleted: false,
                        openFailed: false,
                        skippedReason: "SCHEDULE_EXPIRED"
                    },
                    {
                        id: "u6",
                        className: "8-Е",
                        state: "interrupted_unknown",
                        launchOpened: false,
                        timerCompleted: false,
                        legacyUnknown: true
                    }
                ]
            };

            const reportId = await ctx.sandbox.saveLessonsReport(state, { stopped: true, finalized: true });
            const getRes = await ctx.dispatchMessage({ action: "reports:get", id: reportId });
            assert.equal(getRes.ok, true);

            const rep = getRes.report;
            assert.equal(rep.schemaVersion, 2);
            const s = rep.summaryStats;
            assert.equal(s.total, 6);
            assert.equal(s.timerCompleted, 1);
            assert.equal(s.openFailed, 1);
            assert.equal(s.interruptedUnknown, 2); // u3 (USER_STOPPED) + u4 (opening)
            assert.equal(s.skipped, 1);
            assert.equal(s.legacyUnknown, 1);
            assert.equal(s.timerCompleted + s.openFailed + s.interruptedUnknown + s.skipped + s.legacyUnknown, s.total);
            assert.equal(s.scenarioPicked, 1); // только u1, у u2 launchOpened === false
            assert.equal(s.stopped, true);

            // R-028: неизвестные факты хранятся как null
            assert.equal(rep.lessons[3].launchOpened, null);
            assert.equal(rep.lessons[3].timerCompleted, null);
            assert.equal(rep.lessons[5].launchOpened, null);
            assert.equal(rep.lessons[5].timerCompleted, null);

            // R-030: прерванный пользователем активный элемент
            assert.equal(rep.lessons[2].technicalResult, "interrupted_unknown");
            assert.equal(rep.lessons[2].reasonCode, "USER_STOPPED");
            assert.equal(rep.lessons[2].launchOpened, true);
            assert.equal(rep.lessons[2].timerCompleted, false);
        } finally {
            ctx.cleanup();
        }
    });

    // 2. R-031: reports:save для отчётов «Учебных умений» с проверкой отправителя и данных
    await runTest("2. R-031: reports:save валидирует отправителя/данные и сохраняет структуру отчёта учебных умений", async () => {
        const ctx = loadBackground();
        try {
            // Чужой сайт -> отказ
            const badSender = await ctx.dispatchMessage(
                { action: "reports:save", report: { assistantId: "skills", items: [] } },
                { tab: { url: "https://evil.example/page" } }
            );
            assert.equal(badSender.ok, false);
            assert.equal(badSender.code, "UNAUTHORIZED_SENDER");

            // Попытка сохранить lessons через reports:save -> отказ
            const badType = await ctx.dispatchMessage(
                { action: "reports:save", report: { assistantId: "lessons", lessons: [] } },
                { tab: { url: "https://school.mos.ru/journal" } }
            );
            assert.equal(badType.ok, false);
            assert.equal(badType.code, "INVALID_ASSISTANT");

            // Корректный отчёт skills со страницы МЭШ
            const okRes = await ctx.dispatchMessage(
                {
                    action: "reports:save",
                    report: {
                        assistantId: "skills",
                        assistant: "Учебные умения",
                        mode: "background",
                        summary: { classes: 2, success: 15, skipped: 3, noData: 1, errors: 0, disputed: 2 },
                        items: [{ student: "Иванов И.", status: "success", avg: 4.7, disputed: false }]
                    }
                },
                { tab: { url: "https://school.mos.ru/journal/my/123" } }
            );
            assert.equal(okRes.ok, true);
            assert.ok(okRes.id && okRes.id.startsWith("rep_"));

            const listRes = await ctx.dispatchMessage({ action: "reports:list" });
            assert.equal(listRes.ok, true);
            assert.equal(listRes.reports.length, 1);
            assert.equal(listRes.reports[0].assistantId, "skills");
            assert.equal(listRes.reports[0].summary.classes, 2);
            assert.equal(listRes.reports[0].items.length, 1);
        } finally {
            ctx.cleanup();
        }
    });

    // 3. R-031: Лимит истории — 50 записей, уникальные стабильные ID
    await runTest("3. R-031: лимит истории reportHistory ограничен 50 записями с уникальными ID", async () => {
        const ctx = loadBackground();
        try {
            const ids = new Set();
            for (let i = 0; i < 55; i++) {
                const res = await ctx.dispatchMessage(
                    {
                        action: "reports:save",
                        report: { assistantId: "skills", summary: { classes: i + 1 }, items: [] }
                    },
                    { tab: { url: "https://school.mos.ru/journal" } }
                );
                assert.equal(res.ok, true);
                ids.add(res.id);
            }
            assert.equal(ids.size, 55);

            const listRes = await ctx.dispatchMessage({ action: "reports:list" });
            assert.equal(listRes.reports.length, 50);
            assert.equal(listRes.reports[0].summary.classes, 55);
            assert.equal(listRes.reports[49].summary.classes, 6);
        } finally {
            ctx.cleanup();
        }
    });

    // 4. R-031/R-032: Конкурентные операции сохранения и удаления сериализуются
    await runTest("4. R-031/R-032: конкурентные reports:save и reports:delete не теряют записи", async () => {
        const ctx = loadBackground({ storageDelayMs: 10 });
        try {
            const first = await ctx.dispatchMessage(
                { action: "reports:save", report: { assistantId: "skills", summary: { classes: 1 }, items: [] } },
                { tab: { url: "https://school.mos.ru/journal" } }
            );
            assert.equal(first.ok, true);

            const [delRes, save2, save3] = await Promise.all([
                ctx.dispatchMessage({ action: "reports:delete", id: first.id }),
                ctx.dispatchMessage(
                    { action: "reports:save", report: { assistantId: "skills", summary: { classes: 2 }, items: [] } },
                    { tab: { url: "https://school.mos.ru/journal" } }
                ),
                ctx.dispatchMessage(
                    { action: "reports:save", report: { assistantId: "skills", summary: { classes: 3 }, items: [] } },
                    { tab: { url: "https://school.mos.ru/journal" } }
                )
            ]);

            assert.equal(delRes.ok, true);
            assert.equal(save2.ok, true);
            assert.equal(save3.ok, true);

            const listRes = await ctx.dispatchMessage({ action: "reports:list" });
            assert.equal(listRes.reports.length, 2);
            assert.equal(listRes.reports.some((r) => r.id === first.id), false);

            // Запрос удалённого отчёта возвращает явный REPORT_NOT_FOUND
            const missingRes = await ctx.dispatchMessage({ action: "reports:get", id: first.id });
            assert.equal(missingRes.ok, false);
            assert.equal(missingRes.code, "REPORT_NOT_FOUND");
        } finally {
            ctx.cleanup();
        }
    });

    // 5. R-032: Удаление/очистка финального отчёта при остаточном meshLessonsRunState не нарушает R-012
    await runTest("5. R-032: удаление и очистка истории не нарушают R-012 и не воскрешают финализированный запуск", async () => {
        const now = Date.now();
        const runId = "run_finalized_then_deleted";
        const ctx = loadBackground({
            initialLocal: {
                reportHistory: [
                    {
                        schemaVersion: 2,
                        id: "rep_fin_1",
                        runId,
                        revision: 5,
                        finalized: true,
                        assistantId: "lessons",
                        assistant: "Запуск уроков",
                        createdAt: new Date(now - 1000).toISOString(),
                        stopped: false,
                        lessons: []
                    }
                ]
            }
        });
        try {
            // Удаляем финальный отчёт через reports:delete
            const delRes = await ctx.dispatchMessage({ action: "reports:delete", id: "rep_fin_1" });
            assert.equal(delRes.ok, true);

            // Имитируем остаточный meshLessonsRunState от того же runId (например, после сбоя SW)
            ctx.env.localStore.set("meshLessonsRunState", {
                runId,
                revision: 4,
                status: "running",
                paused: false,
                currentIndex: 0,
                durationSec: 600,
                remainingSec: 500,
                queue: [
                    {
                        id: "l1",
                        launchUrl: "https://uchebnik.mos.ru/composer3/lesson/901/management",
                        state: "running",
                        launchOpened: true,
                        timerCompleted: false
                    }
                ]
            });

            // Запрос состояния должен очистить устаревший запуск, не восстанавливая его
            const stateRes = await ctx.dispatchMessage({ action: "lessons_run:state" });
            assert.equal(stateRes.ok, true);
            assert.equal(stateRes.active, false);
            assert.equal(stateRes.state, null);
            assert.equal(ctx.env.localStore.has("meshLessonsRunState"), false);
            assert.equal(ctx.env.createdTabs.length, 0);
        } finally {
            ctx.cleanup();
        }
    });

    // 6. Совместимость со старыми отчётами v1 (консервативная нормализация без ложного повышения статуса)
    await runTest("6. Совместимость со старыми отчётами v1: консервативная нормализация без перезаписи хранилища", async () => {
        const rawV1 = {
            id: "1700000000000",
            assistantId: "lessons",
            assistant: "Запуск уроков",
            createdAt: "2026-10-01T08:00:00.000Z",
            summaryStats: { total: 3, conducted: 1, added: 1, skipped: 1, stopped: false },
            lessons: [
                { className: "7-А", status: "Проведён и добавлен сценарий", scenarioAdded: true },
                { className: "7-Б", status: "Ошибка открытия (DISALLOWED_ORIGIN)", openFailed: true, errorReason: "DISALLOWED_ORIGIN" },
                { className: "7-В", status: "Пропущен" }
            ]
        };

        const ctx = loadBackground({ initialLocal: { reportHistory: [rawV1] } });
        try {
            const listRes = await ctx.dispatchMessage({ action: "reports:list" });
            assert.equal(listRes.ok, true);
            assert.equal(listRes.reports.length, 1);

            const rep = listRes.reports[0];
            assert.equal(rep.legacyMigrated, true);
            assert.equal(rep.summaryStats.total, 3);
            assert.equal(rep.summaryStats.timerCompleted, 0);
            assert.equal(rep.summaryStats.legacyUnknown, 1);
            assert.equal(rep.summaryStats.openFailed, 1);
            assert.equal(rep.summaryStats.skipped, 1);

            // Неподтверждённая запись v1 не повышается до timer_completed
            assert.equal(rep.lessons[0].technicalResult, "legacy_unknown");
            assert.equal(rep.lessons[0].launchOpened, null);
            assert.equal(rep.lessons[0].timerCompleted, null);
            assert.equal(rep.lessons[0].legacyStatus, "Проведён и добавлен сценарий");

            // openFailed и skipped маппятся точно
            assert.equal(rep.lessons[1].technicalResult, "open_failed");
            assert.equal(rep.lessons[2].technicalResult, "skipped");

            // Исходная запись в storage не перезаписана принудительно
            const stored = ctx.env.localStore.get("reportHistory");
            assert.equal(stored[0].schemaVersion, undefined);
        } finally {
            ctx.cleanup();
        }
    });

    if (!process.exitCode) {
        console.log("\nALL MA-002D TESTS PASSED");
    }
}

main();