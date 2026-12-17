const { defaults: DEFAULT_SETTINGS } = globalThis.MeshSettings;
let settingsBaseline = null;
let settingsWritePending = false;
let settingsStatusTimer;

const notClassJournalHint = document.getElementById("notClassJournalHint");
const assistantsSectionLabel = document.getElementById("assistantsSectionLabel");
const assistantsAccordion = document.getElementById("assistantsAccordion");
const homeroomSectionLabel = document.getElementById("homeroomSectionLabel");
const homeroomAccordion = document.getElementById("homeroomAccordion");
const skillsControls = document.getElementById("skillsControls");
const fontScaleSlider = document.getElementById("fontScaleSlider");
const fontScaleBadge = document.getElementById("fontScaleBadge");

const themeAccordionBtn = document.getElementById("themeAccordionBtn");
const themeAccordionBody = document.getElementById("themeAccordionBody");
const fontAccordionBtn = document.getElementById("fontAccordionBtn");
const fontAccordionBody = document.getElementById("fontAccordionBody");
const thresholdsAccordionBtn = document.getElementById("thresholdsAccordionBtn");
const thresholdsAccordionBody = document.getElementById("thresholdsAccordionBody");
const schoolRulesAccordionBtn = document.getElementById("schoolRulesAccordionBtn");
const schoolRulesAccordionBody = document.getElementById("schoolRulesAccordionBody");

const schoolRulesElements = {
    metaEl: document.getElementById("schoolRulesMeta"),
    updatedLabelEl: document.getElementById("schoolRulesUpdatedLabel"),
    mark5El: document.getElementById("schoolRuleMark5"),
    mark4El: document.getElementById("schoolRuleMark4"),
    mark3El: document.getElementById("schoolRuleMark3"),
    mark2El: document.getElementById("schoolRuleMark2"),
    creditEl: document.getElementById("schoolRuleCredit"),
    interimEl: document.getElementById("schoolRuleInterim"),
    currentDaysEl: document.getElementById("schoolRuleCurrentDays"),
    testDaysEl: document.getElementById("schoolRuleTestDays"),
    interimDaysEl: document.getElementById("schoolRuleInterimDays"),
    homeworkTimeEl: document.getElementById("schoolRuleHomeworkTime")
};

const schoolRulesRefreshBtn = document.getElementById("schoolRulesRefreshBtn");

schoolRulesRefreshBtn?.addEventListener("click", async () => {
    schoolRulesRefreshBtn.disabled = true;
    if (schoolRulesElements.updatedLabelEl) {
        schoolRulesElements.updatedLabelEl.textContent = "Обновление…";
    }

    try {
        await refreshSchoolRulesUI(true);
    } finally {
        schoolRulesRefreshBtn.disabled = false;
    }
});

const darkSchemeMedia = window.matchMedia("(prefers-color-scheme: dark)");
let currentThemeMode = "mesh";
let contextRetryTimer = null;
let isTaskRunning = false;
let isTaskPaused = false;
let currentIsClassJournal = false;
let pendingSkillsStart = null;

async function openReportPage(reportId = null) {
    const baseUrl = chrome.runtime.getURL("report.html");
    const url = reportId ? `${baseUrl}?id=${encodeURIComponent(String(reportId))}` : baseUrl;
    const currentWindow = await chrome.windows.getCurrent();
    if (currentWindow.incognito === isIncognitoPanelContext()) {
        await chrome.tabs.create({ url, windowId: currentWindow.id });
    }
}

let reportsRequest = 0;
let reportsViewProfile = null;
let reportsTotal = 0;
const { sameProfileContext } = globalThis.MeshSubjectContext;

async function refreshLastReportLink() {
    if (!currentIsClassJournal || !activePanelProfile) return;
    const request = ++reportsRequest;
    const countMeta = document.getElementById("reportsCountMeta");
    const warning = document.getElementById("storageWarning");
    if (warning) warning.hidden = true;
    let reports = [];
    try {
        const res = await sendMessageToBackground({ action: "reports:list", cardsOnly: true });
        if (request !== reportsRequest) return;
        if (!res?.ok) {
            throw new Error(res?.error || "Не удалось загрузить историю отчётов");
        }
        if (!sameProfileContext(activePanelProfile, res.profileContext)) {
            requestTeacherSession({ invalidate: true });
            return;
        }
        const total = res.total ?? res.reports?.length ?? 0;
        if (reportsTotal !== total || !sameProfileContext(reportsViewProfile, res.profileContext)) resetClearReportsArm();
        reportsTotal = total;
        reportsViewProfile = res.profileContext || null;
        reports = Array.isArray(res.reports) ? res.reports : [];
    } catch (err) {
        if (request !== reportsRequest) return;
        reportsViewProfile = null;
        resetClearReportsArm();
        if (countMeta) {
            countMeta.textContent = err?.message || "Ошибка загрузки отчётов";
        }
        if (typeof renderReportsGrid === "function") {
            renderReportsGrid([]);
        }
        return;
    }

    if (warning && !isIncognitoPanelContext()) {
        const local = chrome.storage.local;
        local.getBytesInUse(null).then(bytes => {
            if (request === reportsRequest) warning.hidden = bytes < local.QUOTA_BYTES * 0.9;
        }).catch(() => {});
    }
    if (countMeta) {
        if (!reports.length) {
            countMeta.textContent = "";
        } else {
            const last = reports[0];
            const time = new Date(last.createdAt).toLocaleString("ru-RU", {
                day: "2-digit",
                month: "2-digit",
                hour: "2-digit",
                minute: "2-digit"
            });
            countMeta.textContent = `Сохранено: ${reportsTotal} · Последний ${time}`;
        }
    }

    if (typeof renderReportsGrid === "function") {
        renderReportsGrid(reports.slice(0, 9));
    }
}

let schoolRulesRequest = 0;

async function refreshSchoolRulesUI(force = false) {
    if (!window.MeshJournalStatic) return;
    const request = ++schoolRulesRequest;
    const result = await sendMessageToBackground({
        target: "content",
        payload: { action: "sync_school_mark_rules", force }
    }).catch(() => null);
    if (request !== schoolRulesRequest) return;
    window.MeshJournalStatic.renderSchoolMarkRulesToDom(
        result?.rules || { lastError: result?.error || "Не удалось получить настройки школы." },
        schoolRulesElements
    );
}

function refreshPaneScroll(pane) {
    if (!pane) return;
    const prevTop = pane.scrollTop;
    pane.style.overflowY = "hidden";
    void pane.offsetHeight;
    pane.style.overflowY = "";
    pane.scrollTop = prevTop;
}

function setAccordionOpen(btn, body, open) {
    const isOpen = Boolean(open);
    btn?.setAttribute("aria-expanded", String(isOpen));
    body?.classList.toggle("open", isOpen);
    refreshPaneScroll(body?.closest(".tab-pane, .settings-content"));
}

themeAccordionBtn?.addEventListener("click", () => {
    const currentlyOpen = themeAccordionBtn.getAttribute("aria-expanded") === "true";
    setAccordionOpen(themeAccordionBtn, themeAccordionBody, !currentlyOpen);
});

fontAccordionBtn?.addEventListener("click", () => {
    const currentlyOpen = fontAccordionBtn.getAttribute("aria-expanded") === "true";
    setAccordionOpen(fontAccordionBtn, fontAccordionBody, !currentlyOpen);
});

thresholdsAccordionBtn?.addEventListener("click", () => {
    const currentlyOpen = thresholdsAccordionBtn.getAttribute("aria-expanded") === "true";
    setAccordionOpen(thresholdsAccordionBtn, thresholdsAccordionBody, !currentlyOpen);
});

schoolRulesAccordionBtn?.addEventListener("click", () => {
    const currentlyOpen = schoolRulesAccordionBtn.getAttribute("aria-expanded") === "true";
    setAccordionOpen(schoolRulesAccordionBtn, schoolRulesAccordionBody, !currentlyOpen);
});

function getStepDecimals(stepValue) {
    const str = String(stepValue);
    const dotIndex = str.indexOf(".");
    return dotIndex === -1 ? 0 : str.length - dotIndex - 1;
}

function syncStepperButtons(box) {
    const input = box.querySelector('input[type="number"]');
    const prevBtn = box.querySelector('[data-step-dir="-1"]');
    const nextBtn = box.querySelector('[data-step-dir="1"]');
    if (!input) return;

    const min = input.min !== "" ? parseFloat(input.min) : -Infinity;
    const max = input.max !== "" ? parseFloat(input.max) : Infinity;
    const val = parseFloat(input.value);

    if (Number.isNaN(val)) {
        if (prevBtn) prevBtn.disabled = false;
        if (nextBtn) nextBtn.disabled = false;
        return;
    }

    if (prevBtn) prevBtn.disabled = val <= min;
    if (nextBtn) nextBtn.disabled = val >= max;
}

document.querySelectorAll(".stepper-box").forEach(box => {
    const input = box.querySelector('input[type="number"]');
    if (!input) return;

    box.querySelectorAll(".stepper-btn").forEach(btn => {
        btn.addEventListener("click", () => {
            const dir = parseInt(btn.dataset.stepDir, 10) || 0;
            const step = parseFloat(input.step) || 1;
            const min = input.min !== "" ? parseFloat(input.min) : -Infinity;
            const max = input.max !== "" ? parseFloat(input.max) : Infinity;
            const decimals = getStepDecimals(step);

            const current = Number.isNaN(parseFloat(input.value))
                ? (min !== -Infinity ? min : 0)
                : parseFloat(input.value);

            let next = current + dir * step;
            next = Math.min(max, Math.max(min, next));
            next = Number(next.toFixed(decimals));

            input.value = String(next);
            input.dispatchEvent(new Event("change", { bubbles: true }));
            syncStepperButtons(box);
        });
    });

    input.addEventListener("input", () => syncStepperButtons(box));
    input.addEventListener("change", () => syncStepperButtons(box));
    syncStepperButtons(box);
});

function resolveEffectiveTheme(mode) {
    if (mode === "mesh" || mode === "light" || mode === "dark") {
        return mode;
    }
    return darkSchemeMedia.matches ? "dark" : "mesh";
}

function applyThemeMode(mode) {
    const validMode = ["mesh", "light", "dark", "auto"].includes(mode)
        ? (mode === "auto" ? "mesh" : mode)
        : "mesh";
    currentThemeMode = validMode;

    const radio = document.querySelector(`input[name="themeMode"][value="${validMode}"]`);
    if (radio) radio.checked = true;

    document.documentElement.setAttribute("data-theme", resolveEffectiveTheme(validMode));
}

darkSchemeMedia.addEventListener("change", () => {
    if (currentThemeMode === "auto") {
        applyThemeMode("auto");
    }
});

document.querySelectorAll('input[name="themeMode"]').forEach(input => {
    input.addEventListener("change", () => {
        applyThemeMode(input.value);
    });
});

function formatFontStepLabel(step) {
    const n = Math.max(-2, Math.min(2, Number(step) || 0));
    if (n === 0) return "0 (стандарт)";
    return n > 0 ? `+${n}` : `${n}`;
}

function applyFontScaleStep(step) {
    const n = Math.max(-2, Math.min(2, Number(step) || 0));
    document.documentElement.style.setProperty("--font-offset", `${n}px`);
    if (fontScaleSlider) fontScaleSlider.value = String(n);
    if (fontScaleBadge) fontScaleBadge.textContent = formatFontStepLabel(n);
}

fontScaleSlider?.addEventListener("input", () => {
    applyFontScaleStep(fontScaleSlider.value);
});

let currentWindowId = null;
let journalWindowId = null;
const currentWindowIdPromise = chrome.windows.getCurrent().then(win => {
    currentWindowId = win.id;
    return win.id;
});

async function sendMessageToBackground(payload, targetWindowId = null) {
    const windowId = targetWindowId ?? currentWindowId ?? await currentWindowIdPromise;
    return chrome.runtime.sendMessage({
        ...payload,
        windowId
    });
}

window.MeshMetricsUI?.initMetricsUI({
    onRefreshRequest: (force = false) => {
        sendMessageToBackground({
            target: "content",
            payload: { action: "sync_teacher_metrics", force: Boolean(force) }
        });
    }
});

