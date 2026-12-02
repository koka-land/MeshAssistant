/**
 * Синтетические тесты этапа MA-002B (без обращения к боевому API МЭШ).
 * Запуск: node app/tests/ma-002b.test.js
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");

const BACKGROUND_PATH = path.resolve(__dirname, "..", "background.js");
const BACKGROUND_SOURCE = fs.readFileSync(BACKGROUND_PATH, "utf8");

function createMockChrome({
    initialLocal = null,
    initialSession = null,
    initialTabs = null,
    createTabError = null
} = {}) {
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
                const tab = tabsMap.get(tabId);
                if (!tab) {
                    chrome.runtime.lastError = { message: `No tab with id: ${tabId}` };
                    cb?.(undefined);
                    chrome.runtime.lastError = null;
                    return;
                }
                cb?.(structuredClone(tab));
            },
            remove: (tabId, cb) => {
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
            get: (_details, cb) => cb?.(null)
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
        listeners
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
            const isAsync = handler(msg, {}, done);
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
        const ctx = loadBackground();
        try {
            const res = await ctx.dispatchMessage({
                action: "lessons_run:open_screen",
                url: "https://uchebnik.mos.ru/composer3/lesson/8888/management"
            });
            assert.equal(res.ok, true);
            assert.equal(ctx.env.createdTabs.length, 1);
            assert.equal(ctx.env.createdTabs[0].active, true);
            assert.equal(ctx.env.localStore.has("meshLessonsPendingCloseTabs"), false);
        } finally {
            ctx.cleanup();
        }
    });

    if (!process.exitCode) {
        console.log("\nALL MA-002B TESTS PASSED");
    }
}

main();