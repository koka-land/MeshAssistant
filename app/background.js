const LESSONS_RUN_STORAGE_KEY = "meshLessonsRunState";
const LESSONS_RUN_ALARM_NAME = "meshLessonsRunTick";
const LESSON_TIMER_SECONDS = 10 * 60; // 10 минут
const LESSON_REDIRECT_WAIT_MS = 25000; // до 25 сек на SSO-редирект school.mos.ru -> uchebnik.mos.ru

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
const lastTabUrlMap = new Map();

function formatLessonsCountdown(sec) {
    const safe = Math.max(0, Math.floor(sec));
    const hh = Math.floor(safe / 3600);
    const mm = Math.floor((safe % 3600) / 60);
    const ss = safe % 60;
    if (hh > 0) {
        return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
    }
    return `${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
}

function getLessonStartTimestamp(lesson, now = Date.now()) {
    if (Number.isFinite(lesson?.startMin)) {
        const dayStart = new Date(now);
        dayStart.setHours(0, 0, 0, 0);
        return dayStart.getTime() + lesson.startMin * 60 * 1000;
    }
    return now;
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
    if (!state || state.phase === "launching") return durationSec;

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
    const isWaiting = state.phase === "waiting" && Number(state.waitUntil) > now;

    if (isWaiting) {
        const waitSec = Math.max(0, Math.ceil((Number(state.waitUntil) - now) / 1000));
        const startLabel = current?.startTime || "";
        return {
            active: state.status === "running",
            state: {
                ...state,
                currentIndex: idx,
                total,
                remainingSec: durationSec,
                counterText: `До начала: ${formatLessonsCountdown(waitSec)}`,
                percent: 0,
                classLabel: current ? `${current.displayTitle} (${idx + 1}/${total})` : "",
                stageLabel: state.paused
                    ? `На паузе · ожидание ${startLabel}`.trim()
                    : (startLabel ? `Ожидание начала в ${startLabel}` : "Ожидание начала урока")
            }
        };
    }

    if (state.phase === "launching") {
        return {
            active: state.status === "running",
            state: {
                ...state,
                currentIndex: idx,
                total,
                remainingSec: durationSec,
                counterText: "Подготовка...",
                percent: 0,
                classLabel: current ? `${current.displayTitle} (${idx + 1}/${total})` : "",
                stageLabel: "Открытие сценария в МЭШ..."
            }
        };
    }

    const remainingSec = computeRemainingSeconds(state, now);
    const elapsed = Math.max(0, durationSec - remainingSec);
    const percent = current
        ? (remainingSec === 0 ? 100 : Math.min(99, Math.round((elapsed / durationSec) * 100)))
        : 0;

    return {
        active: state.status === "running",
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

function waitForTabUrlMatch(tabId, pattern, timeoutMs = LESSON_REDIRECT_WAIT_MS) {
    return new Promise((resolve) => {
        if (!tabId) {
            resolve(null);
            return;
        }
        const deadline = Date.now() + timeoutMs;
        const timer = setInterval(() => {
            chrome.tabs.get(tabId, (tab) => {
                if (chrome.runtime.lastError || !tab) {
                    clearInterval(timer);
                    resolve(null);
                    return;
                }
                const currentUrl = tab.url || "";
                if (pattern.test(currentUrl) || Date.now() >= deadline) {
                    clearInterval(timer);
                    resolve(tab);
                }
            });
        }, 500);
    });
}

async function openLessonTab(url, { active = false, waitForRedirect = true } = {}) {
    if (!url) return null;
    const tab = await new Promise((resolve) => {
        chrome.tabs.create({ url, active: Boolean(active) }, (created) => {
            if (chrome.runtime.lastError || !created?.id) {
                resolve(null);
                return;
            }
            resolve(created);
        });
    });

    if (!tab?.id) return null;

    if (waitForRedirect) {
        await waitForTabUrlMatch(tab.id, /uchebnik\.mos\.ru/, LESSON_REDIRECT_WAIT_MS);
    }

    return tab.id;
}

async function closeActiveLessonTab(state, { force = false } = {}) {
    const tabId = state?.activeTabId;
    if (!tabId) return;
    if (!force && state?.keepTabOpen) return;
    await new Promise((resolve) => {
        chrome.tabs.remove(tabId, () => {
            void chrome.runtime.lastError;
            resolve();
        });
    });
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

async function ensureLessonsLoopRunning(wakeAt = null) {
    if (!lessonsRunIntervalId) {
        lessonsRunIntervalId = setInterval(() => {
            tickLessonsRun().catch(() => {});
        }, 1000);
    }
    const alarmInfo = { periodInMinutes: 1 };
    if (Number.isFinite(wakeAt) && wakeAt > Date.now()) {
        alarmInfo.when = wakeAt;
    }
    createLessonsAlarmSafe(LESSONS_RUN_ALARM_NAME, alarmInfo);
}

function formatLessonsMiniReport(queue = []) {
    if (!Array.isArray(queue) || !queue.length) return "";
    return queue.map((item) => {
        const timePart = item.startTime ? `${item.startTime} · ` : "";
        const titlePart = item.displayTitle || `${item.className || ""} · ${item.subjectName || ""}`.trim();
        const statusPart = item.runStatus || "пропущен";
        return `${timePart}${titlePart} — ${statusPart}`;
    }).join("\n");
}

async function saveLessonsReportToHistory(state, { stopped = false, completedCount = 0 } = {}) {
    try {
        const queue = Array.isArray(state?.queue) ? state.queue : [];
        if (!queue.length) return null;
        const miniReport = formatLessonsMiniReport(queue);
        const headline = stopped
            ? `Остановлено (${completedCount}/${queue.length})`
            : `Завершено уроков: ${completedCount} из ${queue.length}`;
        const summary = miniReport ? `${headline}\n${miniReport}` : headline;

        const { reportHistory = [] } = await chrome.storage.local.get("reportHistory");
        const list = Array.isArray(reportHistory) ? reportHistory : [];
        const entry = {
            id: `lessons_${Date.now()}`,
            assistantId: "lessons",
            createdAt: Date.now(),
            title: "Отчёт: Запуск уроков",
            summary,
            lessons: queue.map((item) => ({
                id: item.id ?? null,
                startTime: item.startTime || "",
                endTime: item.endTime || "",
                displayTitle: item.displayTitle || "",
                className: item.className || "",
                subjectName: item.subjectName || "",
                status: item.runStatus || "пропущен",
                scenarioAdded: Boolean(item.scenarioAdded)
            })),
            summaryStats: {
                total: queue.length,
                completed: completedCount,
                stopped: Boolean(stopped)
            }
        };
        await chrome.storage.local.set({ reportHistory: [entry, ...list].slice(0, 9) });
        return entry.id;
    } catch {
        return null;
    }
}

function markQueueItemStatus(queue = [], idx = 0, status = "проведен", extra = {}) {
    return queue.map((item, i) => (i === idx ? { ...item, runStatus: status, ...extra } : item));
}

async function finishEntireRun(completedCount, state = null) {
    let reportId = null;
    if (state) {
        await closeActiveLessonTab(state);
        reportId = await saveLessonsReportToHistory(state, { stopped: false, completedCount });
    }
    const miniReport = formatLessonsMiniReport(state?.queue || []);
    const headline = completedCount > 1
        ? `Все выбранные уроки (${completedCount}) успешно завершены.`
        : "Урок был начат и завершён по 10-минутному таймеру.";
    await writeLessonsRunState(null);
    stopLessonsLoopIfIdle(false);
    broadcastLessonsPanelUpdate({
        type: "finish",
        title: "Урок был завершён",
        summary: miniReport ? `${headline}\n${miniReport}` : headline,
        reportId,
        isError: false
    });
}

async function activateCurrentLesson(state, now = Date.now(), { allowBgTab = true } = {}) {
    const queue = Array.isArray(state.queue) ? state.queue : [];
    const idx = Math.max(0, Math.min(queue.length - 1, Number(state.currentIndex) || 0));
    const currentLesson = queue[idx];
    const durationSec = Number(state.durationSec) || LESSON_TIMER_SECONDS;
    const scenarioAdded = Boolean(currentLesson?.scenarioAdded || (currentLesson?.autoAttached && state.autoAttach));
    const updatedQueue = markQueueItemStatus(
        queue,
        idx,
        scenarioAdded ? "проведен и добавлен сценарий" : "проведен",
        { scenarioAdded }
    );

    if (state.activeTabId) {
        await closeActiveLessonTab(state);
    }

    const shouldOpenTab = Boolean(allowBgTab && currentLesson?.launchUrl && state.bgTabOpenedForIndex !== idx);

    const launchingState = {
        ...state,
        queue: updatedQueue,
        phase: shouldOpenTab ? "launching" : "active",
        waitUntil: null,
        paused: false,
        activeTabId: null,
        keepTabOpen: false,
        bgTabOpenedForIndex: shouldOpenTab ? idx : state.bgTabOpenedForIndex,
        remainingSec: durationSec,
        lessonStartedAt: shouldOpenTab ? null : now,
        lessonEndsAt: shouldOpenTab ? null : now + durationSec * 1000
    };
    await writeLessonsRunState(launchingState);
    await ensureLessonsLoopRunning();

    if (shouldOpenTab) {
        const launchSnap = buildLessonsSnapshot(launchingState, now);
        broadcastLessonsPanelUpdate({
            type: "progress",
            className: launchSnap.state.classLabel,
            studentName: launchSnap.state.stageLabel,
            counterText: launchSnap.state.counterText,
            percent: 0
        });

        const tabId = await openLessonTab(currentLesson.launchUrl, {
            active: false,
            waitForRedirect: true
        });

        const latest = await readLessonsRunState();
        if (!latest || latest.status !== "running" || Number(latest.currentIndex) !== idx) {
            if (tabId) {
                await closeActiveLessonTab({ activeTabId: tabId });
            }
            return null;
        }

        const startedAt = Date.now();
        const activeState = {
            ...latest,
            phase: "active",
            activeTabId: tabId,
            lessonStartedAt: startedAt,
            lessonEndsAt: startedAt + durationSec * 1000
        };
        await writeLessonsRunState(activeState);
        return activeState;
    }

    return launchingState;
}

async function advanceLessonsQueue(state, now = Date.now(), { allowBgTab = true } = {}) {
    const queue = Array.isArray(state.queue) ? state.queue : [];
    const durationSec = Number(state.durationSec) || LESSON_TIMER_SECONDS;
    const nextIdx = (Number(state.currentIndex) || 0) + 1;
    const completedCount = (Number(state.completedCount) || 0) + 1;

    if (nextIdx >= queue.length) {
        await finishEntireRun(completedCount, state);
        return null;
    }

    if (state.activeTabId) {
        await closeActiveLessonTab(state);
    }

    const nextLesson = queue[nextIdx];
    const startAt = getLessonStartTimestamp(nextLesson, now);

    if (startAt > now) {
        const waitingState = {
            ...state,
            currentIndex: nextIdx,
            completedCount,
            phase: "waiting",
            waitUntil: startAt,
            activeTabId: null,
            keepTabOpen: false,
            paused: false,
            remainingSec: durationSec,
            lessonStartedAt: null,
            lessonEndsAt: null
        };
        await writeLessonsRunState(waitingState);
        await ensureLessonsLoopRunning(startAt);

        const snap = buildLessonsSnapshot(waitingState, now);
        broadcastLessonsPanelUpdate({
            type: "progress",
            className: snap.state.classLabel,
            studentName: snap.state.stageLabel,
            counterText: snap.state.counterText,
            percent: snap.state.percent
        });
        return waitingState;
    }

    const activeState = await activateCurrentLesson({
        ...state,
        activeTabId: null,
        currentIndex: nextIdx,
        completedCount
    }, now, { allowBgTab });

    if (!activeState) return null;

    const snap = buildLessonsSnapshot(activeState, Date.now());
    broadcastLessonsPanelUpdate({
        type: "progress",
        className: snap.state.classLabel,
        studentName: snap.state.stageLabel,
        counterText: snap.state.counterText,
        percent: snap.state.percent
    });
    return activeState;
}

async function tickLessonsRun({ allowBgTab = true } = {}) {
    if (lessonsRunTickBusy) return;
    lessonsRunTickBusy = true;
    try {
        let state = await readLessonsRunState();
        if (!state || state.status !== "running") {
            stopLessonsLoopIfIdle(false);
            return;
        }

        if (state.phase === "launching") {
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

        if (state.phase === "waiting") {
            if (now >= Number(state.waitUntil || 0)) {
                state = await activateCurrentLesson(state, now, { allowBgTab });
                if (!state) return;
            } else {
                broadcastLessonsPanelUpdate({
                    type: "progress",
                    className: snap.state.classLabel,
                    studentName: snap.state.stageLabel,
                    counterText: snap.state.counterText,
                    percent: snap.state.percent
                });
                return;
            }
        }

        while (state && state.status === "running" && state.phase === "active" && computeRemainingSeconds(state, Date.now()) <= 0) {
            state = await advanceLessonsQueue(state, Date.now(), { allowBgTab });
            if (!state) return;
        }

        snap = buildLessonsSnapshot(state, Date.now());
        broadcastLessonsPanelUpdate({
            type: "progress",
            className: snap.state.classLabel,
            studentName: snap.state.stageLabel,
            counterText: snap.state.counterText,
            percent: snap.state.percent
        });
    } finally {
        lessonsRunTickBusy = false;
    }
}

readLessonsRunState().then((state) => {
    if (state && state.status === "running") {
        ensureLessonsLoopRunning();
        tickLessonsRun({ allowBgTab: false }).catch(() => {});
    }
}).catch(() => {});

if (typeof chrome !== "undefined" && chrome.alarms && chrome.alarms.onAlarm && typeof chrome.alarms.onAlarm.addListener === "function") {
    chrome.alarms.onAlarm.addListener((alarm) => {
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
    chrome.tabs.get(tabId, (tab) => {
        if (!chrome.runtime.lastError && tab) {
            lastTabUrlMap.set(tabId, tab.url || "");
        }
        readLessonsRunState().then((state) => {
            if (state && state.activeTabId === tabId && !state.keepTabOpen) {
                writeLessonsRunState({ ...state, keepTabOpen: true }).catch(() => {});
            }
        }).catch(() => {});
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
    lastTabUrlMap.delete(tabId);
    readLessonsRunState().then((state) => {
        if (state && state.activeTabId === tabId) {
            writeLessonsRunState({ ...state, activeTabId: null, keepTabOpen: false }).catch(() => {});
        }
    }).catch(() => {});
    broadcastSchoolMosAvailability().catch(() => {});
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    const action = msg?.action;

    if (action && action.startsWith("lessons_run:")) {
        (async () => {
            if (action === "lessons_run:start") {
                const queue = Array.isArray(msg.queue) ? msg.queue : [];
                if (!queue.length) {
                    sendResponse?.({ ok: false, error: "Очередь уроков пуста" });
                    return;
                }
                const prevState = await readLessonsRunState();
                if (prevState?.activeTabId) {
                    await closeActiveLessonTab(prevState);
                }

                const now = Date.now();
                const first = queue[0];
                const startAt = getLessonStartTimestamp(first, now);
                const shouldWait = startAt > now;

                const preparedQueue = queue.map((item, i) => {
                    const scenarioAdded = Boolean(item?.scenarioAdded || (item?.autoAttached && msg.autoAttach));
                    if (i === 0 && !shouldWait) {
                        return {
                            ...item,
                            scenarioAdded,
                            runStatus: scenarioAdded ? "проведен и добавлен сценарий" : "проведен"
                        };
                    }
                    return {
                        ...item,
                        scenarioAdded,
                        runStatus: item?.runStatus || "пропущен"
                    };
                });

                const initialState = {
                    status: "running",
                    phase: shouldWait ? "waiting" : "active",
                    waitUntil: shouldWait ? startAt : null,
                    paused: false,
                    activeTabId: null,
                    keepTabOpen: false,
                    completedCount: 0,
                    currentIndex: 0,
                    durationSec: LESSON_TIMER_SECONDS,
                    remainingSec: LESSON_TIMER_SECONDS,
                    lessonStartedAt: null,
                    lessonEndsAt: null,
                    bgTabOpenedForIndex: -1,
                    allRemaining: Boolean(msg.allRemaining),
                    autoAttach: Boolean(msg.autoAttach),
                    queue: preparedQueue
                };

                let finalState = initialState;
                if (shouldWait) {
                    await writeLessonsRunState(initialState);
                    await ensureLessonsLoopRunning(startAt);
                } else {
                    finalState = (await activateCurrentLesson(initialState, now, { allowBgTab: true })) || initialState;
                }

                const snap = buildLessonsSnapshot(finalState, Date.now());
                broadcastLessonsPanelUpdate({
                    type: "progress",
                    className: snap.state.classLabel,
                    studentName: snap.state.stageLabel,
                    counterText: snap.state.counterText,
                    percent: shouldWait ? 0 : Math.max(1, snap.state.percent)
                });
                sendResponse?.({ ok: true, ...snap });
                return;
            }

            if (action === "lessons_run:state") {
                const state = await readLessonsRunState();
                if (state && state.status === "running") {
                    await ensureLessonsLoopRunning();
                    await tickLessonsRun({ allowBgTab: false });
                    const fresh = await readLessonsRunState();
                    sendResponse?.({ ok: true, ...buildLessonsSnapshot(fresh) });
                    return;
                }
                sendResponse?.({ ok: true, ...buildLessonsSnapshot(state) });
                return;
            }

            if (action === "lessons_run:pause") {
                const state = await readLessonsRunState();
                if (!state || state.status !== "running") {
                    sendResponse?.({ ok: false });
                    return;
                }
                const rem = computeRemainingSeconds(state);
                const next = {
                    ...state,
                    paused: true,
                    remainingSec: rem,
                    lessonEndsAt: null
                };
                await writeLessonsRunState(next);
                const snap = buildLessonsSnapshot(next);
                broadcastLessonsPanelUpdate({
                    type: "paused",
                    isPaused: true,
                    className: snap.state.classLabel,
                    studentName: "На паузе · урок начат",
                    counterText: snap.state.counterText,
                    percent: snap.state.percent
                });
                sendResponse?.({ ok: true, ...snap });
                return;
            }

            if (action === "lessons_run:resume") {
                const state = await readLessonsRunState();
                if (!state || state.status !== "running") {
                    sendResponse?.({ ok: false });
                    return;
                }
                const now = Date.now();
                if (state.phase === "waiting") {
                    const next = { ...state, paused: false };
                    await writeLessonsRunState(next);
                    await ensureLessonsLoopRunning(next.waitUntil);
                    const snap = buildLessonsSnapshot(next, now);
                    broadcastLessonsPanelUpdate({
                        type: "paused",
                        isPaused: false,
                        className: snap.state.classLabel,
                        studentName: snap.state.stageLabel,
                        counterText: snap.state.counterText,
                        percent: snap.state.percent
                    });
                    sendResponse?.({ ok: true, ...snap });
                    return;
                }
                const durationSec = Number(state.durationSec) || LESSON_TIMER_SECONDS;
                const rem = Math.max(0, Math.min(durationSec, Number(state.remainingSec) ?? durationSec));
                const next = {
                    ...state,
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
                    studentName: snap.state.stageLabel,
                    counterText: snap.state.counterText,
                    percent: snap.state.percent
                });
                sendResponse?.({ ok: true, ...snap });
                return;
            }

            if (action === "lessons_run:stop") {
                const state = await readLessonsRunState();
                const completed = Number(state?.completedCount) || 0;
                const total = Array.isArray(state?.queue) ? state.queue.length : 0;
                if (state) {
                    await closeActiveLessonTab(state);
                    await saveLessonsReportToHistory(state, { stopped: true, completedCount: completed });
                }
                const miniReport = formatLessonsMiniReport(state?.queue || []);
                const headline = `Завершено уроков: ${completed} из ${total}`;
                await writeLessonsRunState(null);
                stopLessonsLoopIfIdle(false);
                broadcastLessonsPanelUpdate({
                    type: "finish",
                    title: "Остановлено пользователем",
                    summary: miniReport ? `${headline}\n${miniReport}` : headline,
                    isError: false,
                    isStopped: true
                });
                sendResponse?.({ ok: true });
                return;
            }

            if (action === "lessons_run:open_screen") {
                const state = await readLessonsRunState();
                const queue = Array.isArray(state?.queue) ? state.queue : [];
                const idx = Math.max(0, Math.min(queue.length - 1, Number(state?.currentIndex) || 0));

                if (state?.activeTabId) {
                    const existingTab = await new Promise((resolve) => {
                        chrome.tabs.get(state.activeTabId, (tab) => {
                            if (chrome.runtime.lastError || !tab?.id) {
                                resolve(null);
                                return;
                            }
                            resolve(tab);
                        });
                    });
                    if (existingTab?.id) {
                        if (state && !state.keepTabOpen) {
                            await writeLessonsRunState({ ...state, keepTabOpen: true });
                        }
                        await chrome.tabs.update(existingTab.id, { active: true });
                        if (existingTab.windowId !== undefined) {
                            await chrome.windows.update(existingTab.windowId, { focused: true });
                        }
                        sendResponse?.({ ok: true });
                        return;
                    }
                }

                const url = msg.url || queue[idx]?.launchUrl || "";
                if (!url) {
                    sendResponse?.({ ok: false, error: "Нет ссылки для открытия на экране" });
                    return;
                }
                const openedTabId = await openLessonTab(url, { active: true, waitForRedirect: false });
                if (state && openedTabId) {
                    await writeLessonsRunState({ ...state, activeTabId: openedTabId, keepTabOpen: true });
                }
                sendResponse?.({ ok: true });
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