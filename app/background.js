const LESSONS_RUN_STORAGE_KEY = "meshLessonsRunState";
const LESSONS_RUN_ALARM_NAME = "meshLessonsRunTick";
const LESSONS_CLOSE_TABS_STORAGE_KEY = "meshLessonsPendingCloseTabs";
const LESSONS_CLOSE_TABS_ALARM_NAME = "meshLessonsCloseTabs";
const BROWSER_SESSION_STORAGE_KEY = "meshBrowserSessionId";
const LESSON_TIMER_SECONDS = 10 * 60; // 10 минут
const LESSON_BG_TAB_HOLD_MS = 15000; // 15 сек в фоне, чтобы плеер успел зафиксировать старт
const TAB_CLOSE_RETRY_DELAY_MS = 5000;
const MAX_TAB_CLOSE_RETRIES = 3;

const ALLOWED_SCENARIO_ORIGINS = new Set(["https://uchebnik.mos.ru"]);
const ALLOWED_SCENARIO_PATH_PREFIX = "/composer3/lesson/";

const MOS_SCHOOL_ORIGIN = "https://school.mos.ru";
const MOS_LIB_ORIGIN = "https://uchebnik.mos.ru";
const DEFAULT_ACADEMIC_YEAR_ID = "14";
const DEFAULT_SUBJECT_ID = 33623623;
const DEFAULT_SUBJECT_PROGRAM_IDS = [
    31937220, 31937232, 31937340, 31937345, 31937348, 32137091,
    33004850, 35937759, 35939102, 36220981, 37174603, 37180541
];

const CONTENT_SCRIPT_FILES = [
    "js/content-core.js",
    "js/teacher-metrics.js",
    "js/journal-static.js",
    "js/assistants/skills.js",
    "js/assistants/metrics.js",
    "js/assistants/lessons.js",
    "content.js"
];

const pendingContentInjections = new Map();

const smartPickCache = {
    plansByGroup: new Map(),
    materialsByUuid: new Map(),
    libSearch: new Map()
};

async function injectContentScripts(tabId) {
    if (!tabId || !chrome.scripting?.executeScript) return false;
    if (pendingContentInjections.has(tabId)) {
        return pendingContentInjections.get(tabId);
    }

    const promise = (async () => {
        try {
            await chrome.scripting.executeScript({
                target: { tabId },
                files: CONTENT_SCRIPT_FILES
            });
            return true;
        } catch {
            return false;
        } finally {
            pendingContentInjections.delete(tabId);
        }
    })();

    pendingContentInjections.set(tabId, promise);
    return promise;
}

function sendMessageToTabOnce(tabId, payload) {
    return new Promise((resolve) => {
        chrome.tabs.sendMessage(tabId, payload, (res) => {
            if (chrome.runtime.lastError) {
                resolve({ ok: false, lastError: chrome.runtime.lastError.message });
                return;
            }
            resolve({ ok: true, res });
        });
    });
}

let lessonsRunIntervalId = null;
let lessonsRunTickBusy = false;
let runStateLockChain = Promise.resolve();
const lastTabUrlMap = new Map();

function withRunStateLock(fn) {
    const next = runStateLockChain.then(fn, fn);
    runStateLockChain = next.catch(() => {});
    return next;
}

function generateRunId(now = Date.now()) {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
        return `run_${now}_${crypto.randomUUID().slice(0, 8)}`;
    }
    return `run_${now}_${Math.random().toString(36).slice(2, 10)}`;
}

function nextRevision(state) {
    return (Number(state?.revision) || 0) + 1;
}

function isRunStateActive(state) {
    if (!state) return false;
    return state.status === "running" || state.status === "paused" || state.status === "awaiting_resume";
}

