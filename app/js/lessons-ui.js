(() => {
    if (window.MeshLessonsUI) return;

    let card = null;
    let dateLabelEl = null;
    let listEl = null;
    let refreshBtnEl = null;
    let startBtnEl = null;
    let allDayCheckboxEl = null;
    let autoAttachCheckboxEl = null;
    let openScreenBtnEl = null;
    let requestScheduleFn = null;
    let sendCommandFn = null;
    let sendRunCommandFn = null;
    let loaded = false;
    let loading = false;
    let scheduleRequest = 0;
    let visible = false;
    let isStarting = false;
    let isRunning = false;
    let isPaused = false;
    let lastReportId = null;
    let cachedLessons = [];
    let cachedScheduleIssues = [];
    let cachedMaterialIssues = [];
    let cachedScheduleError = "";
    let cachedScheduleCode = "";
    let cachedDateKey = "";
    let lastTimeStateKey = "";
    let timeRefreshIntervalId = null;

    const { getMoscowScheduleTime, getLessonTimeState } = globalThis.MeshSubjectContext;

    function getTodayDateKey() {
        return getMoscowScheduleTime().date;
    }

    function computeLessonsTimeStateKey(lessons, now = Date.now()) {
        return lessons.map(lesson => getLessonTimeState(lesson, now)).join(",");
    }

    function checkLessonsTimeTransition() {
        if (!loaded) return;
        const todayKey = getTodayDateKey();
        if (cachedDateKey && cachedDateKey !== todayKey) {
            invalidateSchedule();
            if (!visible) requestTodaySchedule(true);
            return;
        }
        if (loading || !cachedLessons.length) return;
        const nextKey = computeLessonsTimeStateKey(cachedLessons);
        if (nextKey !== lastTimeStateKey) {
            renderLessons(cachedLessons);
        }
    }

    function startTimeRefreshLoop() {
        if (timeRefreshIntervalId) return;
        timeRefreshIntervalId = setInterval(checkLessonsTimeTransition, 15000);
    }

    function openReport(reportId = null) {
        const baseUrl = chrome.runtime.getURL("report.html");
        const url = reportId ? `${baseUrl}?id=${encodeURIComponent(String(reportId))}` : baseUrl;
        chrome.tabs.create({ url });
    }

    async function sendBg(message) {
        try {
            return await sendRunCommandFn?.(message) || { ok: false };
        } catch {
            return { ok: false };
        }
    }

    function escapeHtml(str) {
        return String(str ?? "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    function setLoading(isLoading) {
        loading = Boolean(isLoading);
        refreshBtnEl?.classList.toggle("is-loading", loading);
        if (loading && startBtnEl) startBtnEl.disabled = true;
    }

    function setRunningState(running) {
        isRunning = Boolean(running);
        if (!isRunning) {
            isPaused = false;
        }
        if (startBtnEl) {
            startBtnEl.style.display = isRunning ? "none" : "";
            startBtnEl.disabled = isRunning || isStarting;
        }
        card?.setRunning(isRunning);
        if (loaded && cachedLessons.length) {
            renderLessons(cachedLessons);
        } else if (isRunning || isStarting) {
            setControlsDisabledForFinishedDay(true);
        }
    }

    function ensureOpenScreenButton() {
        if (!card?.refs?.actions || openScreenBtnEl) return;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn btn-secondary";
        btn.textContent = "Открыть на экране";
        btn.addEventListener("click", () => {
            sendBg({ action: "lessons_run:open_screen" });
        });
        card.refs.actions.prepend(btn);
        openScreenBtnEl = btn;
    }

    function applySnapshot(snap) {
        if (!card) return;
        if (!snap?.active || !snap.state) {
            if (isRunning) {
                setRunningState(false);
            }
            return;
        }

        const st = snap.state;
        isPaused = Boolean(st.paused);
        setRunningState(true);
        card.setCollapsed(false);
        card.showRunPanel("neutral");
        card.setPausedState(
            isPaused,
            isPaused ? "На паузе" : "В фоновом режиме"
        );
        if (card.refs.className) card.refs.className.textContent = st.classLabel || "";
        if (card.refs.studentName) card.refs.studentName.textContent = st.stageLabel || "";
        if (card.refs.counter) card.refs.counter.textContent = st.counterText || "";
        if (openScreenBtnEl) openScreenBtnEl.disabled = !st.canOpenOnScreen;
        if (card.refs.barFill) {
            const pct = Math.max(0, Math.min(100, Number(st.percent) || 0));
            card.refs.barFill.style.width = `${pct}%`;
        }
        if (card.refs.reportBtn) {
            card.refs.reportBtn.hidden = false;
            card.refs.reportBtn.disabled = true;
        }
        card.refs.actions?.classList.add("visible");
    }

    async function syncActiveRunFromBackground() {
        const res = await sendBg({ action: "lessons_run:state" });
        if (res?.ok) {
            applySnapshot(res);
        }
    }

    function createLessonRow(lesson, { isPast = false, isCurrent = false } = {}) {
        const row = document.createElement("div");
        row.className = `lesson-item${isPast ? " is-past" : ""}${isCurrent ? " is-current" : ""}`;

        const timeLabel = lesson.startTime && lesson.endTime
            ? `${lesson.startTime}–${lesson.endTime}`
            : (lesson.startTime || "");

        const numHtml = lesson.lessonNumber != null
            ? `<span class="lesson-num">${escapeHtml(lesson.lessonNumber)}</span>`
            : "";

        const metaText = timeLabel
            ? `<span class="lesson-time">${escapeHtml(timeLabel)}</span>`
            : "";

        const replacedHtml = lesson.isReplaced
            ? `<span class="lesson-badge-replaced">Замена</span>`
            : "";

        const metaBlock = (numHtml || metaText || replacedHtml)
            ? `<div class="lesson-meta">${numHtml}${metaText}${replacedHtml}</div>`
            : "";

        const isSmart = Boolean(lesson.pickedBySmartPick);
        const tagClass = isSmart
            ? "has-scenario is-smart-pick"
            : (lesson.hasScenario ? "has-scenario" : "no-scenario");
        const tagText = isSmart
            ? "Автоподбор"
            : (lesson.hasScenario ? "Сценарий" : "Нет сценария");
        const title = escapeHtml(lesson.displayTitle || `${lesson.className} · ${lesson.subjectName}`);
        const tooltip = escapeHtml(lesson.lessonName ? `${lesson.displayTitle} — ${lesson.lessonName}` : lesson.displayTitle);

        row.innerHTML = `
            <div class="lesson-main">
                ${metaBlock}
                <span class="lesson-title" title="${tooltip}">${title}</span>
            </div>
            <span class="lesson-tag ${tagClass}">${tagText}</span>
        `;
        return row;
    }

    function setControlsDisabledForFinishedDay(noRemainingLessons) {
        const busy = isRunning || isStarting;
        const shouldReset = Boolean(noRemainingLessons && !busy);
        const disabled = Boolean(noRemainingLessons || busy);
        if (allDayCheckboxEl) {
            if (shouldReset) allDayCheckboxEl.checked = false;
            allDayCheckboxEl.disabled = disabled;
            allDayCheckboxEl.closest(".check-row")?.classList.toggle("is-disabled", disabled);
        }
        if (autoAttachCheckboxEl) {
            if (shouldReset) autoAttachCheckboxEl.checked = false;
            autoAttachCheckboxEl.disabled = disabled;
            autoAttachCheckboxEl.closest(".check-row")?.classList.toggle("is-disabled", disabled);
        }
    }

    function scheduleIssueText(issue) {
        const labels = {
            REGULAR_REPLACEMENT_REVIEW: "Совмещённая замена: связана с основным уроком.",
            SCHEDULE_SLOT_CONFLICT: "Пересечение записей: требуется проверка.",
            SCHEDULE_INTERVAL_UNVERIFIED: "Время урока не подтверждено."
        };
        return typeof issue?.code === "string" && Object.hasOwn(labels, issue.code) ? labels[issue.code] : "";
    }

    function acceptScheduleResult(result) {
        cachedScheduleIssues = Array.isArray(result?.scheduleIssues) ? result.scheduleIssues : [];
        cachedMaterialIssues = [];
        cachedScheduleError = typeof result?.error === "string" ? result.error : "";
        cachedScheduleCode = typeof result?.code === "string" && /^[A-Z_]{1,80}$/.test(result.code) ? result.code : "";
        loaded = !cachedScheduleError && result?.ok !== false;
        cachedDateKey = loaded ? (result?.scheduleDate) : "";
        if (!loaded) cachedLessons = [];
        renderLessons(loaded ? (result?.lessons || []) : [], cachedScheduleError);
    }

    function renderLessons(lessons = [], errorText = cachedScheduleError) {
        if (!listEl) return;

        if (dateLabelEl) {
            const [, month, day] = getTodayDateKey().split("-");
            dateLabelEl.textContent = "Уроки на сегодня (" + day + "." + month + ")";
        }

        if (errorText) {
            listEl.innerHTML = `<div class="lessons-empty">${escapeHtml(errorText)}${cachedScheduleCode ? " (" + escapeHtml(cachedScheduleCode) + ")" : ""}</div>`;
            if (startBtnEl && !isRunning) startBtnEl.disabled = true;
            setControlsDisabledForFinishedDay(true);
            return;
        }

        if (!Array.isArray(lessons) || lessons.length === 0) {
            cachedLessons = [];
            lastTimeStateKey = "";
            listEl.innerHTML = `<div class="lessons-empty">На сегодня уроков не найдено</div>`;
            if (startBtnEl && !isRunning) startBtnEl.disabled = true;
            setControlsDisabledForFinishedDay(true);
            return;
        }

        cachedLessons = lessons;
        const now = Date.now();
        lastTimeStateKey = computeLessonsTimeStateKey(lessons, now);
        const allowWithoutScenario = Boolean(autoAttachCheckboxEl?.checked);

        listEl.innerHTML = "";
        let hasRemainingLessons = false;
        let hasLaunchable = false;

        lessons.forEach((lesson, index) => {
            const state = getLessonTimeState(lesson, now);
            const isPast = state === "past";
            const isCurrent = state === "current";

            if (state === "upcoming" || isCurrent) {
                hasRemainingLessons = true;
                if (lesson.hasScenario || allowWithoutScenario) {
                    hasLaunchable = true;
                }
            }

            const row = createLessonRow(lesson, { isPast, isCurrent });
            for (const issue of cachedScheduleIssues) {
                if (!Array.isArray(issue?.recordIndexes) || !issue.recordIndexes.includes(index)) continue;
                const text = scheduleIssueText(issue);
                if (!text) continue;
                const note = document.createElement("small");
                row.classList.add("has-diagnostic");
                note.className = "lesson-diagnostic";
                note.textContent = text;
                row.appendChild(note);
            }
            listEl.appendChild(row);
        });

        if (cachedMaterialIssues.length) {
            const note = document.createElement("div");
            note.className = "lessons-empty";
            note.textContent = "Причины отказов при чтении материалов: " +
                cachedMaterialIssues.map(issue => issue.code).join(", ");
            listEl.appendChild(note);
        }
        setControlsDisabledForFinishedDay(!hasRemainingLessons);

        if (startBtnEl && !isRunning) {
            startBtnEl.disabled = isStarting || !hasLaunchable;
        }
    }

    async function requestTodaySchedule(force = false) {
        if (!force && (loaded || loading)) return;
        const request = ++scheduleRequest;
        const requestedDay = getTodayDateKey();

        setLoading(true);
        if (listEl && !loaded) {
            listEl.innerHTML = `<div class="lessons-empty">Загрузка расписания…</div>`;
        }

        try {
            const res = await requestScheduleFn?.(Boolean(force));
            if (request !== scheduleRequest) return;
            const day = getTodayDateKey();
            if (requestedDay !== day) {
                acceptScheduleResult({ ok: false });
                return requestTodaySchedule(true);
            }
            if (res?.ok && res.scheduleDate !== day) {
                acceptScheduleResult({
                    ok: false, code: "SCHEDULE_DAY_CHANGED", error: "Дата расписания изменилась."
                });
            } else if (res?.ok && Array.isArray(res.lessons)) {
                acceptScheduleResult(res);
            } else if (res?.error) {
                acceptScheduleResult({ ...res, ok: false });
            } else {
                acceptScheduleResult({ ok: false, error: "Не удалось получить расписание от страницы МЭШ" });
            }
        } catch {
            if (request === scheduleRequest) {
                acceptScheduleResult({ ok: false, error: "Нет связи со страницей МЭШ" });
            }
        } finally {
            if (request === scheduleRequest) setLoading(false);
        }
    }

    function invalidateSchedule() {
        scheduleRequest += 1;
        setLoading(false);
        acceptScheduleResult({ ok: false });
        if (visible) requestTodaySchedule(true);
    }

    async function handleStartClick() {
        if (!card || isRunning || isStarting) return;

        checkLessonsTimeTransition();
        if (loading || cachedDateKey !== getTodayDateKey() || startBtnEl?.disabled) return;

        isStarting = true;
        cachedMaterialIssues = [];
        isPaused = false;
        if (startBtnEl) startBtnEl.disabled = true;

        const allRemaining = Boolean(allDayCheckboxEl?.checked);
        const autoAttach = Boolean(autoAttachCheckboxEl?.checked);

        card.setCollapsed(false);
        card.showRunPanel("neutral");
        card.refs.status.textContent = "В фоновом режиме";
        card.refs.className.textContent = "Подготовка урока...";
        card.refs.studentName.textContent = "Запуск...";
        card.refs.counter.textContent = "Таймер: 10:00";
        card.refs.barFill.style.width = "0%";
        card.refs.summary.classList.remove("visible");
        card.refs.summary.textContent = "";
        card.refs.actions.classList.remove("visible");
        lastReportId = null;
        if (card.refs.reportBtn) {
            card.refs.reportBtn.hidden = false;
            card.refs.reportBtn.disabled = true;
        }

        setRunningState(true);

        try {
            const res = await sendCommandFn?.({
                action: "start_lessons", scheduleDate: cachedDateKey,
                allRemaining,
                autoAttach
            });
            if (res?.ok && res.state) {
                applySnapshot(res);
            } else if (res?.code === "RUN_ALREADY_ACTIVE") {
                await syncActiveRunFromBackground();
            } else if (res && res.ok === false && res.error) {
                handleMessage({
                    assistantId: "lessons",
                    type: "error",
                    title: "Ошибка запуска урока",
                    summary: res.error,
                    code: res.code,
                    isError: true
                });
                requestTodaySchedule(true);
            } else if (!res?.ok) {
                handleMessage({
                    assistantId: "lessons",
                    type: "error",
                    title: "Ошибка запуска урока",
                    summary: "Не удалось запустить урок. Попробуйте ещё раз.",
                    isError: true
                });
                requestTodaySchedule(true);
            }
        } catch (err) {
            handleMessage({
                assistantId: "lessons",
                type: "error",
                title: "Ошибка запуска урока",
                summary: err?.message || "Не удалось связаться со страницей МЭШ.",
                isError: true
            });
            requestTodaySchedule(true);
        } finally {
            isStarting = false;
            if (startBtnEl && !isRunning) {
                renderLessons(cachedLessons);
            }
        }
    }

    function init({ container, onFetchSchedule, onSendCommand, onSendRunCommand, onDismiss }) {
        requestScheduleFn = onFetchSchedule;
        sendCommandFn = onSendCommand;
        sendRunCommandFn = onSendRunCommand;

        const controls = document.getElementById("lessonsControls");
        const cardHost = document.getElementById("lessonsCardHost") || container;
        dateLabelEl = document.getElementById("lessonsDateLabel");
        listEl = document.getElementById("lessonsList");
        refreshBtnEl = document.getElementById("lessonsRefreshBtn");
        startBtnEl = document.getElementById("startLessonsBtn");
        allDayCheckboxEl = document.getElementById("lessonsAllDay");
        autoAttachCheckboxEl = document.getElementById("lessonsAutoAttach");

        if (typeof createAssistantCard === "function" && container) {
            card = createAssistantCard({
                id: "lessons",
                title: "Запуск уроков",
                open: false,
                onTogglePause: (nextPaused) => {
                    isPaused = Boolean(nextPaused);
                    card.setPausedState(
                        isPaused,
                        isPaused ? "На паузе" : "В фоновом режиме"
                    );
                    sendBg({ action: isPaused ? "lessons_run:pause" : "lessons_run:resume" });
                },
                onStop: () => {
                    isPaused = false;
                    sendBg({ action: "lessons_run:stop" });
                },
                onOpenReport: () => openReport(lastReportId),
                onDismiss: () => onDismiss?.()
            });
            cardHost.appendChild(card.element);
            if (controls) {
                card.refs.settingsSlot.appendChild(controls);
            }
            ensureOpenScreenButton();
            if (card.refs.reloadBtn) card.refs.reloadBtn.hidden = true;
            if (card.refs.reportBtn) {
                card.refs.reportBtn.hidden = false;
                card.refs.reportBtn.disabled = true;
            }
        }

        refreshBtnEl?.addEventListener("click", () => {
            requestTodaySchedule(true);
        });

        autoAttachCheckboxEl?.addEventListener("change", () => {
            if (loaded && cachedLessons.length) {
                renderLessons(cachedLessons);
            }
        });

        startBtnEl?.addEventListener("click", handleStartClick);

        window.addEventListener("focus", () => {
            syncActiveRunFromBackground();
            checkLessonsTimeTransition();
        });

        document.addEventListener("visibilitychange", () => {
            if (!document.hidden) {
                checkLessonsTimeTransition();
            }
        });

        startTimeRefreshLoop();
        syncActiveRunFromBackground();

        return card;
    }

    function setVisible(nextVisible) {
        visible = Boolean(nextVisible);
        if (card) {
            card.element.style.display = visible ? "" : "none";
        }
        if (visible) {
            requestTodaySchedule(false);
            checkLessonsTimeTransition();
            syncActiveRunFromBackground();
        }
    }

    function handleMessage(msg) {
        if (!msg) return false;

        if (msg.type === "today_schedule") return true;
        if (msg.type === "lessons_schedule_invalidated") {
            invalidateSchedule();
            return true;
        }

        if (msg.assistantId !== "lessons") return false;
        if (msg.type === "material_diagnostics") {
            cachedMaterialIssues = Array.isArray(msg.materialIssues)
                ? msg.materialIssues.filter(issue => typeof issue?.code === "string" &&
                    /^[A-Z_]{1,80}$/.test(issue.code)).slice(0,100)
                : [];
            if (loaded) renderLessons(cachedLessons);
            return true;
        }
        if (!card) return true;
        if (openScreenBtnEl && typeof msg.canOpenOnScreen === "boolean") {
            openScreenBtnEl.disabled = !msg.canOpenOnScreen;
        }

        if (msg.type === "paused") {
            isPaused = Boolean(msg.isPaused);
            card.setPausedState(
                isPaused,
                isPaused ? "На паузе" : "В фоновом режиме"
            );
            if (msg.className !== undefined) card.refs.className.textContent = msg.className;
            if (msg.studentName !== undefined) card.refs.studentName.textContent = msg.studentName;
            if (msg.counterText !== undefined) card.refs.counter.textContent = msg.counterText;
            if (msg.percent !== undefined) {
                card.refs.barFill.style.width = `${Math.max(0, Math.min(100, Number(msg.percent) || 0))}%`;
            }
            return true;
        }

        if (msg.type === "progress") {
            card.showRunPanel("neutral");
            if (!isPaused) {
                setRunningState(true);
                card.refs.status.textContent = "В фоновом режиме";
            }
            if (msg.className !== undefined) card.refs.className.textContent = msg.className;
            if (msg.studentName !== undefined) card.refs.studentName.textContent = msg.studentName;
            if (msg.counterText !== undefined) card.refs.counter.textContent = msg.counterText;
            if (msg.percent !== undefined) {
                card.refs.barFill.style.width = `${Math.max(0, Math.min(100, Number(msg.percent) || 0))}%`;
            }
            card.refs.actions?.classList.add("visible");
            return true;
        }

        if (msg.type === "route_changed" || msg.type === "context_paused") {
            setRunningState(false);
            if (openScreenBtnEl) openScreenBtnEl.disabled = true;
            card.hideRunPanel();
            return true;
        }

        if (msg.type === "finish" || msg.type === "error") {
            setRunningState(false);
            card.setCollapsed(false);

            const isStopped = Boolean(msg.isStopped);
            const isErr = !isStopped && Boolean(msg.isError || msg.type === "error");

            card.showRunPanel(isErr ? "error" : (isStopped ? "neutral" : "success"));
            card.setResultBadge(isStopped ? "paused" : (isErr ? "error" : "success"));

            card.refs.status.textContent = msg.title || (
                isStopped ? "Остановлено" : (isErr ? "Ошибка" : "Урок был завершён")
            );
            if (openScreenBtnEl) openScreenBtnEl.disabled = true;
            if (isErr || isStopped) {
                card.refs.barFill.style.width = "0%";
                if (card.refs.counter) card.refs.counter.textContent = "";
                if (card.refs.studentName) card.refs.studentName.textContent = "";
                if (msg.protectedStop && card.refs.className) card.refs.className.textContent = "";
            } else {
                card.refs.barFill.style.width = "100%";
                if (card.refs.counter) card.refs.counter.textContent = "Таймер: 00:00";
                if (card.refs.studentName) card.refs.studentName.textContent = "Урок был завершён";
            }
            card.refs.summary.style.whiteSpace = "pre-line";
            const code = typeof msg.code === "string" && /^[A-Z_]{1,80}$/.test(msg.code) ? msg.code : "";
            card.refs.summary.textContent = [msg.summary || "", code].filter(Boolean).join("\n");
            card.refs.summary.classList.add("visible");
            card.refs.actions.classList.add("visible");
            const isCompleted = !isErr && !isStopped;
            if (isCompleted && msg.reportId) {
                lastReportId = msg.reportId;
            }
            if (card.refs.reportBtn) {
                card.refs.reportBtn.hidden = false;
                card.refs.reportBtn.disabled = !isCompleted;
            }
            return true;
        }

        return false;
    }

    window.MeshLessonsUI = {
        init,
        getCard: () => card,
        setVisible,
        requestTodaySchedule,
        syncActiveRunFromBackground,
        handleMessage
    };
})();