const lessonsCard = window.MeshLessonsUI?.init({
    container: assistantsAccordion,
    onFetchSchedule: (force = false) => sendMessageToBackground({
        target: "content",
        payload: { action: "fetch_today_schedule", force: Boolean(force) }
    }),
    onSendCommand: (payload) => sendMessageToBackground({
        target: "content",
        payload
    }),
    onSendRunCommand: payload => sendMessageToBackground(payload, journalWindowId),
    onDismiss: () => {
        clearStatusRemovalTimer("lessons");
        statusEntriesByAssistant.delete("lessons");
        renderAssistantsStatusBlock();
    }
}) || null;

const skillsCard = typeof createAssistantCard === "function"
    ? createAssistantCard({
        id: "skills",
        title: "Учебные умения",
        open: false,
        onTogglePause: (nextPaused) => {
            isTaskPaused = Boolean(nextPaused);
            const action = isTaskPaused ? "pause" : "resume";
            skillsCard.setPausedState(
                isTaskPaused,
                isTaskPaused ? "На паузе" : "Возобновление..."
            );
            sendMessageToBackground({
                target: "content",
                payload: { action }
            });
        },
        onStop: () => {
            isTaskPaused = false;
            pendingSkillsStart = null;
            scheduleStoppedStatusRemoval("skills", 2000);
            sendMessageToBackground({
                target: "content",
                payload: { action: "stop" }
            });
        },
        onReload: () => {
            isTaskPaused = false;
            isTaskRunning = false;
            skillsCard.hideRunPanel();
            sendMessageToBackground({ action: "reload_active_tab" });
        },
        onOpenReport: openReportPage,
        onDismiss: () => {
            clearStatusRemovalTimer("skills");
            statusEntriesByAssistant.delete("skills");
            renderAssistantsStatusBlock();
        }
    })
    : null;

function getAssistantCardSortTitle(el) {
    const triggerSpan = el.querySelector(".accordion-trigger > span:first-child");
    return (triggerSpan?.textContent || el.textContent || "").trim();
}

function sortAccordionAlphabetically(container) {
    if (!container) return;
    const items = Array.from(container.children);
    if (items.length <= 1) return;

    const sorted = [...items].sort((a, b) =>
        getAssistantCardSortTitle(a).localeCompare(getAssistantCardSortTitle(b), "ru", {
            sensitivity: "base"
        })
    );

    const isAlreadyOrdered = items.every((item, idx) => item === sorted[idx]);
    if (isAlreadyOrdered) return;

    sorted.forEach(item => container.appendChild(item));
}

if (assistantsAccordion && skillsCard) {
    assistantsAccordion.appendChild(skillsCard.element);
    if (skillsControls) {
        skillsCard.refs.settingsSlot.appendChild(skillsControls);
    }
}

sortAccordionAlphabetically(assistantsAccordion);
sortAccordionAlphabetically(homeroomAccordion);

async function getActiveTabInfo() {
    try {
        const windowId = currentWindowId ?? await currentWindowIdPromise;
        const meshTabs = await chrome.tabs.query({ url: ["https://school.mos.ru/*"] });
        if (Array.isArray(meshTabs) && meshTabs.length > 0) {
            const preferred =
                meshTabs.find(t => t.windowId === windowId && t.active) ||
                meshTabs.find(t => t.windowId === windowId) ||
                meshTabs.find(t => t.active) ||
                meshTabs[0];
            return { url: preferred?.url || "" };
        }
        return { url: "" };
    } catch {
        return { url: "" };
    }
}

function isSchoolMosUrl(url = "") {
    return /^https:\/\/school\.mos\.ru\//.test(url);
}

let teacherSessionRequest = 0;
let hasAuthorizedTeacherSession = false;
let activePanelProfile = null;
let welcomeName = "";
let updateHomeWelcome;

function applyPageAssistantsState({ state, firstName = "", url: resolvedUrl = "", profileId = null, academicYearId = null, journalWindowId: confirmedWindowId = null }) {
    const isSchoolMos = state === "authorized" && isSchoolMosUrl(resolvedUrl) &&
        Boolean(globalThis.MeshSubjectContext.normalizeProfileContext({ profileId, academicYearId }));
    const profileOnly = state === "profile_only" || state === "recovering";
    const nextProfile = isSchoolMos ? { profileId, academicYearId } : null;
    const ownerChanged = isSchoolMos && !globalThis.MeshSubjectContext.sameProfileContext(activePanelProfile, nextProfile);
    const lostWorkspace = currentIsClassJournal && (!isSchoolMos || ownerChanged);
    activePanelProfile = nextProfile;
    welcomeName = isSchoolMos ? (firstName || (ownerChanged ? "" : welcomeName)) : "";
    updateHomeWelcome?.();
    if (isSchoolMos || profileOnly) hasAuthorizedTeacherSession = true;
    currentIsClassJournal = isSchoolMos;
    globalThis.setFavoriteProfile?.(nextProfile?.profileId);
    journalWindowId = isSchoolMos ? confirmedWindowId : null;

    const assistantsCount = isSchoolMos ? 3 : 0;

    const dashboardRoot = document.getElementById("dashboardRoot");
    if (dashboardRoot) {
        dashboardRoot.style.display = isSchoolMos || profileOnly ? "flex" : "none";
        for (const button of dashboardRoot.querySelectorAll(".shortcut-tile")) {
            button.disabled = !isSchoolMos || (button.dataset?.favoriteSlot !== undefined && !favoriteReady);
        }
        document.getElementById("reportsCountMeta").hidden = !isSchoolMos;
        document.getElementById("servicesTab").disabled = !isSchoolMos;
        document.getElementById("servicesContent").hidden = !isSchoolMos;
        if (!isSchoolMos && document.getElementById("tab-services").classList?.contains("active")) {
            selectPanelTab("skills");
        }
    }
    if (assistantsSectionLabel) {
        assistantsSectionLabel.style.display = isSchoolMos ? "block" : "none";
    }
    if (assistantsAccordion) {
        assistantsAccordion.style.display = isSchoolMos ? "block" : "none";
    }

    const hasHomeroomCards = Boolean(homeroomAccordion && homeroomAccordion.children.length > 0);
    if (homeroomSectionLabel) {
        homeroomSectionLabel.style.display = isSchoolMos && hasHomeroomCards ? "block" : "none";
    }
    if (homeroomAccordion) {
        homeroomAccordion.style.display = isSchoolMos && hasHomeroomCards ? "block" : "none";
    }

    window.MeshLessonsUI?.setVisible?.(isSchoolMos);
    if (lostWorkspace) {
        window.MeshLessonsUI?.handleMessage?.({ type: "lessons_schedule_invalidated" });
        invalidateSkillsClasses();
        globalThis.MeshNoHomeworkUI?.reset();
        reportsRequest += 1;
        reportsViewProfile = null;
        reportsTotal = 0;
        resetClearReportsArm();
        renderReportsGrid([]);
        document.getElementById("reportsCountMeta").textContent = "";
        if (typeof statusEntriesByAssistant !== "undefined") {
            statusEntriesByAssistant.clear();
            renderAssistantsStatusBlock();
        }
    }

    if (skillsCard) {
        skillsCard.element.style.display = isSchoolMos ? "" : "none";
    }

    if (notClassJournalHint) {
        notClassJournalHint.style.display = isSchoolMos ? "none" : "block";
        const status = state === "signed_out" && hasAuthorizedTeacherSession ? "lost" : state;
        document.getElementById("journalLinks").hidden = profileOnly || state === "year_missing";
        const copy = {
            loading_journal: ["Журнал загружается", "После загрузки проверим подключение."],
            workspace_missing: ["Авторизуйтесь в журнале", "Откройте Кабинет учителя."],
            year_mismatch: ["Учебный год не совпадает", "Данные об учебном годе или профиле расходятся. Обновите страницу журнала."],
            recovering: ["Проверяем подключение к МЭШ", "Запуск ассистентов временно приостановлен. Повторим проверку автоматически."],
            profile_only: ["Профиль учителя подтверждён", "Можно просматривать список ассистентов. Запуск и отчёты станут доступны, когда журнал передаст учебный год."],
            year_missing: ["Не удалось подтвердить учебный год", "Откройте расписание в Кабинете учителя. Если оно уже открыто, обновите страницу журнала."],
            store_unverified: ["Не удалось проверить хранилище вкладки", "Дождитесь загрузки журнала и вернитесь в панель."],
            incomplete: ["Не удалось определить профиль", "Откройте рабочую страницу учителя и обновите вкладку."],
            cookie_mismatch: ["Данные сессии различаются", "Данные входа для страницы журнала и корневого адреса не совпадают. Обновите журнал."],
            changed: ["Контекст журнала изменился", "Проверьте выбранный профиль и обновите журнал."],
            denied: ["Нет доступа к профилю учителя", "Проверьте выбранную роль в журнале."],
            invalid_profile: ["Не подтверждена школа", "Ответ сервера не позволяет проверить профиль учителя."],
            missing: ["Откройте электронный журнал МЭШ", "Ассистенты появятся после подключения журнала."],
            signed_out: ["Авторизуйтесь в журнале МЭШ", "Войдите в профиль учителя. Ассистенты откроются автоматически."],
            checking: ["Проверяем подключение к МЭШ", "Ассистенты появятся после подтверждения авторизации."],
            lost: ["Авторизация завершилась", "Войдите в профиль учителя, чтобы продолжить работу."],
            ambiguous: ["Несколько контекстов МЭШ", "Оставьте открытой одну авторизованную сессию учителя."],
            unavailable: ["Не удалось проверить профиль", "Попробуйте обновить вкладку МЭШ."]
        };
        if (copy[status]) {
            document.getElementById("teacherSessionTitle").textContent = copy[status][0];
            document.getElementById("teacherSessionMessage").textContent = copy[status][1];
        }
    }

    if (!isSchoolMos) {
        if (typeof closeAssistantModal === "function") {
            closeAssistantModal();
        }
        if (!isTaskRunning) {
            skillsCard?.hideRunPanel();
            skillsCard?.setOpen(false);
        }
    }

    window.MeshMetricsUI?.setPageContext?.({
        url: resolvedUrl,
        isMesh: isSchoolMos,
        profileId: isSchoolMos ? profileId : null,
        academicYearId: isSchoolMos ? academicYearId : null,
        assistantsCount,
        forceSync: false
    });

    sortAccordionAlphabetically(assistantsAccordion);
    sortAccordionAlphabetically(homeroomAccordion);

    if (ownerChanged) refreshLastReportLink();
    if (isSchoolMos && !skillsClassesLoaded && !skillsClassesLoading) {
        loadSkillsClasses(false);
    }
}

// Each panel starts cold, including a new window after a browser restart.
let needsSessionRefresh = true;
let recoveryStarted = null;

async function requestTeacherSession({ invalidate = false, retries = 2 } = {}) {
    clearTimeout(contextRetryTimer);
    const request = ++teacherSessionRequest;
    if (invalidate) {
        needsSessionRefresh = true;
        recoveryStarted = null;
    }
    // Keep an existing refusal readable while rechecking. Revoke active access immediately.
    if (request === 1 || (invalidate && currentIsClassJournal)) applyPageAssistantsState({ state: "checking" });
    const result = await sendMessageToBackground({ action: "teacher_session:state", needsSessionRefresh })
        .catch(() => ({ state: "unavailable" }));
    if (request !== teacherSessionRequest) return;
    // Keep a disabled panel during temporary failures. Never reuse this state
    // for a signed-out, denied, conflicting or missing journal.
    const recovering = result?.state === "profile_only" ||
        (result?.state === "unavailable" && result.diagnostic?.code === "TEACHER_CHECK_UNAVAILABLE");
    if (recovering && (currentIsClassJournal || recoveryStarted !== null)) {
        recoveryStarted ??= Date.now();
        if (Date.now() - recoveryStarted < 60_000) {
            applyPageAssistantsState({ state: "recovering" });
            contextRetryTimer = setTimeout(() => requestTeacherSession({ retries: 0 }), 3000);
            return;
        }
    } else {
        recoveryStarted = null;
    }
    const retry = retries > 0 && ["checking", "unavailable", "store_unverified", "year_missing", "incomplete"].includes(result?.state);
    if (!retry && result?.state === "checking") {
        const stage = result.diagnostic?.stage;
        result.state = ["year_mismatch", "cookie_mismatch"].includes(stage) ? stage : "changed";
    }
    if (result?.state === "authorized") {
        needsSessionRefresh = false;
    } else if (["missing", "workspace_missing", "signed_out"].includes(result?.state)) {
        needsSessionRefresh = true;
    }
    applyPageAssistantsState(result || { state: "unavailable" });
    if (retry) {
        contextRetryTimer = setTimeout(() => requestTeacherSession({ retries: retries - 1 }), 450);
    }
}