function formatLessonsCountdown(sec) {
    const safe = Math.max(0, Math.floor(sec));
    const mm = Math.floor(safe / 60);
    const ss = safe % 60;
    return `${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
}

function createLessonsAlarmSafe(name, alarmInfo) {
    try {
        if (typeof chrome !== "undefined" && chrome.alarms && typeof chrome.alarms.create === "function") {
            chrome.alarms.create(name, alarmInfo);
        }
    } catch {}
}

function clearLessonsAlarmSafe(name) {
    try {
        if (typeof chrome !== "undefined" && chrome.alarms && typeof chrome.alarms.clear === "function") {
            chrome.alarms.clear(name);
        }
    } catch {}
}

async function readLessonsRunState() {
    const data = await chrome.storage.local.get(LESSONS_RUN_STORAGE_KEY);
    return data?.[LESSONS_RUN_STORAGE_KEY] || null;
}

async function writeLessonsRunState(state) {
    if (!state) {
        await chrome.storage.local.remove(LESSONS_RUN_STORAGE_KEY);
        return null;
    }
    await chrome.storage.local.set({ [LESSONS_RUN_STORAGE_KEY]: state });
    return state;
}

async function hasFinalizedReportForRun(runId) {
    if (!runId) return false;
    const data = await chrome.storage.local.get("reportHistory");
    const history = Array.isArray(data?.reportHistory) ? data.reportHistory : [];
    return history.some((r) => r && r.runId === runId && r.finalized === true);
}

async function readActiveLessonsRunState() {
    const state = await readLessonsRunState();
    if (!state) return null;
    if (state.runId && await hasFinalizedReportForRun(state.runId)) {
        await writeLessonsRunState(null);
        stopLessonsLoopIfIdle(false);
        return null;
    }
    return state;
}

function broadcastLessonsPanelUpdate(payload) {
    try {
        chrome.runtime.sendMessage({
            target: "sidepanel",
            assistantId: "lessons",
            ...payload
        }).catch(() => {});
    } catch {}
}

function computeRemainingSeconds(state, now = Date.now()) {
    const durationSec = Number(state?.durationSec) || LESSON_TIMER_SECONDS;
    if (!state) return durationSec;

    if (state.paused) {
        return Math.max(0, Math.min(durationSec, Number(state.remainingSec) ?? durationSec));
    }

    if (state.lessonEndsAt) {
        return Math.max(0, Math.ceil((Number(state.lessonEndsAt) - now) / 1000));
    }

    if (state.lessonStartedAt) {
        const elapsedSec = Math.floor((now - Number(state.lessonStartedAt)) / 1000);
        return Math.max(0, durationSec - elapsedSec);
    }

    return Math.max(0, Math.min(durationSec, Number(state.remainingSec) ?? durationSec));
}

function buildLessonsSnapshot(state, now = Date.now()) {
    if (!state) return { active: false, state: null };

    const queue = Array.isArray(state.queue) ? state.queue : [];
    const total = queue.length;
    const idx = Math.max(0, Math.min(total - 1, Number(state.currentIndex) || 0));
    const current = queue[idx] || null;
    const durationSec = Number(state.durationSec) || LESSON_TIMER_SECONDS;
    const remainingSec = computeRemainingSeconds(state, now);

    const elapsed = Math.max(0, durationSec - remainingSec);
    const percent = current
        ? (remainingSec === 0 ? 100 : Math.min(99, Math.round((elapsed / durationSec) * 100)))
        : 0;

    return {
        active: isRunStateActive(state),
        state: {
            ...state,
            currentIndex: idx,
            total,
            remainingSec,
            counterText: `Таймер: ${formatLessonsCountdown(remainingSec)}`,
            percent,
            classLabel: current ? `${current.displayTitle} (${idx + 1}/${total})` : "",
            stageLabel: state.paused
                ? "На паузе · урок начат"
                : (remainingSec === 0 ? "Урок был завершён" : "Урок был начат")
        }
    };
}

let fallbackBrowserSessionId = null;
let browserSessionIdPromise = null;
let pendingCloseTabsLockChain = Promise.resolve();

function withPendingCloseTabsLock(fn) {
    const next = pendingCloseTabsLockChain.then(fn, fn);
    pendingCloseTabsLockChain = next.catch(() => {});
    return next;
}

function generateSessionId(now = Date.now()) {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
        return `sess_${now}_${crypto.randomUUID().slice(0, 8)}`;
    }
    return `sess_${now}_${Math.random().toString(36).slice(2, 10)}`;
}

async function initBrowserSessionIdOnce() {
    try {
        if (typeof chrome !== "undefined" && chrome.storage?.session?.get && chrome.storage?.session?.set) {
            const data = await chrome.storage.session.get(BROWSER_SESSION_STORAGE_KEY);
            if (data?.[BROWSER_SESSION_STORAGE_KEY]) {
                return data[BROWSER_SESSION_STORAGE_KEY];
            }
            const created = generateSessionId();
            await chrome.storage.session.set({ [BROWSER_SESSION_STORAGE_KEY]: created });
            return created;
        }
    } catch {}
    if (!fallbackBrowserSessionId) {
        fallbackBrowserSessionId = generateSessionId();
    }
    return fallbackBrowserSessionId;
}

function getOrCreateBrowserSessionId() {
    if (!browserSessionIdPromise) {
        browserSessionIdPromise = initBrowserSessionIdOnce().catch((err) => {
            browserSessionIdPromise = null;
            throw err;
        });
    }
    return browserSessionIdPromise;
}

function extractScenarioMaterialSegment(pathname) {
    if (typeof pathname !== "string" || !pathname.startsWith(ALLOWED_SCENARIO_PATH_PREFIX)) {
        return "";
    }
    const segments = pathname.split("/").filter(Boolean);
    // /composer3/lesson/<materialId>/... -> segments: ["composer3", "lesson", "<materialId>", ...]
    return segments[0] === "composer3" && segments[1] === "lesson" && segments[2]
        ? segments[2]
        : "";
}

function validateScenarioLaunchUrl(rawUrl) {
    if (typeof rawUrl !== "string" || !rawUrl.trim()) {
        return { ok: false, error: "EMPTY_URL" };
    }
    let parsed;
    try {
        parsed = new URL(rawUrl);
    } catch {
        return { ok: false, error: "INVALID_URL_FORMAT" };
    }
    if (parsed.protocol !== "https:") {
        return { ok: false, error: "DISALLOWED_PROTOCOL" };
    }
    if (!ALLOWED_SCENARIO_ORIGINS.has(parsed.origin)) {
        return { ok: false, error: "DISALLOWED_ORIGIN" };
    }
    if (!parsed.pathname.startsWith(ALLOWED_SCENARIO_PATH_PREFIX)) {
        return { ok: false, error: "DISALLOWED_PATH" };
    }
    const materialSegment = extractScenarioMaterialSegment(parsed.pathname);
    if (!materialSegment) {
        return { ok: false, error: "DISALLOWED_PATH" };
    }
    return {
        ok: true,
        normalizedUrl: parsed.toString(),
        origin: parsed.origin,
        pathname: parsed.pathname,
        materialSegment
    };
}

async function readPendingCloseTabs() {
    const data = await chrome.storage.local.get(LESSONS_CLOSE_TABS_STORAGE_KEY);
    return Array.isArray(data?.[LESSONS_CLOSE_TABS_STORAGE_KEY])
        ? data[LESSONS_CLOSE_TABS_STORAGE_KEY]
        : [];
}

async function writePendingCloseTabs(entries) {
    const list = Array.isArray(entries) ? entries : [];
    if (!list.length) {
        await chrome.storage.local.remove(LESSONS_CLOSE_TABS_STORAGE_KEY);
        clearLessonsAlarmSafe(LESSONS_CLOSE_TABS_ALARM_NAME);
        return [];
    }
    await chrome.storage.local.set({ [LESSONS_CLOSE_TABS_STORAGE_KEY]: list });
    return list;
}

function getTabSafe(tabId) {
    return new Promise((resolve) => {
        if (!tabId || !chrome.tabs?.get) {
            resolve(null);
            return;
        }
        chrome.tabs.get(tabId, (tab) => {
            if (chrome.runtime.lastError || !tab) {
                resolve(null);
                return;
            }
            resolve(tab);
        });
    });
}

function removeTabSafe(tabId) {
    return new Promise((resolve) => {
        if (!tabId || !chrome.tabs?.remove) {
            resolve({ status: "missing" });
            return;
        }
        chrome.tabs.remove(tabId, () => {
            if (!chrome.runtime.lastError) {
                resolve({ status: "removed" });
                return;
            }
            const msg = String(chrome.runtime.lastError.message || "");
            if (/no tab with id/i.test(msg)) {
                resolve({ status: "missing", error: msg });
                return;
            }
            resolve({ status: "error", error: msg || "TABS_REMOVE_ERROR" });
        });
    });
}

function isTabStillOwnedByEntry(tab, entry) {
    if (!tab || tab.active === true) return false;
    const rawUrl = tab.pendingUrl || tab.url || "";
    const check = validateScenarioLaunchUrl(rawUrl);
    if (!check.ok) return false;
    if (check.origin !== entry.expectedOrigin) return false;
    if (!check.pathname.startsWith(entry.expectedPathPrefix || ALLOWED_SCENARIO_PATH_PREFIX)) return false;
    if (entry.expectedMaterialSegment && check.materialSegment !== entry.expectedMaterialSegment) {
        return false;
    }
    return true;
}

function scheduleNextCloseTabsAlarm(entries, now = Date.now()) {
    if (!Array.isArray(entries) || !entries.length) {
        clearLessonsAlarmSafe(LESSONS_CLOSE_TABS_ALARM_NAME);
        return;
    }
    const earliestCloseAt = Math.min(...entries.map((e) => Number(e.closeAt) || (now + LESSON_BG_TAB_HOLD_MS)));
    createLessonsAlarmSafe(LESSONS_CLOSE_TABS_ALARM_NAME, { when: Math.max(now + 1000, earliestCloseAt) });
}

async function untrackPendingCloseTab(tabId) {
    if (tabId === undefined || tabId === null) return;
    await withPendingCloseTabsLock(async () => {
        const list = await readPendingCloseTabs();
        const filtered = list.filter((e) => e && e.tabId !== tabId);
        if (filtered.length !== list.length) {
            await writePendingCloseTabs(filtered);
            scheduleNextCloseTabsAlarm(filtered);
        }
    });
}

async function cleanupDueBackgroundTabs({ forceRunId = null, now = Date.now() } = {}) {
    return withPendingCloseTabsLock(async () => {
        const list = await readPendingCloseTabs();
        if (!list.length) return;

        const currentSessionId = await getOrCreateBrowserSessionId();
        const remaining = [];

        for (const entry of list) {
            if (!entry || typeof entry.tabId !== "number") continue;

            // R-007: смена сессии браузера/расширения -> tabId мог быть переиспользован, вкладку НЕ закрываем
            if (entry.browserSessionId !== currentSessionId) {
                continue;
            }

            const isForced = Boolean(forceRunId && entry.runId === forceRunId);
            const isDue = isForced || now >= Number(entry.closeAt || 0);
            if (!isDue) {
                remaining.push(entry);
                continue;
            }

            const tab = await getTabSafe(entry.tabId);
            if (!tab) {
                continue;
            }

            // Вмешательство пользователя (вкладка активна или URL изменён) -> снимаем с автозакрытия
            if (!isTabStillOwnedByEntry(tab, entry)) {
                continue;
            }

            // R-015: различаем успешное удаление, отсутствие вкладки и неопределённую ошибку Chrome
            const removeRes = await removeTabSafe(entry.tabId);
            if (removeRes.status === "removed" || removeRes.status === "missing") {
                continue;
            }

            const nextRetryCount = (Number(entry.retryCount) || 0) + 1;
            if (nextRetryCount <= MAX_TAB_CLOSE_RETRIES) {
                remaining.push({
                    ...entry,
                    retryCount: nextRetryCount,
                    lastRemoveError: removeRes.error || "TABS_REMOVE_ERROR",
                    closeAt: now + TAB_CLOSE_RETRY_DELAY_MS
                });
            }
        }

        await writePendingCloseTabs(remaining);
        scheduleNextCloseTabsAlarm(remaining, now);
    });
}

async function registerPendingCloseTab({ tabId, runId = null, lessonId = null, validation, holdMs = LESSON_BG_TAB_HOLD_MS }) {
    const now = Date.now();
    const closeAt = now + holdMs;
    const browserSessionId = await getOrCreateBrowserSessionId();
    const entry = {
        tabId,
        browserSessionId,
        runId,
        lessonId,
        expectedOrigin: validation.origin,
        expectedPathPrefix: ALLOWED_SCENARIO_PATH_PREFIX,
        expectedMaterialSegment: validation.materialSegment,
        openedAt: now,
        closeAt,
        retryCount: 0
    };

    await withPendingCloseTabsLock(async () => {
        const list = await readPendingCloseTabs();
        const filtered = list.filter((e) => e && e.tabId !== tabId);
        filtered.push(entry);
        await writePendingCloseTabs(filtered);
        // R-017: планируем будильник по самому раннему closeAt среди всех записей
        scheduleNextCloseTabsAlarm(filtered, now);
    });

    setTimeout(() => {
        cleanupDueBackgroundTabs().catch(() => {});
    }, holdMs);
}

async function openLessonTab(url, { active = false, holdMs = LESSON_BG_TAB_HOLD_MS, runId = null, lessonId = null } = {}) {
    const validation = validateScenarioLaunchUrl(url);
    if (!validation.ok) {
        return { ok: false, error: validation.error };
    }

    const createRes = await new Promise((resolve) => {
        chrome.tabs.create({ url: validation.normalizedUrl, active: Boolean(active) }, (tab) => {
            if (chrome.runtime.lastError) {
                resolve({ ok: false, error: chrome.runtime.lastError.message || "TABS_CREATE_ERROR" });
                return;
            }
            if (!tab?.id) {
                resolve({ ok: false, error: "NO_TAB_ID" });
                return;
            }
            resolve({ ok: true, tabId: tab.id });
        });
    });

    if (!createRes.ok) {
        return createRes;
    }

    if (!active && holdMs > 0) {
        await registerPendingCloseTab({
            tabId: createRes.tabId,
            runId,
            lessonId,
            validation,
            holdMs
        });
    }

    return { ok: true, tabId: createRes.tabId };
}

function stopLessonsLoopIfIdle(keepAlarm = false) {
    if (lessonsRunIntervalId) {
        clearInterval(lessonsRunIntervalId);
        lessonsRunIntervalId = null;
    }
    if (!keepAlarm) {
        clearLessonsAlarmSafe(LESSONS_RUN_ALARM_NAME);
    }
}

async function ensureLessonsLoopRunning() {
    if (!lessonsRunIntervalId) {
        lessonsRunIntervalId = setInterval(() => {
            tickLessonsRun().catch(() => {});
        }, 1000);
    }
    createLessonsAlarmSafe(LESSONS_RUN_ALARM_NAME, { periodInMinutes: 1 });
}

async function saveLessonsReport(state, { completedCount = 0, stopped = false, finalized = true } = {}) {
    const queue = Array.isArray(state?.queue) ? state.queue : [];
    const runId = state?.runId || null;
    const incomingRevision = Number(state?.revision) || 0;

    const hasExplicitCompletedFlags = queue.some((l) => l && l.completed === true);
    let legacyCompletedRemaining = Math.max(0, Number(completedCount) || 0);

    const lessons = queue.map((lesson) => {
        const isOpenFailed = Boolean(lesson?.openFailed);
        let isDone = false;
        if (!isOpenFailed) {
            if (hasExplicitCompletedFlags) {
                isDone = Boolean(lesson?.completed);
            } else if (legacyCompletedRemaining > 0) {
                isDone = true;
                legacyCompletedRemaining -= 1;
            }
        }
        const scenarioAdded = isDone && Boolean(lesson?.pickedBySmartPick);
        const errorReason = isOpenFailed ? (lesson?.errorReason || "OPEN_TAB_FAILED") : "";
        return {
            startTime: lesson?.startTime || "",
            endTime: lesson?.endTime || "",
            className: lesson?.className || "Без названия",
            subjectName: lesson?.subjectName || "",
            displayTitle: lesson?.displayTitle || "",
            scenarioAdded,
            scenarioTitle: lesson?.scenarioTitle || "",
            ...(isOpenFailed ? { openFailed: true, errorReason } : {}),
            status: isOpenFailed
                ? `Ошибка открытия (${errorReason})`
                : (!isDone
                    ? "Пропущен"
                    : (scenarioAdded ? "Проведён и добавлен сценарий" : "Проведён"))
        };
    });

    const actualConducted = lessons.filter((l) => !l.openFailed && l.status !== "Пропущен").length;
    const actualFailed = lessons.filter((l) => l.openFailed).length;
    const actualSkipped = Math.max(0, lessons.length - actualConducted - actualFailed);

    const report = {
        id: String(Date.now()),
        runId,
        revision: incomingRevision,
        finalized: Boolean(finalized),
        assistantId: "lessons",
        assistant: "Запуск уроков",
        createdAt: new Date().toISOString(),
        stopped: Boolean(stopped),
        summaryStats: {
            total: lessons.length,
            conducted: actualConducted,
            added: lessons.filter(l => l.scenarioAdded).length,
            failed: actualFailed,
            skipped: actualSkipped,
            stopped: Boolean(stopped)
        },
        lessons
    };

    const data = await chrome.storage.local.get("reportHistory");
    const history = Array.isArray(data?.reportHistory) ? data.reportHistory : [];

    if (runId) {
        const existingIdx = history.findIndex(r => r && r.runId === runId);
        if (existingIdx >= 0) {
            const existing = history[existingIdx];
            const existingRevision = Number(existing?.revision) || 0;
            // Защита окончательного отчёта и идемпотентность по runId:
            // не дублируем запись и не перезаписываем финализированный или более свежий отчёт устаревшим состоянием.
            if (existing?.finalized === true || incomingRevision <= existingRevision) {
                return existing.id;
            }
            const updated = {
                ...report,
                id: existing.id
            };
            history[existingIdx] = updated;
            await chrome.storage.local.set({ reportHistory: history.slice(0, 50) });
            return updated.id;
        }
    }

    history.unshift(report);
    await chrome.storage.local.set({ reportHistory: history.slice(0, 50) });
    return report.id;
}

async function finishEntireRun(state, completedCount) {
    const finalState = {
        ...state,
        revision: nextRevision(state),
        updatedAt: Date.now()
    };
    const reportId = await saveLessonsReport(finalState, {
        completedCount,
        stopped: false,
        finalized: true
    });
    await writeLessonsRunState(null);
    stopLessonsLoopIfIdle(false);
    broadcastLessonsPanelUpdate({
        type: "finish",
        title: "Урок был завершён",
        summary: completedCount > 1
            ? `Все выбранные уроки (${completedCount}) успешно завершены.`
            : "Урок был начат и завершён по 10-минутному таймеру.",
        isError: false,
        reportId
    });
}

async function advanceLessonsQueue(state, now = Date.now(), { allowBgTab = true } = {}) {
    const queue = Array.isArray(state.queue) ? state.queue : [];
    const durationSec = Number(state.durationSec) || LESSON_TIMER_SECONDS;
    const prevIdx = Number(state.currentIndex) || 0;
    let completedCount = Number(state.completedCount) || 0;
    if (queue[prevIdx] && !queue[prevIdx].openFailed) {
        queue[prevIdx].completed = true;
        completedCount += 1;
    }
    let nextIdx = prevIdx + 1;

    while (nextIdx < queue.length) {
        const slotEndAt = Number(state.lessonEndsAt || now) + (nextIdx - prevIdx) * durationSec * 1000;
        if (now >= slotEndAt) {
            if (queue[nextIdx] && !queue[nextIdx].openFailed) {
                queue[nextIdx].completed = true;
                completedCount += 1;
            }
            nextIdx += 1;
        } else {
            break;
        }
    }

    if (nextIdx >= queue.length) {
        await finishEntireRun(state, completedCount);
        return null;
    }

    while (nextIdx < queue.length) {
        const slotStartAt = (Number(state.lessonEndsAt) || now) + (nextIdx - (Number(state.currentIndex) || 0) - 1) * durationSec * 1000;
        const effectiveStart = Math.min(now, slotStartAt);
        const effectiveEnd = effectiveStart + durationSec * 1000;
        const nextLesson = queue[nextIdx];
        const shouldOpenBgTab = Boolean(allowBgTab && state.bgTabOpenedForIndex !== nextIdx);

        if (shouldOpenBgTab) {
            const openRes = await openLessonTab(nextLesson?.launchUrl, {
                active: false,
                holdMs: LESSON_BG_TAB_HOLD_MS,
                runId: state.runId || null,
                lessonId: nextLesson?.id ?? null
            });
            if (!openRes.ok) {
                nextLesson.openFailed = true;
                nextLesson.errorReason = openRes.error;
                nextIdx += 1;
                continue;
            }
        }

        const nextState = {
            ...state,
            revision: nextRevision(state),
            updatedAt: now,
            currentIndex: nextIdx,
            completedCount,
            paused: false,
            remainingSec: Math.max(0, Math.ceil((effectiveEnd - now) / 1000)),
            lessonStartedAt: effectiveStart,
            lessonEndsAt: effectiveEnd,
            ...(shouldOpenBgTab ? { bgTabOpenedForIndex: nextIdx } : {})
        };
        await writeLessonsRunState(nextState);

        const snap = buildLessonsSnapshot(nextState, now);
        broadcastLessonsPanelUpdate({
            type: "progress",
            className: snap.state.classLabel,
            studentName: "Урок был начат",
            counterText: snap.state.counterText,
            percent: snap.state.percent
        });
        return nextState;
    }

    await finishEntireRun(state, completedCount);
    return null;
}

async function tickLessonsRunUnlocked({ allowBgTab = true } = {}) {
    await cleanupDueBackgroundTabs().catch(() => {});
    let state = await readActiveLessonsRunState();
    if (!state || state.status !== "running") {
        stopLessonsLoopIfIdle(false);
        return;
    }

    const now = Date.now();
    let snap = buildLessonsSnapshot(state, now);

    if (state.paused) {
        broadcastLessonsPanelUpdate({
            type: "paused",
            isPaused: true,
            className: snap.state.classLabel,
            studentName: snap.state.stageLabel,
            counterText: snap.state.counterText,
            percent: snap.state.percent
        });
        return;
    }

    while (state && state.status === "running" && computeRemainingSeconds(state, now) <= 0) {
        state = await advanceLessonsQueue(state, now, { allowBgTab });
        if (!state) return;
    }

    snap = buildLessonsSnapshot(state, now);
    broadcastLessonsPanelUpdate({
        type: "progress",
        className: snap.state.classLabel,
        studentName: snap.state.stageLabel,
        counterText: snap.state.counterText,
        percent: snap.state.percent
    });
}

async function tickLessonsRun({ allowBgTab = true } = {}) {
    if (lessonsRunTickBusy) return;
    lessonsRunTickBusy = true;
    try {
        await withRunStateLock(() => tickLessonsRunUnlocked({ allowBgTab }));
    } finally {
        lessonsRunTickBusy = false;
    }
}

// --- Smart Pick: каскад (КТП -> Библиотека МЭШ -> фолбэк по модулю КТП) ---

async function getSmartPickCookie(url, name) {
    if (!globalThis.chrome?.cookies?.get) return "";
    return new Promise((resolve) => {
        chrome.cookies.get({ url, name }, (cookie) => {
            resolve(cookie?.value ? decodeURIComponent(cookie.value) : "");
        });
    });
}

async function getSmartPickSchoolHeaders(includeJson = false) {
    const [token, profileId, aid, subsystemId] = await Promise.all([
        getSmartPickCookie(MOS_SCHOOL_ORIGIN, "aupd_token"),
        getSmartPickCookie(MOS_SCHOOL_ORIGIN, "profile_id"),
        getSmartPickCookie(MOS_SCHOOL_ORIGIN, "aid"),
        getSmartPickCookie(MOS_SCHOOL_ORIGIN, "subsystem_id")
    ]);
    const sub = subsystemId || "9";
    return {
        "Accept": "application/json",
        ...(includeJson ? { "Content-Type": "application/json" } : {}),
        "x-mes-subsystem": "teacherweb",
        ...(token ? { "Authorization": `Bearer ${token}` } : {}),
        ...(profileId ? { "profile-id": String(profileId) } : {}),
        "aid": String(aid || DEFAULT_ACADEMIC_YEAR_ID),
        "x-mes-hostid": String(sub),
        "x-mes-roleid": String(sub)
    };
}

function parseSmartPickScripts(rawScripts) {
    if (!rawScripts) return [];
    let arr = rawScripts;
    if (typeof rawScripts === "string") {
        try { arr = JSON.parse(rawScripts); } catch { return []; }
    }
    if (!Array.isArray(arr)) return [];
    return arr
        .map((s) => ({
            uuid: s?.uuid || s?.material_uuid || "",
            forLesson: Boolean(s?.learningTargets?.forLesson ?? true),
            hidden: Boolean(s?.isHiddenFromStudents)
        }))
        .filter((s) => s.uuid);
}

function normalizeDidacticIds(raw) {
    if (!Array.isArray(raw)) return [];
    return [...new Set(
        raw
            .map((d) => (typeof d === "object" ? (d?.integration_id ?? d?.id ?? d?.theme_frame_id) : d))
            .map((v) => Number(v))
            .filter((n) => Number.isFinite(n) && n > 0)
    )];
}

function buildScenarioLaunchUrl(mat, context = {}) {
    const id = mat?.id ?? mat?.material_id;
    if (!id) {
        return mat?.urls?.launch_url || mat?.url || "";
    }
    const url = new URL(`${MOS_LIB_ORIGIN}/composer3/lesson/${encodeURIComponent(String(id))}/management`);
    if (context.groupId) url.searchParams.set("group_id", String(context.groupId));
    if (context.subjectId) url.searchParams.set("subject_id", String(context.subjectId));
    if (context.teacherId) url.searchParams.set("teacher_id", String(context.teacherId));
    return url.toString();
}

function formatSmartScenario(mat, extra = {}, urlContext = {}) {
    if (!mat) return null;
    return {
        id: String(mat.id ?? ""),
        uuid: String(mat.uuid ?? ""),
        name: String(mat.name || mat.title || "").replace(/\s+/g, " ").trim(),
        type: mat.type || "LessonTemplate",
        rating: typeof mat.rating === "number" ? mat.rating : null,
        wilsonScore: typeof mat.wilson_score === "number" ? mat.wilson_score : 0,
        stageCount: mat.stage_count ?? null,
        launchUrl: buildScenarioLaunchUrl(mat, urlContext),
        ...extra
    };
}

async function fetchKtpLessonPlans(groupId, academicYearId = DEFAULT_ACADEMIC_YEAR_ID) {
    const key = `${academicYearId}:${groupId}`;
    if (smartPickCache.plansByGroup.has(key)) return smartPickCache.plansByGroup.get(key);

    const url = `${MOS_SCHOOL_ORIGIN}/api/ej/plan/teacher/v1/lesson_plans?academic_year_id=${encodeURIComponent(academicYearId)}&group_id=${encodeURIComponent(groupId)}&with_modules=true&with_topics=true&status=for_calendar_plan`;
    const res = await fetch(url, {
        credentials: "include",
        headers: await getSmartPickSchoolHeaders(false)
    });
    if (!res.ok) throw new Error(`lesson_plans HTTP ${res.status}`);
    const data = await res.json();
    const plans = Array.isArray(data) ? data : [];
    smartPickCache.plansByGroup.set(key, plans);
    return plans;
}

async function resolveKtpMaterialsByUuids(uuids = []) {
    const unique = [...new Set(uuids.filter(Boolean))];
    const missing = unique.filter((u) => !smartPickCache.materialsByUuid.has(u));

    if (missing.length) {
        const res = await fetch(`${MOS_SCHOOL_ORIGIN}/api/materials/v3/materials/bulk/uuids`, {
            method: "POST",
            credentials: "include",
            headers: await getSmartPickSchoolHeaders(true),
            body: JSON.stringify(missing)
        });
        if (res.ok) {
            const list = await res.json();
            const items = Array.isArray(list) ? list : (list?.items || list?.data || []);
            for (const m of items) {
                if (m?.uuid) smartPickCache.materialsByUuid.set(m.uuid, m);
            }
        }
    }

    return unique.map((u) => smartPickCache.materialsByUuid.get(u)).filter(Boolean);
}

function flattenKtpLessons(plans = []) {
    const flat = [];
    for (const pl of plans) {
        for (const m of (pl.modules || [])) {
            for (const t of (m.topics || [])) {
                for (const l of (t.lessons || [])) {
                    flat.push({
                        planId: pl.id,
                        moduleId: m.id,
                        moduleName: m.name || "",
                        topicId: t.id,
                        topicName: t.name || "",
                        lessonId: l.id,
                        ordinal: Number(l.ordinal) || 0,
                        lessonName: l.name || "",
                        didacticIds: normalizeDidacticIds(l.didactic_units || l.theme_frame_ids),
                        scripts: parseSmartPickScripts(l.scripts)
                    });
                }
            }
        }
    }
    return flat;
}

function scoreKtpCandidate(mat, isDirect, ordDiff = 0, meta = {}) {
    if (!mat || mat.type !== "LessonTemplate") return null;
    const isThematic = String(mat.business_types || "").includes("thematic");
    let score = isDirect ? 200 : 100;
    score += isThematic ? 0 : 40;
    if (mat.from_ktp === true) score += 20;
    if (meta.forLesson) score += 15;
    if (meta.hidden) score -= 40;
    score -= Math.min(30, Math.abs(ordDiff) * 5);
    return { score, isThematic };
}

function createScenarioTitleMatcher(lessonName = "") {
    const stem = (w) => (w.length > 5 ? w.slice(0, -2) : w);
    const tokenize = (s) =>
        String(s || "")
            .toLowerCase()
            .replace(/[^а-яёa-z0-9]+/gi, " ")
            .split(/\s+/)
            .filter((w) => w.length >= 3);

    const queryTokens = tokenize(lessonName);
    const latinTokens = queryTokens.filter((w) => /[a-z]/i.test(w));
    const cyrTokens = queryTokens.filter((w) => /[а-яё]/i.test(w));

    return function matchScore(item) {
        if (!queryTokens.length) return 1;
        const title = String(item?.name || "").toLowerCase();
        const matched = queryTokens.filter((t) => title.includes(stem(t))).length;
        const latinMatched = latinTokens.filter((t) => title.includes(t)).length;
        const cyrMatched = cyrTokens.filter((t) => title.includes(stem(t))).length;

        return {
            ratio: matched / queryTokens.length,
            hasLatinOk: !latinTokens.length || latinMatched > 0,
            hasCyrOk: !cyrTokens.length || cyrMatched > 0,
            anyOk: matched > 0
        };
    };
}

async function queryLibraryCatalog({
    search = "",
    themeFrameIds = [],
    classLevels = [],
    subjectProgramIds = DEFAULT_SUBJECT_PROGRAM_IDS
}) {
    const cacheKey = JSON.stringify({ search, themeFrameIds, classLevels, subjectProgramIds });
    if (smartPickCache.libSearch.has(cacheKey)) return smartPickCache.libSearch.get(cacheKey);

    const filter = {
        ...(classLevels.length ? { class_level_ids: classLevels } : {}),
        ...(subjectProgramIds.length ? { subject_program_ids: subjectProgramIds } : {}),
        ...(themeFrameIds.length ? { theme_frame_ids: themeFrameIds } : {})
    };

    const res = await fetch(`${MOS_LIB_ORIGIN}/search/api/v3/materials`, {
        method: "POST",
        credentials: "include",
        headers: { "Accept": "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({
            query: {
                aliases: [{
                    code: "scenario",
                    title: "Сценарии",
                    children: [{ code: "lesson", title: "Сценарии урока", children: [] }]
                }],
                search,
                filter
            },
            sort: { field: "score", order: "desc" },
            scope: "catalogue",
            page: 1,
            per_page: 15
        })
    });

    if (!res.ok) return [];
    const json = await res.json();
    const items = (json?.data || []).filter((m) => m && m.type === "LessonTemplate");
    smartPickCache.libSearch.set(cacheKey, items);
    return items;
}

async function searchLibraryCascade({
    lessonName = "",
    didacticIds = [],
    classLevel = null,
    subjectProgramIds = DEFAULT_SUBJECT_PROGRAM_IDS,
    urlContext = {}
}) {
    const lvl = Number(classLevel) || null;
    const own = lvl ? [lvl] : [];
    const higher = lvl ? [lvl + 1, lvl + 2].filter((c) => c <= 11) : [];

    const gradeTiers = [
        ...(own.length ? [{ label: `class=${own.join(",")}`, levels: own }] : []),
        ...(higher.length ? [{ label: `class=${higher.join(",")}`, levels: higher }] : []),
        { label: "class=any", levels: [] }
    ];

    const queryModes = [
        ...(didacticIds.length && lessonName ? [{ name: "de+text", search: lessonName, de: didacticIds, checkTitle: false }] : []),
        ...(didacticIds.length ? [{ name: "de_only", search: "", de: didacticIds, checkTitle: false }] : []),
        ...(lessonName ? [{ name: "text_only", search: lessonName, de: [], checkTitle: true }] : [])
    ];

    const matcher = createScenarioTitleMatcher(lessonName);
    const softPool = [];

    for (const tier of gradeTiers) {
        for (const qm of queryModes) {
            const found = await queryLibraryCatalog({
                search: qm.search,
                themeFrameIds: qm.de,
                classLevels: tier.levels,
                subjectProgramIds
            });
            if (!found.length) continue;

            if (!qm.checkTitle) {
                const best = [...found].sort((a, b) => (b.wilson_score || 0) - (a.wilson_score || 0))[0];
                return formatSmartScenario(best, { step: `${tier.label} | ${qm.name}` }, urlContext);
            }

            const strictMatches = found.filter((m) => {
                const res = matcher(m);
                return res.hasLatinOk && res.hasCyrOk && res.ratio >= 0.5;
            });

            if (strictMatches.length) {
                const best = [...strictMatches]
                    .sort((a, b) => (matcher(b).ratio * 2 + (b.wilson_score || 0)) - (matcher(a).ratio * 2 + (a.wilson_score || 0)))[0];
                return formatSmartScenario(best, { step: `${tier.label} | ${qm.name}` }, urlContext);
            }

            for (const m of found) {
                const res = matcher(m);
                softPool.push({
                    mat: m,
                    softScore: (res.anyOk ? 1 : 0) + (res.hasLatinOk ? 0.5 : 0) + (m.wilson_score || 0)
                });
            }
        }
    }

    if (softPool.length) {
        softPool.sort((a, b) => b.softScore - a.softScore);
        return formatSmartScenario(softPool[0].mat, { step: "library_soft_fallback" }, urlContext);
    }

    return null;
}

async function pickScenarioForLesson({
    groupId,
    lessonId = null,
    lessonName = "",
    classLevel = null,
    didacticIds = [],
    academicYearId = DEFAULT_ACADEMIC_YEAR_ID,
    subjectId = DEFAULT_SUBJECT_ID,
    teacherId = null,
    subjectProgramIds = DEFAULT_SUBJECT_PROGRAM_IDS
}) {
    const urlContext = { groupId, subjectId, teacherId };
    const plans = groupId ? await fetchKtpLessonPlans(groupId, academicYearId) : [];
    const flatLessons = flattenKtpLessons(plans);
    const targetLesson = flatLessons.find((l) => lessonId && String(l.lessonId) === String(lessonId)) || null;

    const effectiveName = (lessonName || targetLesson?.lessonName || "").trim();
    const effectiveClassLevel = classLevel || plans[0]?.class_level_id || null;
    const effectiveDidacticIds = didacticIds.length
        ? normalizeDidacticIds(didacticIds)
        : (targetLesson?.didacticIds || []);

    const allUuids = flatLessons.flatMap((l) => l.scripts.map((s) => s.uuid));
    await resolveKtpMaterialsByUuids(allUuids);

    // 1. Прямой обычный сценарий из самого урока в КТП
    if (targetLesson) {
        const directCandidates = [];
        for (const s of targetLesson.scripts) {
            const m = smartPickCache.materialsByUuid.get(s.uuid);
            const info = scoreKtpCandidate(m, true, 0, { forLesson: s.forLesson, hidden: s.hidden });
            if (info && !info.isThematic) {
                directCandidates.push({ score: info.score, mat: m });
            }
        }
        if (directCandidates.length) {
            directCandidates.sort((a, b) => b.score - a.score);
            return {
                ok: true,
                source: "ktp_direct",
                scenario: formatSmartScenario(directCandidates[0].mat, {}, urlContext)
            };
        }
    }

    // 2. Поиск по Библиотеке МЭШ (ДЕ -> текст, классы: свой -> +1,+2 -> любой)
    if (effectiveName || effectiveDidacticIds.length) {
        const libScenario = await searchLibraryCascade({
            lessonName: effectiveName,
            didacticIds: effectiveDidacticIds,
            classLevel: effectiveClassLevel,
            subjectProgramIds,
            urlContext
        });
        if (libScenario) {
            return {
                ok: true,
                source: "library",
                scenario: libScenario
            };
        }
    }

    // 3. Фолбэк на КТП: тематический сценарий урока или соседний сценарий в том же модуле
    if (targetLesson) {
        const ktpFallback = [];
        for (const s of targetLesson.scripts) {
            const m = smartPickCache.materialsByUuid.get(s.uuid);
            const info = scoreKtpCandidate(m, true, 0, { forLesson: s.forLesson, hidden: s.hidden });
            if (info) ktpFallback.push({ score: info.score, mat: m });
        }
        for (const other of flatLessons) {
            if (other.lessonId === targetLesson.lessonId) continue;
            if (targetLesson.moduleId && other.moduleId !== targetLesson.moduleId) continue;
            const ordDiff = other.ordinal - targetLesson.ordinal;
            for (const s of other.scripts) {
                const m = smartPickCache.materialsByUuid.get(s.uuid);
                const info = scoreKtpCandidate(m, false, ordDiff, { forLesson: s.forLesson, hidden: s.hidden });
                if (info) ktpFallback.push({ score: info.score, mat: m });
            }
        }
        if (ktpFallback.length) {
            ktpFallback.sort((a, b) => b.score - a.score);
            return {
                ok: true,
                source: "ktp_fallback",
                scenario: formatSmartScenario(ktpFallback[0].mat, {}, urlContext)
            };
        }
    }

    return {
        ok: false,
        source: "none",
        reason: "NO_SCENARIO_FOUND",
        scenario: null
    };
}

withRunStateLock(async () => {
    await cleanupDueBackgroundTabs().catch(() => {});
    const state = await readActiveLessonsRunState();
    if (state && state.status === "running") {
        await ensureLessonsLoopRunning();
        await tickLessonsRunUnlocked({ allowBgTab: false });
    }
}).catch(() => {});

if (typeof chrome !== "undefined" && chrome.alarms && chrome.alarms.onAlarm && typeof chrome.alarms.onAlarm.addListener === "function") {
    chrome.alarms.onAlarm.addListener((alarm) => {
        if (alarm?.name === LESSONS_CLOSE_TABS_ALARM_NAME) {
            cleanupDueBackgroundTabs().catch(() => {});
            return;
        }
        if (alarm?.name === LESSONS_RUN_ALARM_NAME) {
            tickLessonsRun({ allowBgTab: true }).catch(() => {});
        }
    });
}

if (typeof chrome !== "undefined" && chrome.runtime?.onInstalled?.addListener) {
    chrome.runtime.onInstalled.addListener(() => {
        if (chrome.sidePanel?.setPanelBehavior) {
            chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
        }
        chrome.tabs.query({ url: ["https://school.mos.ru/*"] }, (tabs) => {
            if (chrome.runtime.lastError || !Array.isArray(tabs)) return;
            for (const tab of tabs) {
                if (tab?.id) {
                    injectContentScripts(tab.id).catch(() => {});
                }
            }
        });
    });
}

function getActiveTabQuery(windowId) {
    return windowId !== undefined && windowId !== null
        ? { active: true, windowId }
        : { active: true, currentWindow: true };
}

async function findSchoolMosTab(preferredWindowId = null) {
    const tabs = await chrome.tabs.query({ url: ["https://school.mos.ru/*"] });
    if (!Array.isArray(tabs) || tabs.length === 0) return null;

    if (preferredWindowId !== undefined && preferredWindowId !== null) {
        const activeInWin = tabs.find(t => t.windowId === preferredWindowId && t.active);
        if (activeInWin) return activeInWin;
        const anyInWin = tabs.find(t => t.windowId === preferredWindowId);
        if (anyInWin) return anyInWin;
    }

    return tabs.find(t => t.active) || tabs[0];
}

async function broadcastSchoolMosAvailability(preferredWindowId = null) {
    const meshTab = await findSchoolMosTab(preferredWindowId);
    const url = meshTab?.url || "";
    const isSchoolMos = Boolean(meshTab);
    chrome.runtime.sendMessage({
        target: "sidepanel",
        type: "context_changed",
        url,
        isSchoolMos,
        isJournal: isSchoolMos
    }).catch(() => {});
}

chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
    untrackPendingCloseTab(tabId).catch(() => {});
    chrome.tabs.get(tabId, (tab) => {
        if (!chrome.runtime.lastError && tab) {
            lastTabUrlMap.set(tabId, tab.url || "");
        }
        broadcastSchoolMosAvailability(windowId).catch(() => {});
    });
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    const nextUrl = changeInfo.url || tab?.url || "";
    const prevUrl = lastTabUrlMap.get(tabId);
    if (changeInfo.url || (prevUrl !== undefined && prevUrl !== nextUrl)) {
        lastTabUrlMap.set(tabId, nextUrl);
        broadcastSchoolMosAvailability(tab?.windowId).catch(() => {});
    }
});

chrome.tabs.onRemoved.addListener((tabId) => {
    untrackPendingCloseTab(tabId).catch(() => {});
    lastTabUrlMap.delete(tabId);
    broadcastSchoolMosAvailability().catch(() => {});
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    const action = msg?.action;

    if (action === "smart_pick:lesson" || msg?.type === "PICK_SCENARIO_FOR_LESSON") {
        (async () => {
            try {
                const payload = msg.payload || msg;
                const result = await pickScenarioForLesson(payload);
                sendResponse?.({ ok: true, result });
            } catch (err) {
                sendResponse?.({ ok: false, error: err?.message || String(err) });
            }
        })();
        return true;
    }

    if (action && action.startsWith("lessons_run:")) {
        (async () => {
            if (action === "lessons_run:start") {
                await withRunStateLock(async () => {
                    const existing = await readActiveLessonsRunState();
                    if (isRunStateActive(existing)) {
                        sendResponse?.({
                            ok: false,
                            code: "RUN_ALREADY_ACTIVE",
                            error: "Запуск уроков уже активен. Сначала остановите текущий проход.",
                            activeRunId: existing.runId || null,
                            revision: Number(existing.revision) || 0
                        });
                        return;
                    }

                    const queue = Array.isArray(msg.queue) ? msg.queue : [];
                    if (!queue.length) {
                        sendResponse?.({ ok: false, error: "Очередь уроков пуста" });
                        return;
                    }

                    const now = Date.now();
                    const runId = generateRunId(now);
                    let startIdx = -1;
                    let lastOpenError = "NO_LAUNCH_URL";

                    for (let i = 0; i < queue.length; i++) {
                        const openRes = await openLessonTab(queue[i]?.launchUrl, {
                            active: false,
                            holdMs: LESSON_BG_TAB_HOLD_MS,
                            runId,
                            lessonId: queue[i]?.id ?? null
                        });
                        if (openRes.ok) {
                            startIdx = i;
                            break;
                        }
                        queue[i].openFailed = true;
                        queue[i].errorReason = openRes.error;
                        lastOpenError = openRes.error;
                    }

                    if (startIdx < 0) {
                        const failedState = {
                            runId,
                            revision: 1,
                            createdAt: now,
                            updatedAt: now,
                            status: "failed",
                            queue
                        };
                        const reportId = await saveLessonsReport(failedState, {
                            completedCount: 0,
                            stopped: false,
                            finalized: true
                        });
                        broadcastLessonsPanelUpdate({
                            type: "error",
                            title: "Ошибка запуска урока",
                            summary: `Не удалось открыть ни один сценарий (${lastOpenError}).`,
                            isError: true,
                            reportId
                        });
                        sendResponse?.({
                            ok: false,
                            code: "OPEN_TAB_FAILED",
                            error: lastOpenError,
                            reportId
                        });
                        return;
                    }

                    const state = {
                        runId,
                        revision: 1,
                        createdAt: now,
                        updatedAt: now,
                        status: "running",
                        paused: false,
                        completedCount: 0,
                        currentIndex: startIdx,
                        durationSec: LESSON_TIMER_SECONDS,
                        remainingSec: LESSON_TIMER_SECONDS,
                        lessonStartedAt: now,
                        lessonEndsAt: now + LESSON_TIMER_SECONDS * 1000,
                        bgTabOpenedForIndex: startIdx,
                        allRemaining: Boolean(msg.allRemaining),
                        autoAttach: Boolean(msg.autoAttach),
                        queue
                    };
                    await writeLessonsRunState(state);
                    await ensureLessonsLoopRunning();

                    const snap = buildLessonsSnapshot(state, now);
                    broadcastLessonsPanelUpdate({
                        type: "progress",
                        className: snap.state.classLabel,
                        studentName: "Урок был начат",
                        counterText: snap.state.counterText,
                        percent: 2
                    });
                    sendResponse?.({ ok: true, ...snap });
                });
                return;
            }

            if (action === "lessons_run:state") {
                await withRunStateLock(async () => {
                    const state = await readActiveLessonsRunState();
                    if (state && state.status === "running") {
                        await ensureLessonsLoopRunning();
                        await tickLessonsRunUnlocked({ allowBgTab: false });
                        const fresh = await readActiveLessonsRunState();
                        sendResponse?.({ ok: true, ...buildLessonsSnapshot(fresh) });
                        return;
                    }
                    sendResponse?.({ ok: true, ...buildLessonsSnapshot(state) });
                });
                return;
            }

            if (action === "lessons_run:pause") {
                await withRunStateLock(async () => {
                    const state = await readActiveLessonsRunState();
                    if (!state || state.status !== "running") {
                        sendResponse?.({ ok: false });
                        return;
                    }
                    const now = Date.now();
                    const rem = computeRemainingSeconds(state, now);
                    const next = {
                        ...state,
                        revision: nextRevision(state),
                        updatedAt: now,
                        paused: true,
                        remainingSec: rem,
                        lessonEndsAt: null
                    };
                    await writeLessonsRunState(next);
                    const snap = buildLessonsSnapshot(next, now);
                    broadcastLessonsPanelUpdate({
                        type: "paused",
                        isPaused: true,
                        className: snap.state.classLabel,
                        studentName: "На паузе · урок начат",
                        counterText: snap.state.counterText,
                        percent: snap.state.percent
                    });
                    sendResponse?.({ ok: true, ...snap });
                });
                return;
            }

            if (action === "lessons_run:resume") {
                await withRunStateLock(async () => {
                    const state = await readActiveLessonsRunState();
                    if (!state || state.status !== "running") {
                        sendResponse?.({ ok: false });
                        return;
                    }
                    const durationSec = Number(state.durationSec) || LESSON_TIMER_SECONDS;
                    const rem = Math.max(0, Math.min(durationSec, Number(state.remainingSec) ?? durationSec));
                    const now = Date.now();
                    const next = {
                        ...state,
                        revision: nextRevision(state),
                        updatedAt: now,
                        paused: false,
                        remainingSec: rem,
                        lessonStartedAt: now - (durationSec - rem) * 1000,
                        lessonEndsAt: now + rem * 1000
                    };
                    await writeLessonsRunState(next);
                    await ensureLessonsLoopRunning();
                    const snap = buildLessonsSnapshot(next, now);
                    broadcastLessonsPanelUpdate({
                        type: "paused",
                        isPaused: false,
                        className: snap.state.classLabel,
                        studentName: "Урок был начат",
                        counterText: snap.state.counterText,
                        percent: snap.state.percent
                    });
                    sendResponse?.({ ok: true, ...snap });
                });
                return;
            }

            if (action === "lessons_run:stop") {
                await withRunStateLock(async () => {
                    const state = await readActiveLessonsRunState();
                    const completed = Number(state?.completedCount) || 0;
                    const total = Array.isArray(state?.queue) ? state.queue.length : 0;
                    const reportId = state
                        ? await saveLessonsReport(
                            { ...state, revision: nextRevision(state), updatedAt: Date.now() },
                            { completedCount: completed, stopped: true, finalized: true }
                        )
                        : null;
                    if (state?.runId) {
                        await cleanupDueBackgroundTabs({ forceRunId: state.runId }).catch(() => {});
                    }
                    await writeLessonsRunState(null);
                    stopLessonsLoopIfIdle(false);
                    broadcastLessonsPanelUpdate({
                        type: "finish",
                        title: "Остановлено пользователем",
                        summary: `Завершено уроков: ${completed} из ${total}`,
                        isError: false,
                        isStopped: true,
                        reportId
                    });
                    sendResponse?.({ ok: true, reportId });
                });
                return;
            }

            if (action === "lessons_run:open_screen") {
                const url = await withRunStateLock(async () => {
                    const state = await readActiveLessonsRunState();
                    const queue = Array.isArray(state?.queue) ? state.queue : [];
                    const idx = Math.max(0, Math.min(queue.length - 1, Number(state?.currentIndex) || 0));
                    return msg.url || queue[idx]?.launchUrl || "";
                });
                if (!url) {
                    sendResponse?.({ ok: false, error: "Нет ссылки для открытия на экране" });
                    return;
                }
                const openRes = await openLessonTab(url, { active: true, holdMs: 0 });
                sendResponse?.(openRes.ok ? { ok: true, tabId: openRes.tabId } : { ok: false, error: openRes.error });
            }
        })();
        return true;
    }

    if (action === "open_url" && msg.url) {
        (async () => {
            const isSchoolMos = /^https:\/\/school\.mos\.ru(\/|$)/.test(msg.url);
            const queryPatterns = isSchoolMos ? ["https://school.mos.ru/*"] : [msg.url];

            const tabs = await chrome.tabs.query({ url: queryPatterns });
            if (tabs && tabs.length > 0) {
                const targetTab = tabs.find(t => t.active) || tabs[0];
                await chrome.tabs.update(targetTab.id, { active: true });
                if (targetTab.windowId !== undefined) {
                    await chrome.windows.update(targetTab.windowId, { focused: true });
                }
                return;
            }

            await chrome.tabs.create({ url: msg.url, active: true });
        })();
        return;
    }

    if (action === "reload_active_tab") {
        (async () => {
            const meshTab = await findSchoolMosTab(msg.windowId);
            if (meshTab?.id) {
                chrome.tabs.reload(meshTab.id);
                return;
            }
            const tabs = await chrome.tabs.query(getActiveTabQuery(msg.windowId));
            if (tabs?.[0]?.id) chrome.tabs.reload(tabs[0].id);
        })();
        return;
    }

    if (action === "navigate_active_tab" && msg.url) {
        chrome.tabs.query(getActiveTabQuery(msg.windowId), (tabs) => {
            const tab = tabs?.[0];
            if (tab?.id) {
                chrome.tabs.update(tab.id, { url: msg.url }, () => {
                    sendResponse?.({ ok: !chrome.runtime.lastError });
                });
            } else {
                sendResponse?.({ ok: false });
            }
        });
        return true;
    }

    if (msg?.target === "content") {
        (async () => {
            const tab = await findSchoolMosTab(msg.windowId);
            if (!tab?.id) {
                sendResponse?.({
                    ok: false,
                    isSchoolMos: false,
                    isClassJournal: false,
                    url: "",
                    error: "Откройте страницу school.mos.ru"
                });
                return;
            }
            const tabUrl = tab.url || "";

            const payload = msg.payload || msg;
            let attempt = await sendMessageToTabOnce(tab.id, payload);

            if (!attempt.ok) {
                const injected = await injectContentScripts(tab.id);
                if (injected) {
                    attempt = await sendMessageToTabOnce(tab.id, payload);
                }
            }

            if (!attempt.ok) {
                sendResponse?.({
                    ok: false,
                    isSchoolMos: true,
                    isClassJournal: false,
                    url: tabUrl,
                    error: "Нет связи со страницей МЭШ"
                });
                return;
            }

            sendResponse?.({
                ...(attempt.res || {}),
                url: (attempt.res && attempt.res.url) || tabUrl
            });
        })();
        return true;
    }

    if (msg?.target === "sidepanel") {
        chrome.runtime.sendMessage({
            ...msg,
            windowId: msg.windowId ?? sender?.tab?.windowId
        }).catch(() => {});
    }
});