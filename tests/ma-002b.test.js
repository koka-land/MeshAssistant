/**
 * Синтетические тесты этапа MA-002B (без обращения к боевому API МЭШ).
 * Запуск: node tests/ma-002b.test.js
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

function createMockChrome({
    initialLocal = null,
    initialSession = null,
    initialTabs = null,
    createTabError = null,
    removeTabError = null,
    sessionDelayMs = 0
} = {}) {
    const delay = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());
    let sessionSetCalls = 0;
    const localStore = new Map();
    if (initialLocal && typeof initialLocal === "object") {
        for (const [k, v] of Object.entries(initialLocal)) {
            localStore.set(k, structuredClone(v));
        }
    }

    const sessionStore = new Map();
    if (initialSession && typeof initialSession === "object") {
        for (const [k, v] of Object.entries(initialSession)) {
            sessionStore.set(k, structuredClone(v));
        }
    }

    const tabsMap = new Map();
    if (Array.isArray(initialTabs)) {
        for (const t of initialTabs) {
            tabsMap.set(t.id, structuredClone(t));
        }
    }

    const createdTabs = [];
    const removedTabs = [];
    const createdAlarms = [];
    const clearedAlarms = [];
    const sentMessages = [];
    const listeners = {
        onMessage: [],
        onAlarm: [],
        onInstalled: [],
        onActivated: [],
        onUpdated: [],
        onRemoved: []
    };

    let nextTabId = 200;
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
                    for (const [k, v] of Object.entries(obj)) {
                        localStore.set(k, structuredClone(v));
                    }
                },
                remove: async (keys) => {
                    const list = Array.isArray(keys) ? keys : [keys];
                    for (const k of list) localStore.delete(k);
                }
            },
            session: {
                get: async (keys) => {
                    await delay(sessionDelayMs);
                    if (typeof keys === "string") {
                        return sessionStore.has(keys) ? { [keys]: structuredClone(sessionStore.get(keys)) } : {};
                    }
                    const out = {};
                    const list = Array.isArray(keys) ? keys : Object.keys(keys || {});
                    for (const k of list) {
                        if (sessionStore.has(k)) out[k] = structuredClone(sessionStore.get(k));
                    }
                    return out;
                },
                set: async (obj) => {
                    await delay(sessionDelayMs);
                    sessionSetCalls += 1;
                    for (const [k, v] of Object.entries(obj)) {
                        sessionStore.set(k, structuredClone(v));
                    }
                }
            }
        },
        alarms: {
            create: (name, info) => createdAlarms.push({ name, info }),
            clear: (name) => clearedAlarms.push(name),
            onAlarm: { addListener: (fn) => listeners.onAlarm.push(fn) }
        },
        tabs: {
            create: (opts, cb) => {
                const err = typeof createTabError === "function" ? createTabError(opts) : createTabError;
                if (err) {
                    chrome.runtime.lastError = { message: String(err) };
                    cb?.(undefined);
                    chrome.runtime.lastError = null;
                    return;
                }
                const tab = { id: nextTabId++, url: opts.url, active: Boolean(opts.active) };
                tabsMap.set(tab.id, tab);
                createdTabs.push(tab);
                cb?.(tab);
            },
            get: (tabId, cb) => {
                const tab = tabId === testSourceTab.id ? testSourceTab : tabsMap.get(tabId);
                if (!tab) {
                    chrome.runtime.lastError = { message: `No tab with id: ${tabId}` };
                    cb?.(undefined);
                    chrome.runtime.lastError = null;
                    return;
                }
                cb?.(structuredClone(tab));
            },
            remove: (tabId, cb) => {
                const err = typeof removeTabError === "function" ? removeTabError(tabId) : removeTabError;
                if (err) {
                    chrome.runtime.lastError = { message: String(err) };
                    cb?.();
                    chrome.runtime.lastError = null;
                    return;
                }
                removedTabs.push(tabId);
                tabsMap.delete(tabId);
                cb?.();
            },
            query: async () => [...tabsMap.values()],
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

    return {
        chrome,
        localStore,
        sessionStore,
        tabsMap,
        createdTabs,
        removedTabs,
        createdAlarms,
        clearedAlarms,
        sentMessages,
        listeners,
        getSessionSetCalls: () => sessionSetCalls
    };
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
            const now = sandbox.Date.now();
            const payload = starting ? {
                ...msg,
                queue: msg.queue?.map(lesson => ({
                    scheduledStartAt: now - 60_000, scheduledEndAt: now + 3_600_000, ...lesson
                })),
                profileContext: testProfile,
                scheduleDate: day
            } : { windowId: 7, ...msg };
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
    // Тест 1 (R-011): Строгая валидация URL через URL API
    await runTest("1. R-011: validateScenarioLaunchUrl отклоняет небезопасные и принимает валидные URL", async () => {
        const ctx = loadBackground();
        try {
            assert.equal(ctx.sandbox.validateScenarioLaunchUrl("").error, "EMPTY_URL");
            assert.equal(ctx.sandbox.validateScenarioLaunchUrl("not a url").error, "INVALID_URL_FORMAT");
            assert.equal(ctx.sandbox.validateScenarioLaunchUrl("javascript:alert(1)").error, "DISALLOWED_PROTOCOL");
            assert.equal(ctx.sandbox.validateScenarioLaunchUrl("http://uchebnik.mos.ru/composer3/lesson/123/management").error, "DISALLOWED_PROTOCOL");
            assert.equal(ctx.sandbox.validateScenarioLaunchUrl("https://uchebnik.mos.ru.evil.com/composer3/lesson/123/management").error, "DISALLOWED_ORIGIN");
            assert.equal(ctx.sandbox.validateScenarioLaunchUrl("https://uchebnik.mos.ru/other/123").error, "DISALLOWED_PATH");
            assert.equal(ctx.sandbox.validateScenarioLaunchUrl("https://uchebnik.mos.ru/composer3/lesson/").error, "DISALLOWED_PATH");

            const valid = ctx.sandbox.validateScenarioLaunchUrl("https://uchebnik.mos.ru/composer3/lesson/987654/management?group_id=1");
            assert.equal(valid.ok, true);
            assert.equal(valid.origin, "https://uchebnik.mos.ru");
            assert.equal(valid.materialSegment, "987654");
        } finally {
            ctx.cleanup();
        }
    });

    // Тест 2 (MA-002.4): Ошибка валидации и tabs.create переводит элемент в openFailed и переходит к следующему
    await runTest("2. MA-002.4: невалидный URL и ошибка tabs.create пропускаются без 10-минутного таймера", async () => {
        const ctx = loadBackground({
            createTabError: (opts) => (opts.url.includes("/2222/") ? "TAB_CREATE_FAILED" : null)
        });
        try {
            const res = await ctx.dispatchMessage({
                action: "lessons_run:start",
                queue: [
                    {
                        id: "l1",
                        displayTitle: "8-А · Информатика",
                        launchUrl: "https://uchebnik.mos.ru.evil.com/composer3/lesson/1111/management"
                    },
                    {
                        id: "l2",
                        displayTitle: "8-Б · Информатика",
                        launchUrl: "https://uchebnik.mos.ru/composer3/lesson/2222/management"
                    },
                    {
                        id: "l3",
                        displayTitle: "8-В · Информатика",
                        launchUrl: "https://uchebnik.mos.ru/composer3/lesson/3333/management"
                    }
                ]
            });

            assert.equal(res.ok, true);
            assert.equal(res.state.currentIndex, 2);
            assert.equal(res.state.queue[0].openFailed, true);
            assert.equal(res.state.queue[0].errorReason, "DISALLOWED_ORIGIN");
            assert.equal(res.state.queue[1].openFailed, true);
            assert.equal(res.state.queue[1].errorReason, "TAB_CREATE_FAILED");
            // Вкладка создана только для 3-го валидного урока
            assert.equal(ctx.env.createdTabs.length, 1);
            assert.ok(ctx.env.createdTabs[0].url.includes("/3333/"));
        } finally {
            ctx.cleanup();
        }
    });

    // Тест 3 (MA-002.4): Если все элементы очереди не открылись — запуск завершается ошибкой с отчётом
    await runTest("3. MA-002.4: при отказе всех уроков запуск завершается с OPEN_TAB_FAILED и сохраняет отчёт", async () => {
        const ctx = loadBackground();
        try {
            const res = await ctx.dispatchMessage({
                action: "lessons_run:start",
                queue: [
                    { id: "l1", displayTitle: "8-А", launchUrl: "javascript:alert(1)" },
                    { id: "l2", displayTitle: "8-Б", launchUrl: "" }
                ]
            });
            assert.equal(res.ok, false);
            assert.equal(res.code, "OPEN_TAB_FAILED");
            assert.ok(res.reportId);
            assert.equal(ctx.env.createdTabs.length, 0);
            assert.equal(ctx.env.localStore.has("meshLessonsRunState"), false);
            const history = ctx.env.localStore.get("reportHistory");
            assert.equal(history.length, 1);
            assert.equal(history[0].id, res.reportId);
        } finally {
            ctx.cleanup();
        }
    });

    // Тест 4a (MA-002.2, R-007): Смена browserSessionId -> вкладка НЕ закрывается, запись удаляется
    await runTest("4. R-007 (4a): при смене browserSessionId чужой tabId не закрывается", async () => {
        const now = Date.now();
        const ctx = loadBackground({
            initialSession: { meshBrowserSessionId: "sess_current_new" },
            initialTabs: [
                { id: 42, active: false, url: "https://uchebnik.mos.ru/composer3/lesson/1234/management" }
            ],
            initialLocal: {
                meshLessonsPendingCloseTabs: [
                    {
                        tabId: 42,
                        browserSessionId: "sess_old_before_restart",
                        runId: "run_1",
                        lessonId: "l1",
                        expectedOrigin: "https://uchebnik.mos.ru",
                        expectedPathPrefix: "/composer3/lesson/",
                        expectedMaterialSegment: "1234",
                        openedAt: now - 20000,
                        closeAt: now - 5000
                    }
                ]
            }
        });
        try {
            await ctx.sandbox.cleanupDueBackgroundTabs({ now });
            assert.equal(ctx.env.removedTabs.length, 0);
            assert.equal(ctx.env.localStore.has("meshLessonsPendingCloseTabs"), false);
        } finally {
            ctx.cleanup();
        }
    });

    // Тест 4b (MA-002.2, R-007): Вмешательство пользователя, навигация и коллизия префикса ID (123 vs 1234)
    await runTest("5. R-007 (4b): активная вкладка, навигация и коллизия ID материала (123 vs 1234) не закрываются", async () => {
        const now = Date.now();
        const sessionId = "sess_same";
        const ctx = loadBackground({
            initialSession: { meshBrowserSessionId: sessionId },
            initialTabs: [
                { id: 51, active: true, url: "https://uchebnik.mos.ru/composer3/lesson/123/management" },
                { id: 52, active: false, url: "https://school.mos.ru/" },
                { id: 53, active: false, url: "https://uchebnik.mos.ru/composer3/lesson/1234/management" }
            ],
            initialLocal: {
                meshLessonsPendingCloseTabs: [
                    {
                        tabId: 51,
                        browserSessionId: sessionId,
                        expectedOrigin: "https://uchebnik.mos.ru",
                        expectedPathPrefix: "/composer3/lesson/",
                        expectedMaterialSegment: "123",
                        closeAt: now - 1000
                    },
                    {
                        tabId: 52,
                        browserSessionId: sessionId,
                        expectedOrigin: "https://uchebnik.mos.ru",
                        expectedPathPrefix: "/composer3/lesson/",
                        expectedMaterialSegment: "123",
                        closeAt: now - 1000
                    },
                    {
                        tabId: 53,
                        browserSessionId: sessionId,
                        expectedOrigin: "https://uchebnik.mos.ru",
                        expectedPathPrefix: "/composer3/lesson/",
                        expectedMaterialSegment: "123",
                        closeAt: now - 1000
                    }
                ]
            }
        });
        try {
            await ctx.sandbox.cleanupDueBackgroundTabs({ now });
            assert.equal(ctx.env.removedTabs.length, 0);
            assert.equal(ctx.env.localStore.has("meshLessonsPendingCloseTabs"), false);
        } finally {
            ctx.cleanup();
        }
    });

    // Тест 4c (MA-002.2, R-007): Штатное закрытие фоновой вкладки после сна SW по аларму
    await runTest("6. R-007 (4c): штатное закрытие подтверждённой фоновой вкладки по chrome.alarms", async () => {
        const now = Date.now();
        const sessionId = "sess_same_ok";
        const ctx = loadBackground({
            initialSession: { meshBrowserSessionId: sessionId },
            initialTabs: [
                { id: 77, active: false, url: "https://uchebnik.mos.ru/composer3/lesson/5555/management?group_id=10" }
            ],
            initialLocal: {
                meshLessonsPendingCloseTabs: [
                    {
                        tabId: 77,
                        browserSessionId: sessionId,
                        expectedOrigin: "https://uchebnik.mos.ru",
                        expectedPathPrefix: "/composer3/lesson/",
                        expectedMaterialSegment: "5555",
                        closeAt: now - 1000
                    }
                ]
            }
        });
        try {
            await ctx.sandbox.cleanupDueBackgroundTabs({ now });
            assert.deepEqual(ctx.env.removedTabs, [77]);
            assert.equal(ctx.env.localStore.has("meshLessonsPendingCloseTabs"), false);
        } finally {
            ctx.cleanup();
        }
    });

    // Тест 7: Кнопка «Открыть на экране» не добавляет вкладку в meshLessonsPendingCloseTabs
    await runTest("7. lessons_run:open_screen открывает активную вкладку без добавления в реестр закрытия", async () => {
        const ctx = loadBackground({ initialLocal: {
            meshLessonsRunState: {
                runId: "screen-test", status: "paused",
                owner: { ...testProfile, tabId: testSourceTab.id, windowId: testSourceTab.windowId, storeId: "0" },
                queue: [{ state: "paused", launchOpened: true, launchUrl: "https://uchebnik.mos.ru/composer3/lesson/8888/management" }]
            }
        } });
        try {
            const res = await ctx.dispatchMessage({ action: "lessons_run:open_screen" });
            assert.equal(res.ok, true);
            assert.equal(ctx.env.createdTabs.length, 1);
            assert.equal(ctx.env.createdTabs[0].active, true);
            assert.equal(ctx.env.localStore.has("meshLessonsPendingCloseTabs"), false);
        } finally {
            ctx.cleanup();
        }
    });

    // Тест 8 (R-014): Смешанные результаты в итоговом отчёте (openFailed не получает статус «Проведён»)
    await runTest("8. R-014: итоговый отчёт при смешанных результатах не присваивает openFailed успешный статус", async () => {
        const ctx = loadBackground({
            createTabError: (opts) => (opts.url.includes("/3333/") ? "TAB_CREATE_FAILED" : null)
        });
        try {
            const startRes = await ctx.dispatchMessage({
                action: "lessons_run:start",
                queue: [
                    {
                        id: "l1",
                        className: "8-А",
                        displayTitle: "8-А · Информатика",
                        launchUrl: "https://evil.example/composer3/lesson/1111/management"
                    },
                    {
                        id: "l2",
                        className: "8-Б",
                        displayTitle: "8-Б · Информатика",
                        launchUrl: "https://uchebnik.mos.ru/composer3/lesson/2222/management",
                        pickedBySmartPick: true,
                        scenarioTitle: "Сценарий 2"
                    },
                    {
                        id: "l3",
                        className: "8-В",
                        displayTitle: "8-В · Информатика",
                        launchUrl: "https://uchebnik.mos.ru/composer3/lesson/3333/management"
                    },
                    {
                        id: "l4",
                        className: "8-Г",
                        displayTitle: "8-Г · Информатика",
                        launchUrl: "https://uchebnik.mos.ru/composer3/lesson/4444/management"
                    }
                ]
            });
            assert.equal(startRes.ok, true);
            assert.equal(startRes.state.currentIndex, 1);

            // Имитируем завершение 10-минутного таймера урока l2 -> переход пропускает l3 (TAB_CREATE_FAILED) и стартует l4
            const st = ctx.env.localStore.get("meshLessonsRunState");
            st.lessonEndsAt = Date.now() - 1000;
            ctx.env.localStore.set("meshLessonsRunState", st);
            await ctx.sandbox.tickLessonsRun({ allowBgTab: true });

            const midState = ctx.env.localStore.get("meshLessonsRunState");
            assert.equal(midState.currentIndex, 3);
            assert.equal(midState.completedCount, 1);

            // Останавливаем очередь до завершения l4
            const stopRes = await ctx.dispatchMessage({ action: "lessons_run:stop" });
            assert.equal(stopRes.ok, true);

            const history = ctx.env.localStore.get("reportHistory");
            assert.equal(history.length, 1);
            const rep = history[0];
            assert.equal(rep.summaryStats.total, 4);
            assert.equal(rep.summaryStats.timerCompleted, 1);
            assert.equal(rep.summaryStats.openFailed, 2);
            assert.equal(rep.summaryStats.interruptedUnknown, 1);
            assert.equal(rep.summaryStats.skipped, 0);
            assert.equal(rep.summaryStats.legacyUnknown, 0);
            assert.equal(rep.summaryStats.scenarioPicked, 1);

            assert.equal(rep.lessons[0].openFailed, true);
            assert.equal(rep.lessons[0].errorReason, "DISALLOWED_ORIGIN");
            assert.equal(rep.lessons[0].technicalResult, "open_failed");
            assert.ok(rep.lessons[0].status.startsWith("Ошибка открытия"));
            assert.equal(rep.lessons[0].scenarioPicked, false);

            assert.equal(rep.lessons[1].technicalResult, "timer_completed");
            assert.equal(rep.lessons[1].scenarioPicked, true);

            assert.equal(rep.lessons[2].openFailed, true);
            assert.equal(rep.lessons[2].errorReason, "TAB_CREATE_FAILED");
            assert.equal(rep.lessons[2].technicalResult, "open_failed");
            assert.ok(rep.lessons[2].status.startsWith("Ошибка открытия"));

            assert.equal(rep.lessons[3].technicalResult, "interrupted_unknown");
            assert.equal(rep.lessons[3].reasonCode, "USER_STOPPED");

            assert.equal(rep.lessons[1].technicalResult, "timer_completed");
assert.equal(rep.lessons[1].scenarioPicked, true);

            assert.equal(rep.lessons[2].openFailed, true);
            assert.equal(rep.lessons[2].errorReason, "TAB_CREATE_FAILED");
            assert.ok(rep.lessons[2].status.startsWith("Ошибка открытия"));

            assert.equal(rep.lessons[3].technicalResult, "interrupted_unknown");
            assert.equal(rep.lessons[3].reasonCode, "USER_STOPPED");
        } finally {
            ctx.cleanup();
        }
    });

    // Тест 9 (R-015): Ошибка chrome.tabs.remove не удаляет запись из реестра, а планирует повтор
    await runTest("9. R-015: при ошибке removeTabSafe запись остаётся в реестре на ретрай, при успехе удаляется", async () => {
        const now = Date.now();
        const sessionId = "sess_retry_test";
        let failRemove = true;
        const ctx = loadBackground({
            initialSession: { meshBrowserSessionId: sessionId },
            initialTabs: [
                { id: 91, active: false, url: "https://uchebnik.mos.ru/composer3/lesson/7777/management" }
            ],
            initialLocal: {
                meshLessonsPendingCloseTabs: [
                    {
                        tabId: 91,
                        browserSessionId: sessionId,
                        expectedOrigin: "https://uchebnik.mos.ru",
                        expectedPathPrefix: "/composer3/lesson/",
                        expectedMaterialSegment: "7777",
                        closeAt: now - 1000,
                        retryCount: 0
                    }
                ]
            },
            removeTabError: () => (failRemove ? "Tabs cannot be edited right now" : null)
        });
        try {
            await ctx.sandbox.cleanupDueBackgroundTabs({ now });
            assert.equal(ctx.env.removedTabs.length, 0);
            const afterFail = ctx.env.localStore.get("meshLessonsPendingCloseTabs");
            assert.equal(afterFail.length, 1);
            assert.equal(afterFail[0].retryCount, 1);
            assert.ok(afterFail[0].closeAt > now);
            assert.equal(afterFail[0].lastRemoveError, "TABS_REMOVE_ERROR");

            // Повторная попытка после снятия ошибки -> вкладка успешно закрывается и удаляется из реестра
            failRemove = false;
            await ctx.sandbox.cleanupDueBackgroundTabs({ now: afterFail[0].closeAt + 100 });
            assert.deepEqual(ctx.env.removedTabs, [91]);
            assert.equal(ctx.env.localStore.has("meshLessonsPendingCloseTabs"), false);
        } finally {
            ctx.cleanup();
        }
    });

    // Тест 10 (R-016): Конкурентная инициализация browserSessionId сериализуется
    await runTest("10. R-016: конкурентные вызовы getOrCreateBrowserSessionId возвращают один ID и пишут в session один раз", async () => {
        const ctx = loadBackground({ sessionDelayMs: 15 });
        try {
            const [s1, s2, s3] = await Promise.all([
                ctx.sandbox.getOrCreateBrowserSessionId(),
                ctx.sandbox.getOrCreateBrowserSessionId(),
                ctx.sandbox.getOrCreateBrowserSessionId()
            ]);
            assert.ok(s1 && s1.startsWith("sess_"));
            assert.equal(s2, s1);
            assert.equal(s3, s1);
            assert.equal(ctx.env.getSessionSetCalls(), 1);
        } finally {
            ctx.cleanup();
        }
    });

    // Тест 11 (R-017): Регистрация более поздней вкладки не перезаписывает ранний будильник
    await runTest("11. R-017: реестр с несколькими вкладками планирует будильник по самому раннему closeAt", async () => {
        const ctx = loadBackground({
            initialSession: { meshBrowserSessionId: "sess_multi" },
            initialTabs: [
                { id: 301, active: false, url: "https://uchebnik.mos.ru/composer3/lesson/1001/management" },
                { id: 302, active: false, url: "https://uchebnik.mos.ru/composer3/lesson/1002/management" }
            ]
        });
        try {
            const v1 = ctx.sandbox.validateScenarioLaunchUrl("https://uchebnik.mos.ru/composer3/lesson/1001/management");
            const v2 = ctx.sandbox.validateScenarioLaunchUrl("https://uchebnik.mos.ru/composer3/lesson/1002/management");

            await ctx.sandbox.registerPendingCloseTab({ tabId: 301, runId: "r1", validation: v1, holdMs: 5000 });
            const firstAlarm = ctx.env.createdAlarms[ctx.env.createdAlarms.length - 1];

            await ctx.sandbox.registerPendingCloseTab({ tabId: 302, runId: "r1", validation: v2, holdMs: 30000 });
            const secondAlarm = ctx.env.createdAlarms[ctx.env.createdAlarms.length - 1];

            // Второй аларм не должен сдвигать срок позже первого (раннего) closeAt
            assert.equal(secondAlarm.name, "meshLessonsCloseTabs");
            assert.ok(secondAlarm.info.when <= firstAlarm.info.when + 50);

            // В момент времени после первого closeAt, но до второго -> закрывается только 301, 302 остаётся
            await ctx.sandbox.cleanupDueBackgroundTabs({ now: firstAlarm.info.when + 1000 });
            assert.deepEqual(ctx.env.removedTabs, [301]);
            const remaining = ctx.env.localStore.get("meshLessonsPendingCloseTabs");
            assert.equal(remaining.length, 1);
            assert.equal(remaining[0].tabId, 302);
        } finally {
            ctx.cleanup();
        }
    });

    if (!process.exitCode) {
        console.log("\nALL MA-002B TESTS PASSED");
    }
}

main();