document.querySelectorAll(".link-btn[data-url]").forEach(btn => {
    btn.addEventListener("click", () => {
        sendMessageToBackground({
            action: "open_url",
            needsSessionRefresh,
            url: btn.dataset.url
        });
    });
});

document.getElementById("openLastReportBtn")?.addEventListener("click", () => openReportPage());

chrome.storage.onChanged.addListener((changes, area) => {
    const normalReportChanged = area === "local" &&
        chrome.extension?.inIncognitoContext === false &&
        Boolean(changes.reportHistory);
    if (normalReportChanged) {
        refreshLastReportLink();
    }
});

document.querySelectorAll(".tab-btn").forEach(btn => {
    btn.addEventListener("click", () => selectPanelTab(btn.dataset.tab));
});

function selectPanelTab(name) {
    if (name !== "skills" && (name !== "services" || !currentIsClassJournal || !activePanelProfile)) return;
    const target = document.getElementById("tab-" + name);
    if (!target || target.classList.contains("active")) return;
    resetClearReportsArm();
    document.querySelectorAll(".tab-btn").forEach(button => {
        const selected = button.dataset.tab === name;
        button.classList.toggle("active", selected);
        button.setAttribute("aria-pressed", String(selected));
    });
    document.querySelectorAll(".tab-pane").forEach(pane => {
        pane.inert = pane !== target;
        pane.classList.toggle("active", pane === target);
    });
    if (name === "services" && !reportsViewProfile) refreshLastReportLink();
}

const settingsDialog = document.getElementById("settingsDialog");
document.getElementById("settingsTrigger")?.addEventListener("click", () => {
    resetClearReportsArm();
    if (!settingsDialog.open) settingsDialog.showModal();
});
document.getElementById("closeSettings")?.addEventListener("click", () => settingsDialog.close());

async function loadSettingsUI() {
    const s = await globalThis.MeshSettings.read();

    applyThemeMode(s.themeMode ?? "mesh");
    applyFontScaleStep(s.fontScaleStep ?? 0);
    document.getElementById("highThreshold").value = s.highThreshold;
    document.getElementById("midThreshold").value = s.midThreshold;
    document.getElementById("lowThreshold").value = s.lowThreshold;
    document.getElementById("absenceThreshold").value = Math.round((s.absenceRatio ?? 0.5) * 100);

    document.querySelectorAll(".stepper-box").forEach(syncStepperButtons);
    settingsBaseline = readSettingsUI();
}

// Скрываем секции до мгновенной проверки URL активной вкладки, чтобы не было мигания
if (assistantsSectionLabel) assistantsSectionLabel.style.display = "none";
if (assistantsAccordion) assistantsAccordion.style.display = "none";
if (homeroomSectionLabel) homeroomSectionLabel.style.display = "none";
if (homeroomAccordion) homeroomAccordion.style.display = "none";
if (notClassJournalHint) notClassJournalHint.style.display = "none";

loadSettingsUI().catch(() => {
    const status = document.getElementById("saveStatus");
    if (status) status.textContent = "Не удалось загрузить настройки";
});
refreshSchoolRulesUI();

document.addEventListener("DOMContentLoaded", () => requestTeacherSession(), { once: true });
window.addEventListener("focus", () => requestTeacherSession());


function readSettingsUI() {
    const themeMode = document.querySelector('input[name="themeMode"]:checked')?.value || "mesh";
    const fontScaleStep = Math.max(-2, Math.min(2, parseInt(fontScaleSlider.value, 10) || 0));
    const highThreshold = parseFloat(document.getElementById("highThreshold").value) || 4.5;
    const midThreshold = parseFloat(document.getElementById("midThreshold").value) || 3.5;
    const lowThreshold = parseFloat(document.getElementById("lowThreshold").value) || 2.5;
    const absencePct = Math.min(95, Math.max(10, parseFloat(document.getElementById("absenceThreshold").value) || 50));

    return globalThis.MeshSettings.normalize({
        themeMode,
        fontScaleStep,
        highThreshold,
        midThreshold,
        lowThreshold,
        absenceRatio: absencePct / 100
    });
}

document.getElementById("saveSettingsBtn")?.addEventListener("click", async () => {
    if (settingsWritePending || !settingsBaseline) return;
    const statusEl = document.getElementById("saveStatus");
    clearTimeout(settingsStatusTimer);
    const thresholds = ["highThreshold", "midThreshold", "lowThreshold"].map(id => document.getElementById(id));
    const settings = readSettingsUI();
    if (thresholds.some(input => !Number.isFinite(input.valueAsNumber) || !input.validity.valid) ||
        !globalThis.MeshSettings.validThresholds(settings)) {
        setAccordionOpen(thresholdsAccordionBtn, thresholdsAccordionBody, true);
        if (statusEl) statusEl.textContent = "Укажите три убывающих порога от 5 до 1 с шагом 0,1. Например, 4,5 > 3,5 > 2,5.";
        return;
    }
    settingsWritePending = true;
    try {
        await globalThis.MeshSettings.updatePanel(settings, settingsBaseline);
        settingsBaseline = settings;
        if (statusEl) {
            statusEl.textContent = "Настройки сохранены";
            settingsStatusTimer = setTimeout(() => { statusEl.textContent = ""; }, 2000);
        }
    } catch (error) {
        if (statusEl) statusEl.textContent = error instanceof RangeError
            ? "Пороги изменились в другом окне. Откройте панель заново."
            : "Не удалось сохранить настройки";
    } finally {
        settingsWritePending = false;
    }
});

document.getElementById("resetSettingsBtn")?.addEventListener("click", async () => {
    if (settingsWritePending) return;
    const statusEl = document.getElementById("saveStatus");
    clearTimeout(settingsStatusTimer);
    settingsWritePending = true;
    try {
        await globalThis.MeshSettings.updatePanel(DEFAULT_SETTINGS);
        await loadSettingsUI();
    } catch {
        if (statusEl) statusEl.textContent = "Не удалось сбросить настройки";
        return;
    } finally {
        settingsWritePending = false;
    }
    setAccordionOpen(themeAccordionBtn, themeAccordionBody, false);
    setAccordionOpen(fontAccordionBtn, fontAccordionBody, false);
    setAccordionOpen(thresholdsAccordionBtn, thresholdsAccordionBody, false);
    setAccordionOpen(schoolRulesAccordionBtn, schoolRulesAccordionBody, false);

    if (statusEl) {
        statusEl.textContent = "Сброшено по умолчанию";
        settingsStatusTimer = setTimeout(() => { statusEl.textContent = ""; }, 2000);
    }
});

const startBtn = document.getElementById("startBtn");

const activeAssistants = {
    skills: skillsCard,
    lessons: lessonsCard
};

function setRunningState(assistantId, running) {
    isTaskRunning = running;
    if (!running) {
        isTaskPaused = false;
    }
    if (assistantId === "skills" && startBtn) {
        startBtn.style.display = running ? "none" : "";
        if (running) {
            startBtn.disabled = true;
        } else {
            updateSkillsStartButtonState();
        }
    }
    activeAssistants[assistantId]?.setRunning(running);
}

const SKILLS_COMPLETED_STORAGE_KEY = "skillsCompletedClasses";
const skillsClassesGrid = document.getElementById("skillsClassesGrid");
const skillsClassesRefreshBtn = document.getElementById("skillsClassesRefreshBtn");
const processAllCheckbox = document.getElementById("processAll");

let skillsClassesList = [];
let selectedSkillsClassNames = new Set();
let completedSkillsClassNames = new Set();
let skillsClassesLoaded = false;
let skillsClassesLoading = false;
let skillsClassesRequest = 0;
let skillsProfileContext = null;

function completedSkillsKey(profile) {
    return SKILLS_COMPLETED_STORAGE_KEY + ":" + profile.profileId + ":" + profile.academicYearId;
}

function isIncognitoPanelContext() {
    // Unknown mode is treated as temporary so it never writes private data to local storage.
    return chrome.extension?.inIncognitoContext !== false;
}

async function markSkillsClassCompleted(className, profile) {
    if (!className || !sameProfileContext(profile, skillsProfileContext)) return;
    completedSkillsClassNames.add(className);
    if (!isIncognitoPanelContext()) {
        await chrome.storage.local.set({
            [completedSkillsKey(profile)]: Array.from(completedSkillsClassNames)
        });
    }
    if (sameProfileContext(profile, skillsProfileContext)) renderSkillsClassesGrid();
}

function invalidateSkillsClasses() {
    skillsClassesRequest += 1;
    skillsClassesList = [];
    selectedSkillsClassNames.clear();
    completedSkillsClassNames.clear();
    skillsProfileContext = null;
    skillsClassesLoaded = false;
    skillsClassesLoading = false;
    if (processAllCheckbox) processAllCheckbox.checked = false;
    if (skillsClassesRefreshBtn) skillsClassesRefreshBtn.disabled = false;
    renderSkillsClassesGrid();
}

function updateSkillsStartButtonState() {
    if (!startBtn || isTaskRunning) return;
    if (chrome.extension?.inIncognitoContext === true) {
        startBtn.disabled = true;
        startBtn.title = "Запись умений в режиме инкогнито недоступна";
        return;
    }
    const allChecked = Boolean(processAllCheckbox?.checked);
    const hasSelection = allChecked ? skillsClassesList.length > 0 : selectedSkillsClassNames.size > 0;
    startBtn.disabled = skillsClassesLoading || !skillsProfileContext || !hasSelection;
}

function createPanelText(tag, className, value) {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = String(value);
    return node;
}

function renderSkillsClassesGrid(errorText = "") {
    if (!skillsClassesGrid) return;

    if (skillsClassesLoading) {
        skillsClassesGrid.innerHTML = `<div class="skills-classes-empty">Загрузка классов…</div>`;
        updateSkillsStartButtonState();
        return;
    }

    if (errorText) {
        skillsClassesGrid.replaceChildren(createPanelText("div", "skills-classes-empty", errorText));
        updateSkillsStartButtonState();
        return;
    }

    if (!skillsClassesList.length) {
        skillsClassesGrid.innerHTML = `<div class="skills-classes-empty">Классы не найдены. Нажмите ↻ для обновления.</div>`;
        updateSkillsStartButtonState();
        return;
    }

    skillsClassesGrid.innerHTML = "";
    for (const cls of skillsClassesList) {
        const tile = document.createElement("button");
        tile.type = "button";
        tile.className = "skills-class-tile";
        if (selectedSkillsClassNames.has(cls.className)) {
            tile.classList.add("is-selected");
        }
        if (completedSkillsClassNames.has(cls.className)) {
            tile.classList.add("is-done");
        }
        tile.append(
            createPanelText("span", "skills-class-name", cls.className),
            createPanelText("span", "skills-class-sub", "класс")
        );
        tile.addEventListener("click", () => {
            if (selectedSkillsClassNames.has(cls.className)) {
                selectedSkillsClassNames.delete(cls.className);
            } else {
                selectedSkillsClassNames.add(cls.className);
            }
            if (processAllCheckbox?.checked) {
                processAllCheckbox.checked = false;
            }
            renderSkillsClassesGrid();
        });
        skillsClassesGrid.appendChild(tile);
    }

    updateSkillsStartButtonState();
}

