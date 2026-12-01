const LESSONS_RUN_STORAGE_KEY = "meshLessonsRunState";
const LESSONS_RUN_ALARM_NAME = "meshLessonsRunTick";
const LESSON_TIMER_SECONDS = 10 * 60; // 10 минут
const LESSON_BG_TAB_HOLD_MS = 15000; // 15 сек в фоне, чтобы плеер успел зафиксировать старт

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

async function openLessonTab(url, { active = false, holdMs = LESSON_BG_TAB_HOLD_MS } = {}) {
    return new Promise((resolve) => {
        if (!url) {
            resolve(null);
            return;
        }
        chrome.tabs.create({ url, active: Boolean(active) }, (tab) => {
            if (chrome.runtime.lastError || !tab?.id) {
                resolve(null);
                return;
            }
            const tabId = tab.id;
            if (!active && holdMs > 0) {
                setTimeout(() => {
                    chrome.tabs.remove(tabId, () => void chrome.runtime.lastError);
                }, holdMs);
            }
            resolve(tabId);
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

async function ensureLessonsLoopRunning() {
    if (!lessonsRunIntervalId) {
        lessonsRunIntervalId = setInterval(() => {
            tickLessonsRun().catch(() => {});
        }, 1000);
    }
    createLessonsAlarmSafe(LESSONS_RUN_ALARM_NAME, { periodInMinutes: 1 });
}

async function finishEntireRun(completedCount) {
    await writeLessonsRunState(null);
    stopLessonsLoopIfIdle(false);
    broadcastLessonsPanelUpdate({
        type: "finish",
        title: "Урок был завершён",
        summary: completedCount > 1
            ? `Все выбранные уроки (${completedCount}) успешно завершены.`
            : "Урок был начат и завершён по 10-минутному таймеру.",
        isError: false
    });
}

async function advanceLessonsQueue(state, now = Date.now(), { allowBgTab = true } = {}) {
    const queue = Array.isArray(state.queue) ? state.queue : [];
    const durationSec = Number(state.durationSec) || LESSON_TIMER_SECONDS;
    let nextIdx = (Number(state.currentIndex) || 0) + 1;
    let completedCount = (Number(state.completedCount) || 0) + 1;

    while (nextIdx < queue.length) {
        const slotEndAt = Number(state.lessonEndsAt || now) + (nextIdx - (Number(state.currentIndex) || 0)) * durationSec * 1000;
        if (now >= slotEndAt) {
            nextIdx += 1;
            completedCount += 1;
        } else {
            break;
        }
    }

    if (nextIdx >= queue.length) {
        await finishEntireRun(completedCount);
        return null;
    }

    const slotStartAt = (Number(state.lessonEndsAt) || now) + (nextIdx - (Number(state.currentIndex) || 0) - 1) * durationSec * 1000;
    const effectiveStart = Math.min(now, slotStartAt);
    const effectiveEnd = effectiveStart + durationSec * 1000;
    const nextLesson = queue[nextIdx];

    const nextState = {
        ...state,
        currentIndex: nextIdx,
        completedCount,
        paused: false,
        remainingSec: Math.max(0, Math.ceil((effectiveEnd - now) / 1000)),
        lessonStartedAt: effectiveStart,
        lessonEndsAt: effectiveEnd
    };
    await writeLessonsRunState(nextState);

    if (allowBgTab && nextLesson?.launchUrl && nextState.bgTabOpenedForIndex !== nextIdx) {
        nextState.bgTabOpenedForIndex = nextIdx;
        await writeLessonsRunState(nextState);
        await openLessonTab(nextLesson.launchUrl, {
            active: false,
            holdMs: LESSON_BG_TAB_HOLD_MS
        });
    }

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

async function tickLessonsRun({ allowBgTab = true } = {}) {
    if (lessonsRunTickBusy) return;
    lessonsRunTickBusy = true;
    try {
        let state = await readLessonsRunState();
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
                const now = Date.now();
                const first = queue[0];
                const state = {
                    status: "running",
                    paused: false,
                    completedCount: 0,
                    currentIndex: 0,
                    durationSec: LESSON_TIMER_SECONDS,
                    remainingSec: LESSON_TIMER_SECONDS,
                    lessonStartedAt: now,
                    lessonEndsAt: now + LESSON_TIMER_SECONDS * 1000,
                    bgTabOpenedForIndex: 0,
                    allRemaining: Boolean(msg.allRemaining),
                    autoAttach: Boolean(msg.autoAttach),
                    queue
                };
                await writeLessonsRunState(state);
                await ensureLessonsLoopRunning();

                if (first?.launchUrl) {
                    await openLessonTab(first.launchUrl, {
                        active: false,
                        holdMs: LESSON_BG_TAB_HOLD_MS
                    });
                }

                const snap = buildLessonsSnapshot(state, now);
                broadcastLessonsPanelUpdate({
                    type: "progress",
                    className: snap.state.classLabel,
                    studentName: "Урок был начат",
                    counterText: snap.state.counterText,
                    percent: 2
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
                const durationSec = Number(state.durationSec) || LESSON_TIMER_SECONDS;
                const rem = Math.max(0, Math.min(durationSec, Number(state.remainingSec) ?? durationSec));
                const now = Date.now();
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
                    studentName: "Урок был начат",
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
                await writeLessonsRunState(null);
                stopLessonsLoopIfIdle(false);
                broadcastLessonsPanelUpdate({
                    type: "finish",
                    title: "Остановлено пользователем",
                    summary: `Завершено уроков: ${completed} из ${total}`,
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
                const url = msg.url || queue[idx]?.launchUrl || "";
                if (!url) {
                    sendResponse?.({ ok: false, error: "Нет ссылки для открытия на экране" });
                    return;
                }
                await openLessonTab(url, { active: true, holdMs: 0 });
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