async function loadSkillsClasses(force = false) {
    if (skillsClassesLoading) return;
    if (skillsClassesLoaded && !force) return;

    const request = ++skillsClassesRequest;
    skillsClassesLoading = true;
    if (skillsClassesRefreshBtn) skillsClassesRefreshBtn.disabled = true;
    renderSkillsClassesGrid();

    let errorText = "";
    try {
        const res = await sendMessageToBackground({
            target: "content",
            payload: { action: "fetch_skills_classes" }
        });

        if (request !== skillsClassesRequest) return;
        const profile = globalThis.MeshSubjectContext.normalizeProfileContext(res?.profileContext);
        if (res?.ok && profile && Array.isArray(res.classes)) {
            if (res.firstName && !welcomeName && sameProfileContext(profile, activePanelProfile)) {
                welcomeName = res.firstName;
                updateHomeWelcome?.();
            }
            const sameContext = sameProfileContext(profile, skillsProfileContext);
            if (!sameContext) {
                selectedSkillsClassNames.clear();
                completedSkillsClassNames.clear();
                if (processAllCheckbox) processAllCheckbox.checked = false;
            }
            if (!isIncognitoPanelContext()) {
                const key = completedSkillsKey(profile);
                const data = await chrome.storage.local.get({ [key]: [] });
                if (request !== skillsClassesRequest) return;
                completedSkillsClassNames = new Set(Array.isArray(data[key]) ? data[key] : []);
            }
            if (request !== skillsClassesRequest) return;
            skillsProfileContext = profile;
            skillsClassesList = res.classes;
            skillsClassesLoaded = true;
            // Убираем из выбранных те классы, которых больше нет в списке
            const validNames = new Set(skillsClassesList.map(c => c.className));
            selectedSkillsClassNames = new Set(
                Array.from(selectedSkillsClassNames).filter(n => validNames.has(n))
            );
        } else {
            errorText = res?.error || "Не удалось загрузить классы";
            skillsProfileContext = null;
            skillsClassesList = [];
            skillsClassesLoaded = false;
            selectedSkillsClassNames.clear();
        }
    } catch {
        errorText = "Ошибка загрузки списка классов";
        if (request === skillsClassesRequest) {
            skillsProfileContext = null;
            skillsClassesList = [];
            skillsClassesLoaded = false;
            selectedSkillsClassNames.clear();
        }
    } finally {
        if (request === skillsClassesRequest) {
            skillsClassesLoading = false;
            if (skillsClassesRefreshBtn) skillsClassesRefreshBtn.disabled = false;
            renderSkillsClassesGrid(errorText);
        }
    }
}

skillsClassesRefreshBtn?.addEventListener("click", () => {
    loadSkillsClasses(true);
});

processAllCheckbox?.addEventListener("change", () => {
    if (processAllCheckbox.checked) {
        selectedSkillsClassNames.clear();
        renderSkillsClassesGrid();
    } else {
        updateSkillsStartButtonState();
    }
});

async function startSkillsExecution({ assistantId = "skills", forceRecalc, processAll, selectedClasses, profileContext }) {
    isTaskPaused = false;
    const card = activeAssistants[assistantId];

    if (card) {
        card.setCollapsed(false);
        card.showRunPanel("neutral");
        card.refs.status.textContent = "Обработка...";
        card.refs.className.textContent = "Подготовка...";
        card.refs.studentName.textContent = "Запуск...";
        card.refs.counter.textContent = "0 из 0";
        card.refs.barFill.style.width = "0%";
        card.refs.summary.classList.remove("visible");
        card.refs.summary.textContent = "";
        card.refs.actions.classList.remove("visible");
        if (card.refs.reportBtn) card.refs.reportBtn.hidden = true;
    }

    setRunningState(assistantId, true);

    try {
        const response = await sendMessageToBackground({
            target: "content",
            payload: {
                action: "start",
                assistantId,
                mode: "background",
                forceRecalc,
                processAll,
                selectedClasses,
                profileContext
            }
        });
        if (response?.ok) return;
    } catch {}
    setRunningState(assistantId, false);
    if (card) card.refs.status.textContent = "Не удалось запустить";
}

startBtn?.addEventListener("click", async () => {
    const { url } = await getActiveTabInfo();
    if (!isSchoolMosUrl(url)) {
        requestTeacherSession({ invalidate: true });
        return;
    }

    const forceRecalc = document.getElementById("forceRecalc").checked;
    const processAll = Boolean(processAllCheckbox?.checked);
    const selectedClasses = processAll
        ? skillsClassesList
        : skillsClassesList.filter(c => selectedSkillsClassNames.has(c.className));

    const profileContext = skillsProfileContext;
    if (skillsClassesLoading || !profileContext || !selectedClasses.length) {
        return;
    }

    selectedSkillsClassNames.clear();
    renderSkillsClassesGrid();

    startSkillsExecution({
        assistantId: "skills",
        forceRecalc,
        processAll,
        selectedClasses,
        profileContext
    });
});


const assistantsStatusBlock = document.getElementById("assistantsStatusBlock");
const assistantsStatusList = document.getElementById("assistantsStatusList");
const statusEntriesByAssistant = new Map();
const statusRemovalTimers = new Map();

function clearStatusRemovalTimer(assistantId) {
    const timer = statusRemovalTimers.get(assistantId);
    if (timer) {
        clearTimeout(timer);
        statusRemovalTimers.delete(assistantId);
    }
}

function scheduleStoppedStatusRemoval(assistantId, delayMs = 2000) {
    clearStatusRemovalTimer(assistantId);
    upsertAssistantStatus(assistantId, {
        title: getAssistantDisplayName(assistantId),
        detail: "Остановлено",
        state: "stopped"
    });
    const timer = setTimeout(() => {
        statusRemovalTimers.delete(assistantId);
        const current = statusEntriesByAssistant.get(assistantId);
        if (current?.state === "stopped") {
            statusEntriesByAssistant.delete(assistantId);
            renderAssistantsStatusBlock();
        }
    }, delayMs);
    statusRemovalTimers.set(assistantId, timer);
}

function getAssistantDisplayName(assistantId) {
    if (assistantId === "no-homework") return "Без ДЗ";
    if (assistantId === "lessons") return "Запуск уроков";
    if (assistantId === "metrics") return "Показатели эффективности";
    return "Учебные умения";
}

function getStatusIconSvg(state) {
    if (state === "paused") {
        return `<svg viewBox="0 0 20 20" width="16" height="16" fill="none" aria-hidden="true"><rect x="5" y="4" width="3" height="12" rx="1.2" fill="currentColor"/><rect x="12" y="4" width="3" height="12" rx="1.2" fill="currentColor"/></svg>`;
    }
    if (state === "stopped" || state === "error") {
        return `<svg viewBox="0 0 20 20" width="16" height="16" fill="none" aria-hidden="true"><rect x="5" y="5" width="10" height="10" rx="2" fill="currentColor"/></svg>`;
    }
    return `<svg viewBox="0 0 20 20" width="16" height="16" fill="none" aria-hidden="true"><path d="M6.5 4.5L15 10L6.5 15.5V4.5Z" fill="currentColor"/></svg>`;
}

function renderAssistantsStatusBlock() {
    if (!assistantsStatusBlock || !assistantsStatusList) return;

    if (statusEntriesByAssistant.size === 0) {
        assistantsStatusBlock.hidden = true;
        assistantsStatusList.innerHTML = "";
        syncShortcutStatusDots();
        return;
    }

    assistantsStatusBlock.hidden = false;
    assistantsStatusList.innerHTML = "";

    for (const [assistantId, entry] of statusEntriesByAssistant.entries()) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "link-btn kgc-nav-trigger";
        btn.dataset.assistantId = assistantId;
        btn.style.alignItems = "center";
        btn.style.gap = "0.65rem";

        const iconColor = entry.state === "error"
            ? "var(--danger)"
            : (entry.state === "done" ? "var(--success)" : "var(--muted)");

        const isDismissible = entry.state === "done" || entry.state === "error";

        const icon = document.createElement("span");
        icon.style.cssText = "display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto;";
        icon.style.color = iconColor;
        icon.innerHTML = getStatusIconSvg(entry.state);
        const labels = document.createElement("span");
        labels.style.cssText = "flex: 1 1 auto; min-width: 0; text-align: left;";
        const title = createPanelText("span", "link-title", entry.title);
        title.style.display = "block";
        const detail = createPanelText("span", "last-report-meta", entry.detail);
        detail.style.cssText = "display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;";
        labels.append(title, detail);
        const arrow = document.createElement("span");
        arrow.className = "link-arrow";
        arrow.innerHTML = `<svg class="kgc-nav-arrow" aria-hidden="true" focusable="false"><use href="#kgc-nav-arrow"></use></svg>`;
        btn.append(icon, labels, arrow);

        btn.addEventListener("click", () => {
            selectPanelTab("skills");
            openAssistantModal(assistantId);
            if (isDismissible) {
                clearStatusRemovalTimer(assistantId);
                statusEntriesByAssistant.delete(assistantId);
                renderAssistantsStatusBlock();
            }
        });

        if (isDismissible) {
            const wrap = document.createElement("div");
            wrap.className = "report-row-wrap";
            btn.style.paddingRight = "2.4rem";

            const closeBtn = document.createElement("button");
            closeBtn.type = "button";
            closeBtn.className = "report-delete-btn";
            closeBtn.title = "Скрыть уведомление";
            closeBtn.setAttribute("aria-label", "Скрыть уведомление");
            closeBtn.textContent = "✕";
            closeBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                clearStatusRemovalTimer(assistantId);
                statusEntriesByAssistant.delete(assistantId);
                renderAssistantsStatusBlock();
            });

            wrap.append(btn, closeBtn);
            assistantsStatusList.appendChild(wrap);
        } else {
            assistantsStatusList.appendChild(btn);
        }
    }
    syncShortcutStatusDots();
}

function clearNoHomeworkStatus() {
    clearStatusRemovalTimer("no-homework");
    statusEntriesByAssistant.delete("no-homework");
    renderAssistantsStatusBlock();
}

function upsertAssistantStatus(assistantId, patch) {
    if (patch?.state && patch.state !== "stopped") {
        clearStatusRemovalTimer(assistantId);
    }
    const prev = statusEntriesByAssistant.get(assistantId) || {
        title: getAssistantDisplayName(assistantId),
        detail: "Выполняется",
        state: "running"
    };
    statusEntriesByAssistant.set(assistantId, { ...prev, ...patch });
    renderAssistantsStatusBlock();
}

chrome.runtime.onMessage.addListener((msg, sender) => {
    if (msg?.target === "no_homework_progress") {
        if (currentIsClassJournal && currentWindowId !== null &&
            (sender?.tab?.windowId === currentWindowId || sender?.tab?.windowId === journalWindowId) &&
            isSchoolMosUrl(sender?.url || sender?.tab?.url || "")) {
            globalThis.MeshNoHomeworkUI?.handleProgress(msg);
        }
        return;
    }
    if (msg?.target !== "sidepanel") return;

    const incomingWindowId = msg.windowId ?? sender?.tab?.windowId;
    if (msg.assistantId === "lessons" && Number.isInteger(incomingWindowId) && currentWindowId === null) return;
    const fromJournalWindow = msg.assistantId && currentIsClassJournal && incomingWindowId === journalWindowId;
    if (incomingWindowId !== undefined && currentWindowId !== null && incomingWindowId !== currentWindowId && !fromJournalWindow) {
        return;
    }

    if (msg.type === "mesh_context_changed") {
        requestTeacherSession({ invalidate: msg.reason === "authorization_changed" });
        if (msg.reason === "authorization_changed") {
            ++schoolRulesRequest;
            window.MeshJournalStatic?.renderSchoolMarkRulesToDom(null, schoolRulesElements);
        }
        refreshSchoolRulesUI();
        if (msg.reason === "authorization_changed") globalThis.MeshNoHomeworkUI?.reset();
        // The confirmed profile/year transition owns the report and class lists.
        // Tab routing alone must not clear either list or the current selection.
        return;
    }

    if (msg.type === "reports:updated") {
        refreshLastReportLink();
        return;
    }

    if (msg.type === "page_context" || msg.type === "context_changed") {
        if (msg.type === "page_context") refreshSchoolRulesUI();
        requestTeacherSession();
        return;
    }

    if (!currentIsClassJournal && msg.type !== "lessons_schedule_invalidated") return;

    if (window.MeshLessonsUI?.handleMessage?.(msg)) {
        if (msg.assistantId === "lessons") {
            if (msg.type === "progress") {
                const detail = [msg.className, msg.studentName, msg.counterText]
                    .filter(Boolean)
                    .join(" · ") || "Выполняется";
                upsertAssistantStatus("lessons", {
                    title: getAssistantDisplayName("lessons"),
                    detail,
                    state: "running"
                });
            } else if (msg.type === "paused") {
                const detail = [msg.className, msg.studentName, msg.counterText]
                    .filter(Boolean)
                    .join(" · ") || (msg.isPaused ? "На паузе" : "Выполняется");
                upsertAssistantStatus("lessons", {
                    title: getAssistantDisplayName("lessons"),
                    detail,
                    state: msg.isPaused ? "paused" : "running"
                });
            } else if (msg.type === "context_paused" || msg.type === "route_changed") {
                statusEntriesByAssistant.delete("lessons");
                renderAssistantsStatusBlock();
            } else if (msg.type === "finish" || msg.type === "error") {
                if (msg.isStopped) {
                    scheduleStoppedStatusRemoval("lessons", 2000);
                } else {
                    const isErr = Boolean(msg.isError || msg.type === "error");
                    upsertAssistantStatus("lessons", {
                        title: getAssistantDisplayName("lessons"),
                        detail: isErr
                            ? (msg.summary || "Ошибка")
                            : "Закончен · нажмите для просмотра отчёта",
                        state: isErr ? "error" : "done"
                    });
                }
            }
        }
        return;
    }

    if (msg.type === "skills_class_done" && msg.className) {
        markSkillsClassCompleted(msg.className, msg.profileContext);
        return;
    }

    const assistantId = msg.assistantId || "skills";
    const card = activeAssistants[assistantId];

    if (msg.type === "paused") {
        isTaskPaused = Boolean(msg.isPaused);
        card?.setPausedState(
            isTaskPaused,
            isTaskPaused ? "На паузе" : "Обработка..."
        );
        upsertAssistantStatus(assistantId, {
            title: getAssistantDisplayName(assistantId),
            detail: isTaskPaused ? "На паузе" : "Выполняется",
            state: isTaskPaused ? "paused" : "running"
        });
        return;
    }

    if (msg.type === "progress") {
        const stepParts = [msg.className, msg.studentName].filter(Boolean);
        const counterPart = (msg.current !== undefined && msg.total !== undefined)
            ? `${msg.current} из ${msg.total}`
            : "";
        const briefLine = [stepParts.join(" · "), counterPart].filter(Boolean).join(" · ")
            || (isTaskPaused ? "На паузе" : "Выполняется");
        upsertAssistantStatus(assistantId, {
            title: getAssistantDisplayName(assistantId),
            detail: briefLine,
            state: isTaskPaused ? "paused" : "running"
        });
        if (!card) return;
        card.showRunPanel("neutral");
        if (!isTaskPaused) {
            card.setRunning(true);
            card.refs.status.textContent = "Обработка...";
        }
        if (msg.className !== undefined) card.refs.className.textContent = msg.className;
        if (msg.studentName !== undefined) card.refs.studentName.textContent = msg.studentName;
        if (msg.current !== undefined && msg.total !== undefined) {
            card.refs.counter.textContent = `${msg.current} из ${msg.total}`;
            const pct = msg.total > 0 ? Math.min(100, Math.round((msg.current / msg.total) * 100)) : 0;
            card.refs.barFill.style.width = `${pct}%`;
        }
    } else if (msg.type === "finish" || msg.type === "error") {
        setRunningState(assistantId, false);
        if (!card) return;

        card.setCollapsed(false);
        const isStopped = Boolean(msg.isStopped);
        const isErr = !isStopped && Boolean(msg.isError || msg.type === "error");

        card.showRunPanel(isErr ? "error" : (isStopped ? "neutral" : "success"));
        card.setResultBadge(isStopped ? "paused" : (isErr ? "error" : "success"));

        card.refs.status.textContent = msg.title || (
            isStopped ? "Остановлено" : (isErr ? "Ошибка" : "Готово!")
        );
        if (!isErr && !isStopped) card.refs.barFill.style.width = "100%";

        card.refs.summary.textContent = msg.summary || "";
        card.refs.summary.classList.add("visible");
        card.refs.actions.classList.add("visible");
        if (card.refs.reportBtn) card.refs.reportBtn.hidden = isErr;
        if (isStopped) {
            scheduleStoppedStatusRemoval(assistantId, 2000);
        } else {
            const finishDetail = isErr
                ? (msg.summary || "Ошибка")
                : "Готово · нажмите для просмотра результата";
            upsertAssistantStatus(assistantId, {
                title: getAssistantDisplayName(assistantId),
                detail: finishDetail,
                state: isErr ? "error" : "done"
            });
        }
    }
});

const optionsHelp = document.getElementById("optionsHelp");
if (optionsHelp) {
    const dismissHelp = () => {
        if (optionsHelp.open) optionsHelp.close();
    };
    optionsHelp.querySelector("[data-close-help]").addEventListener("click", dismissHelp);
    optionsHelp.addEventListener("click", event => {
        if (event.target !== optionsHelp) return;
        const rect = optionsHelp.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right ||
            event.clientY < rect.top || event.clientY > rect.bottom) dismissHelp();
    });
    document.querySelectorAll("[data-options-help]").forEach(button => {
        button.addEventListener("click", () => {
            const general = button.dataset.optionsHelp === "module";
            const key = general ? "module-" + activeModalAssistantId : button.dataset.optionsHelp;
            const sections = [...optionsHelp.querySelectorAll("[data-help-for]")];
            if (optionsHelp.open || !sections.some(section => section.dataset.helpFor === key)) return;
            for (const section of sections) section.hidden = section.dataset.helpFor !== key;
            document.getElementById("optionsHelpTitle").textContent = general ? "Об ассистенте" : "О настройках";
            optionsHelp.showModal();
            optionsHelp.querySelector(".assistant-modal-body").scrollTop = 0;
        });
    });
}

const guideDialog = document.getElementById("guideDialog");
const closeGuideBtn = document.getElementById("closeGuideBtn");
const guideVersionBadge = document.getElementById("guideVersionBadge");
if (guideVersionBadge && chrome?.runtime?.getManifest) {
    const manifest = chrome.runtime.getManifest();
    guideVersionBadge.textContent = `v${manifest.version_name || manifest.version}`;
}

document.querySelectorAll("[data-open-guide]").forEach(btn => {
    btn.addEventListener("click", () => {
        if (guideDialog && !guideDialog.open) {
            guideDialog.showModal();
        }
    });
});

closeGuideBtn?.addEventListener("click", () => {
    guideDialog?.close();
});

guideDialog?.addEventListener("click", (e) => {
    if (e.target === guideDialog) {
        guideDialog.close();
    }
});

// ===== Новая навигация: Роли -> Ярлыки -> Окна ассистентов =====
const ROLE_CONFIG = {
    teacher: {
        title: "Учитель",
        tools: [
            { id: "skills", label: "Учебные умения", modalTitle: "Учебные умения" },
            { id: "lessons", label: "Запуск уроков", modalTitle: "Запуск уроков" },
            { id: "metrics", label: "Показатели эффективности", modalTitle: "Показатели эффективности" },
            { id: "no-homework", label: "Без ДЗ", modalTitle: "Без ДЗ" }
        ].filter(tool => tool.id !== "metrics" || chrome.extension?.inIncognitoContext !== true)
    },
    homeroom: {
        title: "Классный руководитель",
        tools: []
    },
    headteacher: {
        title: "Завуч",
        tools: []
    },
    admin: {
        title: "Администратор",
        tools: []
    }
};

function getAssistantIconSvg(assistantId, size = 22) {
    if (assistantId === "no-homework") {
        return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.4 6.7 11 3.8a1.6 1.6 0 0 1 2 0l6.2 5a4 4 0 0 1 1.5 3.1v7.5a1.5 1.5 0 0 1-1.5 1.5h-3.1M5.2 8.5a4.2 4.2 0 0 0-1.9 3.4v7.5a1.5 1.5 0 0 0 1.5 1.5h7.8"/><path d="m8.5 10.5 7 7m0-7-7 7" stroke-width="2.2"/></svg>`;
    }
    if (assistantId === "lessons") {
        return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>`;
    }
    if (assistantId === "metrics") {
        return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19h16"/><rect x="6" y="11" width="3" height="8" rx="1"/><rect x="11" y="7" width="3" height="12" rx="1"/><rect x="16" y="4" width="3" height="15" rx="1"/></svg>`;
    }
    // skills (default)
    return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>`;
}

const dashScreenHome = document.getElementById("dashScreenHome");
const homeDate = document.getElementById("homeDate");
const homeGreeting = document.getElementById("homeGreeting");
if (homeDate && homeGreeting) {
    const format = new Intl.DateTimeFormat("ru-RU", {
        weekday: "long", day: "numeric", month: "long", timeZone: "Europe/Moscow"
    });
    const periods = [
        [5 * 60, "Доброй ночи"],
        [12 * 60, "Доброго утра"],
        [18 * 60, "Доброго дня"],
        [23 * 60, "Доброго вечера"],
        [24 * 60, "Доброй ночи"]
    ];
    let welcomeTimer;
    updateHomeWelcome = () => {
        clearTimeout(welcomeTimer);
        const now = Date.now();
        const { date, minute } = MeshSubjectContext.getMoscowScheduleTime(now);
        const [until, greeting] = periods.find(([end]) => minute < end);
        const message = welcomeName ? `${greeting}, ${welcomeName}!` : `${greeting}!`;
        if (homeGreeting.textContent !== message) homeGreeting.textContent = message;
        if (homeDate.dateTime !== date) {
            const label = format.format(now);
            homeDate.dateTime = date;
            homeDate.textContent = label[0].toUpperCase() + label.slice(1);
        }
        welcomeTimer = setTimeout(updateHomeWelcome, (until - minute) * 60000 - now % 60000 + 50);
    };
    updateHomeWelcome();
    document.addEventListener("visibilitychange", updateHomeWelcome);
    window.addEventListener("pageshow", updateHomeWelcome);
}

const dashScreenRole = document.getElementById("dashScreenRole");
const nexusDashboard = document.getElementById("dashboardRoot");
const roleScreenTitle = document.getElementById("roleScreenTitle");
const roleShortcutsGrid = document.getElementById("roleShortcutsGrid");
const roleEmptyState = document.getElementById("roleEmptyState");
const reportsGrid = document.getElementById("reportsGrid");
const privateReportsHint = document.getElementById("privateReportsHint");
if (privateReportsHint) privateReportsHint.hidden = !isIncognitoPanelContext();
const reportsEmptyState = document.getElementById("reportsEmptyState");
const reportsFooter = document.getElementById("reportsFooter");
const clearReportsBtn = document.getElementById("clearReportsBtn");

const assistantModal = document.getElementById("assistantModal");
const assistantModalTitle = document.getElementById("assistantModalTitle");
const assistantModalHost = document.getElementById("assistantModalHost");
const assistantModalScroll = assistantModalHost?.parentElement;
const assistantModalFooter = document.getElementById("assistantModalFooter");
function syncWindowScrollEdges(host, wrapper) {
    if (!host || !wrapper) return;
    const { scrollTop, scrollHeight, clientHeight } = host;
    wrapper.toggleAttribute("data-scroll-start", scrollTop > 1);
    wrapper.toggleAttribute("data-scroll-end", scrollHeight - clientHeight - scrollTop > 1);
}
const scheduleList = document.getElementById("lessonsList");
function syncScheduleEdges() {
    if (activeModalAssistantId === "lessons") syncWindowScrollEdges(scheduleList, scheduleList);
}
scheduleList?.addEventListener("scroll", syncScheduleEdges, { passive: true });
function syncAssistantScrollEdges() {
    syncScheduleEdges();
    syncWindowScrollEdges(assistantModalHost, assistantModalScroll);
}
assistantModalHost?.addEventListener("scroll", syncAssistantScrollEdges, { passive: true });
const assistantModalResize = typeof ResizeObserver === "function" ? new ResizeObserver(syncAssistantScrollEdges) : null;
if (assistantModalHost) assistantModalResize?.observe(assistantModalHost);
const refreshAssistantModalBtn = document.getElementById("refreshAssistantModalBtn");
const closeAssistantModalBtn = document.getElementById("closeAssistantModalBtn");

let activeModalAssistantId = null;
if (scheduleList && typeof MutationObserver === "function") {
    new MutationObserver(syncScheduleEdges).observe(scheduleList, {
        subtree: true, childList: true, attributeFilter: ["aria-expanded"]
    });
    scheduleList.addEventListener("transitionend", syncScheduleEdges);
}
let activeModalNode = null;
let clearReportsArmed = null;
let clearReportsTimer = null;
let dashboardReturnFocus = null;

function showDashScreen(screenName) {
    if (nexusDashboard) nexusDashboard.dataset.nexusNavigation = screenName;
    if (dashScreenHome) dashScreenHome.hidden = screenName !== "home";
    if (dashScreenRole) dashScreenRole.hidden = screenName !== "role";
    if (screenName === "home" && dashboardReturnFocus) {
        dashboardReturnFocus.focus({ preventScroll: true });
        dashboardReturnFocus = null;
    } else {
        const screen = screenName === "role" ? dashScreenRole : dashScreenHome;
        screen?.querySelector(".kgc-header__title")?.focus({ preventScroll: true });
    }
    resetClearReportsArm();
}

const FAVORITE_ASSISTANTS_STORAGE_KEY = "favoriteAssistants";
const roleFavoritesBlock = document.getElementById("roleFavoritesBlock");
const roleFavoritesGrid = document.getElementById("roleFavoritesGrid");
const roleAllLabel = document.getElementById("roleAllLabel");
const favoriteAssistantModalBtn = document.getElementById("favoriteAssistantModalBtn");

const FAVORITE_SLOT_COUNT = 3;
const FAVORITE_LAYOUT_KEY = "nexusFavoriteSlots:v1:";
const FAVORITE_MIGRATION_KEY = "nexusFavoriteSlots:legacyMigrated:v1";
let favoriteProfile = null;
let favoriteLayouts = {};
let favoriteReady = false;
let favoriteLoading = false;
let favoriteLoadSerial = 0;
let favoriteWritePending = false;
let favoriteDrag = null;
let suppressDragClickUntil = 0;
let currentRoleId = "teacher";
const favoriteNameOrder = new Intl.Collator("ru", { sensitivity: "base" });

const availableRoles = new Set(Object.keys(ROLE_CONFIG));
function favoriteStorage() {
    return isIncognitoPanelContext() ? globalThis.MeshPrivateStorage : chrome.storage.local;
}

function emptyFavoriteSlots() {
    return Array(FAVORITE_SLOT_COUNT).fill(null);
}

function normalizeFavoriteSlots(value, roleId) {
    const valid = new Set((ROLE_CONFIG[roleId]?.tools || []).map(tool => tool.id));
    const seen = new Set();
    return emptyFavoriteSlots().map((_, index) => {
        const id = Array.isArray(value) ? value[index] : null;
        if (!valid.has(id) || seen.has(id)) return null;
        seen.add(id);
        return id;
    });
}

function slotsFor(roleId = currentRoleId, layouts = favoriteLayouts) {
    return normalizeFavoriteSlots(layouts?.[roleId], roleId);
}

function isAssistantFavorite(assistantId) {
    return favoriteReady && Boolean(assistantId) && slotsFor().includes(assistantId);
}

function syncModalFavoriteButton(assistantId = activeModalAssistantId) {
    if (!favoriteAssistantModalBtn) return;
    const isFav = isAssistantFavorite(assistantId);
    favoriteAssistantModalBtn.disabled = !assistantId || !favoriteReady || favoriteWritePending;
    favoriteAssistantModalBtn.classList.toggle("is-favorite", isFav);
    favoriteAssistantModalBtn.setAttribute("aria-pressed", String(isFav));
    favoriteAssistantModalBtn.querySelector("svg")?.setAttribute("fill", isFav ? "currentColor" : "none");
    const label = isFav ? "Убрать из избранного" : "Добавить в избранное";
    favoriteAssistantModalBtn.title = label;
    favoriteAssistantModalBtn.setAttribute("aria-label", label);
}

// Keep the pre-slot array untouched. It has no owner identifier: import only once
// in this storage partition, into the first confirmed profile, and retain overflow.
function migrateFavoriteLayouts(list) {
    const legacy = Array.isArray(list) ? [...new Set(list.filter(id => typeof id === "string"))] : [];
    return Object.fromEntries(Object.keys(ROLE_CONFIG).map(roleId => {
        const allowed = legacy.filter(id => ROLE_CONFIG[roleId].tools.some(tool => tool.id === id));
        return [roleId, normalizeFavoriteSlots(allowed, roleId)];
    }));
}

function favoriteKey(profile = favoriteProfile) {
    return FAVORITE_LAYOUT_KEY + encodeURIComponent(profile);
}

function favoriteLock(fn) {
    return navigator.locks.request("nexus-ui-demo-favorite-slots-v1", fn);
}

function showFavoriteError(message) {
    favoriteNotice.textContent = message;
    favoriteNotice.hidden = !message;
}

function setFavoriteProfile(profileId) {
    const next = profileId == null || !String(profileId).trim() ? null : String(profileId);
    if (next === favoriteProfile && (favoriteReady || favoriteLoading || next === null)) return;
    if (next !== favoriteProfile) {
        closeFavoritePicker();
        clearFavoriteDrag();
        // A modal opened for another confirmed profile must not remain actionable.
        if (favoriteProfile !== null && activeModalAssistantId) closeAssistantModal();
    }
    favoriteProfile = next;
    favoriteLoading = next !== null;
    favoriteReady = false;
    favoriteLayouts = {};
    const serial = ++favoriteLoadSerial;
    showFavoriteError("");
    if (currentRoleId && !dashScreenRole.hidden) renderRoleShortcuts(currentRoleId);
    syncModalFavoriteButton();
    if (next === null) return;
    const key = favoriteKey(next);
    return favoriteLock(async () => {
        const area = favoriteStorage();
        const data = await area.get([key, FAVORITE_MIGRATION_KEY, FAVORITE_ASSISTANTS_STORAGE_KEY]);
        if (serial !== favoriteLoadSerial || next !== favoriteProfile) return null;
        if (data[key] && typeof data[key] === "object" && !Array.isArray(data[key])) return data[key];
        if (!data[FAVORITE_MIGRATION_KEY]) {
            const layouts = migrateFavoriteLayouts(data[FAVORITE_ASSISTANTS_STORAGE_KEY]);
            await area.set({ [key]: layouts, [FAVORITE_MIGRATION_KEY]: true });
            return layouts;
        }
        return {};
    }).then(layouts => {
        if (serial !== favoriteLoadSerial || next !== favoriteProfile || !layouts) return;
        favoriteLayouts = layouts;
        favoriteReady = true;
        if (currentRoleId && !dashScreenRole.hidden) renderRoleShortcuts(currentRoleId);
        syncModalFavoriteButton();
    }).catch(() => {
        if (serial === favoriteLoadSerial) showFavoriteError("Не удалось загрузить избранное.");
    }).finally(() => {
        if (serial === favoriteLoadSerial) favoriteLoading = false;
    });
}

function sameFavoriteSlots(a, b) {
    return a.length === b.length && a.every((id, i) => id === b[i]);
}

// Every action is checked against the exact layout/profile that the user saw.
// Serialize writes across extension panels, then read the current data again.
async function changeFavoriteSlots(roleId, expected, next, focusIndex = null) {
    if (!favoriteReady || favoriteWritePending || !currentIsClassJournal ||
        roleId !== currentRoleId || !favoriteProfile) return false;
    const profile = favoriteProfile;
    const serial = favoriteLoadSerial;
    const key = favoriteKey(profile);
    if (!sameFavoriteSlots(next, normalizeFavoriteSlots(next, roleId))) return false;
    if (sameFavoriteSlots(expected, next)) return true;
    favoriteWritePending = true;
    syncModalFavoriteButton();
    showFavoriteError("");
    try {
        const result = await favoriteLock(async () => {
            const area = favoriteStorage();
            const data = await area.get(key);
            if (serial !== favoriteLoadSerial || profile !== favoriteProfile ||
                roleId !== currentRoleId || !currentIsClassJournal) return null;
            const layouts = data[key] || {};
            if (!sameFavoriteSlots(slotsFor(roleId, layouts), expected)) return { layouts, conflict: true };
            const updated = { ...layouts, [roleId]: next };
            await area.set({ [key]: updated });
            return { layouts: updated, conflict: false };
        });
        if (!result || serial !== favoriteLoadSerial || profile !== favoriteProfile) return false;
        favoriteLayouts = result.layouts;
        if (currentRoleId === roleId && !dashScreenRole.hidden) {
            renderFavoriteSlots(roleId, result.conflict ? null : focusIndex);
        }
        if (result.conflict) showFavoriteError("Избранное изменилось в другом окне. Повторите действие.");
        return !result.conflict;
    } catch {
        if (serial === favoriteLoadSerial) showFavoriteError("Не удалось сохранить избранное. Изменения не применены.");
        return false;
    } finally {
        favoriteWritePending = false;
        syncModalFavoriteButton();
    }
}

// Keep visible stars/slots synchronized with changes from another regular panel.
chrome.storage.onChanged?.addListener((changes, areaName) => {
    if (areaName !== "local" || isIncognitoPanelContext() || !favoriteReady || !favoriteProfile) return;
    const change = changes[favoriteKey()];
    if (!change || favoriteWritePending) return;
    favoriteLayouts = change.newValue || {};
    closeFavoritePicker();
    clearFavoriteDrag();
    if (currentRoleId && !dashScreenRole.hidden) renderFavoriteSlots(currentRoleId);
    syncModalFavoriteButton();
});
// Private IndexedDB has no chrome.storage change event. Refresh on window focus.
window.addEventListener("focus", async () => {
    if (!isIncognitoPanelContext() || !favoriteReady || !favoriteProfile || favoriteWritePending) return;
    const serial = favoriteLoadSerial;
    try {
        const key = favoriteKey();
        const data = await favoriteStorage().get(key);
        if (serial !== favoriteLoadSerial || favoriteWritePending) return;
        const previous = slotsFor();
        favoriteLayouts = data[key] || {};
        if (!sameFavoriteSlots(previous, slotsFor())) {
            closeFavoritePicker();
            clearFavoriteDrag();
            if (currentRoleId && !dashScreenRole.hidden) renderFavoriteSlots(currentRoleId);
            syncModalFavoriteButton();
        }
    } catch { if (serial === favoriteLoadSerial) showFavoriteError("Не удалось обновить избранное."); }
});

// Native modal provides focus trapping, Escape and keyboard navigation. It is
// deliberately separate from the assistant's modal so replacement never closes it.
const favoritePicker = document.createElement("dialog");
favoritePicker.className = "assistant-modal favorite-picker";
favoritePicker.setAttribute("aria-labelledby", "favoritePickerTitle");
favoritePicker.innerHTML = `
    <div class="assistant-modal-header">
        <div class="assistant-modal-actions">
            <button type="button" class="guide-close-btn" data-favorite-close aria-label="Закрыть" title="Закрыть"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m6 6 12 12M18 6 6 18"/></svg></button>
        </div>
    </div>
    <div class="assistant-window-heading">
        <span class="assistant-window-icon" aria-hidden="true"><svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" focusable="false"><path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-2.9-5.6 2.9 1.1-6.2L3 9.6l6.2-.9L12 3Z"/></svg></span>
        <div><h1 id="favoritePickerTitle"></h1></div>
    </div>
    <div class="assistant-window-scroll">
        <div class="assistant-modal-body favorite-picker-body">
            <p class="favorite-picker-message"></p>
            <div class="shortcut-grid favorite-picker-grid"></div>
        </div>
    </div>
    <div class="assistant-window-footer favorite-picker-footer">
        <button type="button" class="btn btn-secondary" data-favorite-close>Закрыть</button>
    </div>`;
document.body.append(favoritePicker);
const favoritePickerBody = favoritePicker.querySelector(".favorite-picker-body");
const favoritePickerScroll = favoritePickerBody.parentElement;
function syncFavoritePickerScrollEdges() {
    syncWindowScrollEdges(favoritePickerBody, favoritePickerScroll);
}
favoritePickerBody.addEventListener("scroll", syncFavoritePickerScrollEdges, { passive: true });
const favoritePickerResize = typeof ResizeObserver === "function" ? new ResizeObserver(syncFavoritePickerScrollEdges) : null;
favoritePickerResize?.observe(favoritePickerBody);
favoritePickerResize?.observe(favoritePicker.querySelector(".favorite-picker-grid"));
const favoriteEmptyHint = document.createElement("p");
favoriteEmptyHint.className = "favorite-empty-hint";
favoriteEmptyHint.textContent = "Нажмите «+» или перетащите ассистента сюда";
favoriteEmptyHint.setAttribute("aria-hidden", "true");
roleFavoritesGrid.append(favoriteEmptyHint);
const favoriteNotice = document.createElement("p");
favoriteNotice.className = "favorite-notice";
favoriteNotice.setAttribute("role", "status");
favoriteNotice.hidden = true;
roleFavoritesBlock.append(favoriteNotice);
let pickerReturnFocus = null;
let pickerFocusSlot = null;
function closeFavoritePicker() {
    if (favoritePicker.open) favoritePicker.close();
}
for (const button of favoritePicker.querySelectorAll("[data-favorite-close]")) {
    button.addEventListener("click", closeFavoritePicker);
}
favoritePicker.addEventListener("click", event => {
    if (event.target === favoritePicker) closeFavoritePicker();
});
favoritePicker.addEventListener("close", () => {
    if (pickerFocusSlot !== null && !dashScreenRole.hidden && !assistantModal.open) {
        roleFavoritesGrid.querySelector(`[data-favorite-slot="${pickerFocusSlot}"]`)?.focus({ preventScroll: true });
    } else if (pickerReturnFocus?.isConnected && !pickerReturnFocus.disabled) {
        pickerReturnFocus.focus({ preventScroll: true });
    }
    pickerFocusSlot = null;
    pickerReturnFocus = null;
});

function openFavoritePicker(index = null, replacementId = null) {
    const roleId = currentRoleId;
    if (!favoriteReady || favoriteWritePending || !currentIsClassJournal || !availableRoles.has(roleId) || favoritePicker.open) return;
    const profile = favoriteProfile;
    const expected = slotsFor(roleId);
    const replacement = replacementId !== null;
    if (replacement && (expected.includes(replacementId) || expected.includes(null))) return;
    if (!replacement && expected[index] !== null) return;
    const tools = ROLE_CONFIG[roleId].tools;
    const choices = replacement ? expected.map(id => tools.find(tool => tool.id === id)).filter(Boolean) :
        tools.filter(tool => !expected.includes(tool.id)).sort((a, b) => favoriteNameOrder.compare(a.label, b.label));
    favoritePicker.querySelector("#favoritePickerTitle").textContent = replacement ? "Избранное заполнено" : "Добавить в избранное";
    const message = favoritePicker.querySelector(".favorite-picker-message");
    message.textContent = replacement ? "Выберите ассистента, которого хотите заменить." :
        choices.length ? "" : "Нет доступных ассистентов.";
    message.hidden = !message.textContent;
    const grid = favoritePicker.querySelector(".favorite-picker-grid");
    grid.classList.toggle("is-replacement", replacement);
    grid.replaceChildren();
    pickerReturnFocus = document.activeElement;
    pickerFocusSlot = replacement ? null : index;
    for (const tool of choices) {
        const button = createShortcutTileElement(tool, { interactive: false });
        button.disabled = false;
        button.addEventListener("click", async () => {
            if (profile !== favoriteProfile || roleId !== currentRoleId || !favoriteReady || favoriteWritePending) return;
            const slot = replacement ? expected.indexOf(tool.id) : index;
            const next = expected.slice();
            next[slot] = replacement ? replacementId : tool.id;
            closeFavoritePicker();
            await changeFavoriteSlots(roleId, expected, next, replacement ? null : slot);
        });
        grid.append(button);
    }
    favoritePicker.showModal();
    favoritePickerBody.scrollTop = 0;
    syncFavoritePickerScrollEdges();
    (grid.querySelector("button") || favoritePicker.querySelector("[data-favorite-close]")).focus({ preventScroll: true });
}

async function toggleFavoriteAssistant(assistantId) {
    const roleId = currentRoleId;
    if (!favoriteReady || favoriteWritePending || !ROLE_CONFIG[roleId]?.tools.some(tool => tool.id === assistantId)) return;
    const expected = slotsFor(roleId);
    const existing = expected.indexOf(assistantId);
    const slot = existing !== -1 ? existing : expected.indexOf(null);
    if (slot === -1) return openFavoritePicker(null, assistantId);
    const next = expected.slice();
    next[slot] = existing === -1 ? assistantId : null;
    await changeFavoriteSlots(roleId, expected, next);
}
favoriteAssistantModalBtn?.addEventListener("click", () => {
    if (activeModalAssistantId) toggleFavoriteAssistant(activeModalAssistantId);
});

function clearFavoriteDrag() {
    if (favoriteDrag) suppressDragClickUntil = performance.now() + 250;
    favoriteDrag = null;
    roleFavoritesGrid.classList.remove("is-drop-ready");
    roleShortcutsGrid.classList.remove("is-unpin-ready", "is-unpin-target");
    roleAllLabel.classList.remove("is-unpin-ready", "is-unpin-target");
    roleAllLabel.textContent = "Все ассистенты";
    for (const node of document.querySelectorAll(".is-favorite-dragging, .is-favorite-drop-target")) {
        node.classList.remove("is-favorite-dragging", "is-favorite-drop-target");
    }
}

// A catalog copy of an already pinned ID is treated as its existing slot.
// This allows moving/swapping it without ever duplicating the ID.
function droppedFavoriteSlots(expected, assistantId, targetIndex, sourceIndex = null) {
    if (!Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex >= FAVORITE_SLOT_COUNT) return expected.slice();
    const from = sourceIndex ?? expected.indexOf(assistantId);
    if (from >= 0 && expected[from] !== assistantId) return expected.slice();
    const next = expected.slice();
    if (from >= 0) next[from] = expected[targetIndex];
    next[targetIndex] = assistantId;
    return next;
}

function attachFavoriteDrag(button, tool, sourceIndex) {
    button.draggable = true;
    button.addEventListener("dragstart", event => {
        if (!favoriteReady || favoriteWritePending || !currentIsClassJournal || button.disabled || !event.dataTransfer) {
            event.preventDefault();
            return;
        }
        clearFavoriteDrag();
        favoriteDrag = { profile: favoriteProfile, roleId: currentRoleId, expected: slotsFor(), id: tool.id, sourceIndex };
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", tool.label);
        roleFavoritesGrid.classList.add("is-drop-ready");
        if (sourceIndex !== null) {
            roleShortcutsGrid.classList.add("is-unpin-ready");
            roleAllLabel.classList.add("is-unpin-ready");
            roleAllLabel.textContent = "Убрать из избранного";
        }
        // Delay dimming until Chromium has captured the native drag image.
        requestAnimationFrame(() => { if (favoriteDrag?.id === tool.id) button.classList.add("is-favorite-dragging"); });
    });
    button.addEventListener("dragend", clearFavoriteDrag);
}

// Dropping a pinned shortcut onto the catalog releases only its original slot.
function unpinnedFavoriteSlots(expected, assistantId, sourceIndex) {
    const next = expected.slice();
    if (Number.isInteger(sourceIndex) && sourceIndex >= 0 && sourceIndex < FAVORITE_SLOT_COUNT &&
        expected[sourceIndex] === assistantId && assistantId !== null) next[sourceIndex] = null;
    return next;
}

function canUnpinFavoriteDrag(drag) {
    return Boolean(drag && Number.isInteger(drag.sourceIndex) && drag.sourceIndex >= 0 &&
        drag.sourceIndex < FAVORITE_SLOT_COUNT && drag.id && drag.expected[drag.sourceIndex] === drag.id &&
        drag.profile === favoriteProfile && drag.roleId === currentRoleId && favoriteReady &&
        currentIsClassJournal && !favoriteWritePending && !dashScreenRole.hidden &&
        !roleShortcutsGrid.hidden && availableRoles.has(drag.roleId));
}

function setCatalogUnpinTarget(active) {
    roleShortcutsGrid.classList.toggle("is-unpin-target", active);
    roleAllLabel.classList.toggle("is-unpin-target", active);
}

for (const target of [roleShortcutsGrid, roleAllLabel]) {
    target.addEventListener("dragover", event => {
        if (!canUnpinFavoriteDrag(favoriteDrag)) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
        roleFavoritesGrid.querySelectorAll(".is-favorite-drop-target").forEach(node => node.classList.remove("is-favorite-drop-target"));
        setCatalogUnpinTarget(true);
    });
    target.addEventListener("dragleave", event => {
        if (!target.contains(event.relatedTarget)) setCatalogUnpinTarget(false);
    });
    target.addEventListener("drop", event => {
        const drag = favoriteDrag;
        if (!canUnpinFavoriteDrag(drag)) return;
        event.preventDefault();
        const next = unpinnedFavoriteSlots(drag.expected, drag.id, drag.sourceIndex);
        clearFavoriteDrag();
        changeFavoriteSlots(drag.roleId, drag.expected, next, drag.sourceIndex);
    });
}

function attachFavoriteDrop(button, index) {
    button.dataset.favoriteSlot = String(index);
    button.addEventListener("dragover", event => {
        if (!favoriteDrag || favoriteDrag.profile !== favoriteProfile || favoriteDrag.roleId !== currentRoleId || button.disabled) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setCatalogUnpinTarget(false);
        roleFavoritesGrid.querySelectorAll(".is-favorite-drop-target").forEach(node => node.classList.remove("is-favorite-drop-target"));
        button.classList.add("is-favorite-drop-target");
    });
    button.addEventListener("dragleave", event => {
        if (!button.contains(event.relatedTarget)) button.classList.remove("is-favorite-drop-target");
    });
    button.addEventListener("drop", event => {
        const drag = favoriteDrag;
        if (!drag || drag.profile !== favoriteProfile || drag.roleId !== currentRoleId || button.disabled) return;
        event.preventDefault();
        const next = droppedFavoriteSlots(drag.expected, drag.id, index, drag.sourceIndex);
        clearFavoriteDrag();
        changeFavoriteSlots(drag.roleId, drag.expected, next, index);
    });
    // Keyboard equivalent for swapping/moving an already pinned assistant.
    button.addEventListener("keydown", event => {
        if (!event.altKey || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
        const expected = slotsFor();
        if (!expected[index]) return;
        const offset = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -3, ArrowDown: 3 }[event.key];
        const target = index + offset;
        if (target < 0 || target >= FAVORITE_SLOT_COUNT) return;
        event.preventDefault();
        changeFavoriteSlots(currentRoleId, expected, droppedFavoriteSlots(expected, expected[index], target, index), target);
    });
}

function createShortcutTileElement(tool, { interactive = true, sourceIndex = null } = {}) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "shortcut-tile";
    btn.disabled = !currentIsClassJournal;
    btn.dataset.assistantId = tool.id;
    btn.innerHTML = `
        <span class="shortcut-icon">
            ${getAssistantIconSvg(tool.id, 45)}
            <span class="shortcut-dot" data-dot-for="${tool.id}"></span>
        </span>
        <span class="shortcut-label">${tool.label}</span>
    `;
    if (interactive) {
        btn.addEventListener("click", event => {
            if (favoriteDrag || (event.detail > 0 && performance.now() < suppressDragClickUntil)) return;
            openAssistantModal(tool.id);
        });
        attachFavoriteDrag(btn, tool, sourceIndex);
    }
    return btn;
}

function createEmptyFavoriteSlot(index) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "shortcut-tile favorite-empty-slot";
    btn.title = "Добавить в избранное";
    btn.setAttribute("aria-label", `Добавить в избранное, позиция ${index + 1}`);
    btn.innerHTML = `<span class="shortcut-icon"><svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></span>`;
    btn.addEventListener("click", event => {
        if (favoriteDrag || (event.detail > 0 && performance.now() < suppressDragClickUntil)) return;
        openFavoritePicker(index);
    });
    return btn;
}

function renderFavoriteSlots(roleId, focusIndex = null) {
    if (!availableRoles.has(roleId)) return;
    const tools = ROLE_CONFIG[roleId].tools;
    roleFavoritesBlock.hidden = !tools.length;
    if (!tools.length) return;
    // Keep the hint mounted so its opacity transition never changes the grid height.
    for (const child of [...roleFavoritesGrid.children]) {
        if (child !== favoriteEmptyHint) child.remove();
    }
    if (!roleFavoritesGrid.contains(favoriteEmptyHint)) roleFavoritesGrid.append(favoriteEmptyHint);
    const slots = slotsFor(roleId);
    const showHint = favoriteReady && currentIsClassJournal && tools.length > 0 && slots.every(id => id === null);
    favoriteEmptyHint.classList.toggle("is-visible", showHint);
    favoriteEmptyHint.setAttribute("aria-hidden", String(!showHint));
    slots.forEach((id, index) => {
        const tool = tools.find(item => item.id === id);
        const button = tool ? createShortcutTileElement(tool, { sourceIndex: index }) : createEmptyFavoriteSlot(index);
        button.disabled = !currentIsClassJournal || !favoriteReady;
        if (tool) {
            button.setAttribute("aria-keyshortcuts", "Alt+ArrowLeft Alt+ArrowRight");
            button.title = `${tool.label} — Alt + ← / → для перемещения`;
        }
        attachFavoriteDrop(button, index);
        roleFavoritesGrid.insertBefore(button, favoriteEmptyHint);
    });
    syncShortcutStatusDots();
    if (focusIndex !== null) {
        const target = roleFavoritesGrid.querySelector(`[data-favorite-slot="${focusIndex}"]`);
        target?.focus({ preventScroll: true });
        target?.classList.add("is-favorite-installed");
        target?.addEventListener("animationend", () => target.classList.remove("is-favorite-installed"), { once: true });
    }
}



function syncShortcutStatusDots() {
    const grids = [roleShortcutsGrid, roleFavoritesGrid].filter(Boolean);
    grids.forEach(grid => {
        grid.querySelectorAll(".shortcut-dot[data-dot-for]").forEach(dot => {
            const id = dot.dataset.dotFor;
            const entry = statusEntriesByAssistant.get(id);
            dot.className = "shortcut-dot";
            if (entry?.state) {
                dot.classList.add(`is-${entry.state}`);
            }
        });
    });
}

function renderRoleShortcuts(roleId = currentRoleId) {
    if (!availableRoles.has(roleId)) return;
    const cfg = ROLE_CONFIG[roleId];
    roleScreenTitle.textContent = cfg.title;
    renderFavoriteSlots(roleId);
    roleShortcutsGrid.replaceChildren();
    const tools = [...cfg.tools].sort((a, b) => favoriteNameOrder.compare(a.label, b.label));
    roleShortcutsGrid.hidden = tools.length === 0;
    roleAllLabel.hidden = !tools.length;
    roleAllLabel.textContent = "Все ассистенты";
    roleEmptyState.hidden = tools.length > 0;
    for (const tool of tools) roleShortcutsGrid.append(createShortcutTileElement(tool));
    syncShortcutStatusDots();
}

function openRoleScreen(roleId) {
    currentRoleId = roleId;
    renderRoleShortcuts(roleId);
    showDashScreen("role");
}

function getAssistantModalNode(assistantId) {
    if (assistantId === "no-homework") return document.getElementById("noHomeworkPanel");
    if (assistantId === "skills") return skillsCard?.element || null;
    if (assistantId === "lessons") return lessonsCard?.element || null;
    if (assistantId === "metrics") return document.getElementById("metricsDashboardSection");
    return null;
}

const footerControls = [];
function openAssistantModal(assistantId) {
    if (!currentIsClassJournal || !assistantModal || !assistantModalHost) return;

    // Если уже открыто другое окно — вернём его узел на место
    if (activeModalNode) restoreModalNodeToStaging();

    const node = getAssistantModalNode(assistantId);
    if (!node) return;

    activeModalAssistantId = assistantId;
    activeModalNode = node;

    if (assistantModalTitle) {
        assistantModalTitle.textContent = getAssistantDisplayName(assistantId);
    }
    const headingIcon = document.getElementById("assistantModalIcon");
    if (headingIcon) headingIcon.innerHTML = getAssistantIconSvg(assistantId, 30);
    const headingDate = document.getElementById("assistantModalDate");
    if (headingDate) {
        headingDate.hidden = assistantId !== "lessons";
        if (!headingDate.hidden) {
            headingDate.textContent = new Intl.DateTimeFormat("ru-RU", {
                weekday: "long", day: "numeric", month: "long", timeZone: "Europe/Moscow"
            }).format(new Date());
        }
    }
    syncModalFavoriteButton(assistantId);

    if (refreshAssistantModalBtn) {
        const refreshTarget = getAssistantRefreshTarget(assistantId);
        refreshAssistantModalBtn.hidden = !refreshTarget;
        if (refreshTarget) {
            const label = refreshTarget.getAttribute("title") || "Обновить";
            refreshAssistantModalBtn.title = label;
            refreshAssistantModalBtn.setAttribute("aria-label", label);
        }
    }

    if (assistantId === "skills") {
        skillsCard?.setOpen(true);
        skillsCard?.setCollapsed(false);
    } else if (assistantId === "lessons") {
        lessonsCard?.setOpen?.(true);
        lessonsCard?.setCollapsed?.(false);
    } else if (assistantId === "metrics") {
        const metricsBody = document.getElementById("metricsAccordionBody");
        metricsBody?.classList.add("is-open");
    }

    assistantModalHost.innerHTML = "";
    assistantModalHost.appendChild(node);
    if (assistantModalFooter) {
        assistantModalFooter.scrollTop = 0;
        for (const control of node.querySelectorAll(".assistant-options, .assistant-run-panel, #skillsControls > .actions, #lessonsControls > .actions, [data-hw-live]")) {
            const anchor = document.createComment("assistant control");
            control.before(anchor);
            footerControls.push({ control, anchor });
            assistantModalFooter.appendChild(control);
        }
    }
    assistantModalResize?.disconnect();
    assistantModalResize?.observe(assistantModalHost);
    assistantModalResize?.observe(node);
    if (assistantId === "lessons" && scheduleList) {
        scheduleList.scrollTop = 0;
        assistantModalResize?.observe(scheduleList);
    }
    assistantModalHost.scrollTop = 0;
    if (assistantId === "no-homework") globalThis.MeshNoHomeworkUI?.open();

    if (!assistantModal.open) {
        assistantModal.showModal();
    }
    syncAssistantScrollEdges();

    if (assistantId === "metrics") {
        window.MeshMetricsUI?.replayGaugeAnimation?.();
    }
}

function restoreModalNodeToStaging() {
    if (optionsHelp?.open) optionsHelp.close();
    for (const { control, anchor } of footerControls.splice(0)) anchor.replaceWith(control);
    assistantModalResize?.disconnect();
    if (activeModalNode && assistantsAccordion) {
        assistantsAccordion.appendChild(activeModalNode);
    }
    activeModalNode = null;
    activeModalAssistantId = null;
    syncModalFavoriteButton(null);
}

function closeAssistantModal() {
    if (optionsHelp?.open) optionsHelp.close();
    if (assistantModal?.open) {
        assistantModal.close();
    } else {
        restoreModalNodeToStaging();
    }
}

function getAssistantRefreshTarget(assistantId) {
    if (assistantId === "no-homework") return document.querySelector("#noHomeworkPanel [data-hw-preview]");
    if (assistantId === "skills") return document.getElementById("skillsClassesRefreshBtn");
    if (assistantId === "lessons") return document.getElementById("lessonsRefreshBtn");
    if (assistantId === "metrics") return document.getElementById("metricsRefreshBtn");
    return null;
}

let modalRefreshSpinTimer = null;
refreshAssistantModalBtn?.addEventListener("click", () => {
    const targetBtn = getAssistantRefreshTarget(activeModalAssistantId);
    if (!targetBtn || targetBtn.disabled) return;
    targetBtn.click();
    refreshAssistantModalBtn.classList.add("is-loading");
    clearTimeout(modalRefreshSpinTimer);
    modalRefreshSpinTimer = setTimeout(() => {
        refreshAssistantModalBtn.classList.remove("is-loading");
    }, 700);
});

closeAssistantModalBtn?.addEventListener("click", closeAssistantModal);
assistantModal?.addEventListener("close", () => {
    if (!assistantModal.open) restoreModalNodeToStaging();
});
assistantModal?.addEventListener("click", (e) => {
    if (e.target === assistantModal) {
        closeAssistantModal();
    }
});

document.querySelectorAll("[data-role-open]").forEach(btn => {
    btn.addEventListener("click", () => {
        dashboardReturnFocus = btn;
        openRoleScreen(btn.dataset.roleOpen);
    });
});

document.getElementById("roleBackBtn")?.addEventListener("click", () => {
    closeFavoritePicker();
    clearFavoriteDrag();
    showDashScreen("home");
});

function showReportsOperationError(message) {
    const countMeta = document.getElementById("reportsCountMeta");
    if (countMeta) {
        countMeta.textContent = `Ошибка: ${message}`;
    }
}

async function deleteReportItem(rep) {
    if (!rep?.id) {
        showReportsOperationError("Отсутствует ID отчёта");
        return;
    }
    try {
        const res = await sendMessageToBackground({
            action: "reports:delete",
            profileContext: reportsViewProfile,
            id: rep.id
        });
        if (!res?.ok) {
            showReportsOperationError(res?.error || "Не удалось удалить отчёт");
            return;
        }
        await refreshLastReportLink();
    } catch (err) {
        showReportsOperationError(err?.message || "Не удалось удалить отчёт");
    }
}

function renderReportsGrid(reports = []) {
    if (!reportsGrid) return;
    reportsGrid.innerHTML = "";

    const list = Array.isArray(reports) ? reports.slice(0, 9) : [];
    const hasReports = list.length > 0;

    reportsGrid.hidden = !hasReports;
    if (reportsEmptyState) reportsEmptyState.hidden = hasReports || !reportsViewProfile;
    if (reportsFooter) reportsFooter.hidden = !hasReports;

    if (!hasReports) return;

    for (const rep of list) {
        const dt = new Date(rep.createdAt || Date.now());
        const dateStr = dt.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" });
        const timeStr = dt.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
        const assistantId = rep.assistantId || "skills";
        let infoText = "Готовый отчёт";
        if (assistantId === "lessons" && rep.summaryStats) {
            const st = rep.summaryStats;
            infoText = `Таймеров: ${st.timerCompleted ?? 0} из ${st.total ?? 0}`;
            if ((st.openFailed ?? 0) > 0) infoText += ` · ошибок: ${st.openFailed}`;
            if ((st.interruptedUnknown ?? 0) > 0) infoText += ` · прервано: ${st.interruptedUnknown}`;
        } else if (assistantId === "no-homework" && rep.homework?.totals) {
            const h = rep.homework;
            infoText = h.mode === "apply" ? `Проставлено: ${h.totals.applied}` : `Пропусков: ${h.totals.candidates}`;
            if (h.code || h.totals.blocked || h.totals.uncertain || h.totals.remaining) infoText += " · требуется проверка";
        } else {
            const classes = rep.summary?.classes ?? 0;
            infoText = classes ? `Классов обработано: ${classes}` : "Готовый отчёт";
        }

        const wrap = document.createElement("div");
        wrap.className = "report-row-wrap";

        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "link-btn report-row-btn";
        const icon = document.createElement("span");
        icon.className = "report-row-icon";
        icon.innerHTML = getAssistantIconSvg(assistantId, 45);
        const info = document.createElement("span");
        info.className = "report-row-info";
        info.append(
            createPanelText("span", "report-row-title", `Отчёт: ${getAssistantDisplayName(assistantId)}`),
            createPanelText("span", "report-row-meta", infoText),
            createPanelText("span", "report-row-date", `${dateStr} · ${timeStr}`)
        );
        btn.append(icon, info);
        btn.addEventListener("click", () => {
            openReportPage(rep.id || null);
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "report-delete-btn";
        delBtn.title = "Удалить отчёт";
        delBtn.setAttribute("aria-label", "Удалить отчёт");
        delBtn.textContent = "✕";
        delBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            deleteReportItem(rep);
        });

        wrap.append(btn, delBtn);
        reportsGrid.appendChild(wrap);
    }
}

function resetClearReportsArm() {
    clearReportsArmed = null;
    clearTimeout(clearReportsTimer);
    if (clearReportsBtn) {
        clearReportsBtn.textContent = "Очистить отчёты";
    }
}

clearReportsBtn?.addEventListener("click", async () => {
    if (!reportsViewProfile) return;
    if (!sameProfileContext(clearReportsArmed, reportsViewProfile)) {
        resetClearReportsArm();
        clearReportsArmed = reportsViewProfile;
        clearReportsBtn.textContent = `Удалить все отчёты (${reportsTotal})?`;
        clearTimeout(clearReportsTimer);
        clearReportsTimer = setTimeout(resetClearReportsArm, 3500);
        return;
    }
    const profileContext = clearReportsArmed;
    resetClearReportsArm();
    try {
        const res = await sendMessageToBackground({ action: "reports:clear", profileContext, expectedTotal: reportsTotal });
        if (!res?.ok) {
            if (res?.code === "HISTORY_CHANGED") await refreshLastReportLink();
            showReportsOperationError(res?.error || "Не удалось очистить отчёты");
            return;
        }
        await refreshLastReportLink();
    } catch (err) {
        showReportsOperationError(err?.message || "Не удалось очистить отчёты");
    }
});
