function createAssistantCard({
    id,
    title,
    open = false,
    onTogglePause,
    onStop,
    onReload,
    onOpenReport,
    onDismiss
}) {
    const card = document.createElement("section");
    card.className = `assistant-card${open ? " is-open" : ""}`;
    card.dataset.assistant = id;

    card.innerHTML = `
        <button type="button" class="assistant-card-header" aria-expanded="${open}">
            <span class="assistant-card-title-wrap">
                <span class="assistant-card-title">${title}</span>
                <span class="assistant-card-badge is-hidden" data-role="badge"></span>
            </span>
            <span class="assistant-card-chevron" aria-hidden="true">▾</span>
        </button>

        <div class="assistant-card-body">
            <div class="assistant-settings-slot" data-role="settingsSlot"></div>

            <div class="assistant-run-panel neutral" data-role="runPanel">
                <div class="run-top-row">
                    <span class="run-status" data-role="status">Ожидание</span>
                    <div class="run-controls">
                        <button type="button" class="player-btn" data-role="pauseBtn" title="Пауза" aria-label="Пауза" disabled>
                            <svg class="icon-pause" viewBox="0 0 16 16" width="13" height="13" fill="currentColor" aria-hidden="true">
                                <rect x="3.5" y="2.5" width="3" height="11" rx="0.8"/>
                                <rect x="9.5" y="2.5" width="3" height="11" rx="0.8"/>
                            </svg>
                            <svg class="icon-play" viewBox="0 0 16 16" width="13" height="13" fill="currentColor" aria-hidden="true" hidden>
                                <polygon points="4.2,2.6 13.2,8 4.2,13.4"/>
                            </svg>
                        </button>
                        <button type="button" class="player-btn player-btn-stop" data-role="stopBtn" title="Остановить" aria-label="Остановить" disabled>
                            <svg viewBox="0 0 16 16" width="12" height="12" fill="currentColor" aria-hidden="true">
                                <rect x="3.5" y="3.5" width="9" height="9" rx="1.2"/>
                            </svg>
                        </button>
                        <button type="button" class="player-btn panel-collapse-btn" data-role="collapseBtn" aria-expanded="true" title="Свернуть" aria-label="Свернуть">
                            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                <path d="m6 9 6 6 6-6"/>
                            </svg>
                        </button>
                        <button type="button" class="player-btn" data-role="dismissBtn" title="Закрыть" aria-label="Закрыть" disabled>
                            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">
                                <path d="m6 6 12 12M18 6 6 18"/>
                            </svg>
                        </button>
                    </div>
                </div>

                <div class="run-details" data-role="details">
                    <div class="run-class" data-role="className">Подготовка...</div>
                    <div class="panel-meta">
                        <span class="panel-student" data-role="studentName">—</span>
                        <span class="panel-counter" data-role="counter">0 из 0</span>
                    </div>
                </div>

                <div class="bar-track">
                    <div class="bar-fill" data-role="barFill" style="width: 0%;"></div>
                </div>

                <div class="panel-summary" data-role="summary"></div>
                <div class="panel-actions" data-role="actions">
                    <button type="button" class="btn btn-secondary" data-role="reloadBtn">
                        Обновить страницу
                    </button>
                    <button type="button" class="btn btn-secondary" data-role="reportBtn" hidden>
                        Открыть отчёт
                    </button>
                </div>
                <div class="assistant-report-slot" data-role="reportSlot"></div>
            </div>
        </div>
    `;

    const refs = {
        card,
        header: card.querySelector(".assistant-card-header"),
        badge: card.querySelector('[data-role="badge"]'),
        settingsSlot: card.querySelector('[data-role="settingsSlot"]'),
        runPanel: card.querySelector('[data-role="runPanel"]'),
        status: card.querySelector('[data-role="status"]'),
        pauseBtn: card.querySelector('[data-role="pauseBtn"]'),
        pauseIcon: card.querySelector(".icon-pause"),
        playIcon: card.querySelector(".icon-play"),
        stopBtn: card.querySelector('[data-role="stopBtn"]'),
        collapseBtn: card.querySelector('[data-role="collapseBtn"]'),
        dismissBtn: card.querySelector('[data-role="dismissBtn"]'),
        details: card.querySelector('[data-role="details"]'),
        className: card.querySelector('[data-role="className"]'),
        studentName: card.querySelector('[data-role="studentName"]'),
        counter: card.querySelector('[data-role="counter"]'),
        barFill: card.querySelector('[data-role="barFill"]'),
        summary: card.querySelector('[data-role="summary"]'),
        actions: card.querySelector('[data-role="actions"]'),
        reloadBtn: card.querySelector('[data-role="reloadBtn"]'),
        reportSlot: card.querySelector('[data-role="reportSlot"]'),
        reportBtn: card.querySelector('[data-role="reportBtn"]')
    };

    let isPaused = false;
    let isCollapsed = false;

    function setBadge(text = "", variantClass = "") {
        const trimmed = String(text || "").trim();
        if (!trimmed) {
            refs.badge.className = "assistant-card-badge is-hidden";
            refs.badge.textContent = "";
            return;
        }
        refs.badge.className = variantClass
            ? `assistant-card-badge ${variantClass}`
            : "assistant-card-badge";
        refs.badge.textContent = trimmed;
    }

    function setOpen(nextOpen) {
        const val = Boolean(nextOpen);
        card.classList.toggle("is-open", val);
        refs.header.setAttribute("aria-expanded", String(val));
    }

    function setPaused(paused) {
        isPaused = Boolean(paused);
        refs.pauseBtn.classList.toggle("is-paused", isPaused);
        refs.pauseBtn.title = isPaused ? "Продолжить" : "Пауза";
        refs.pauseBtn.setAttribute("aria-label", isPaused ? "Продолжить" : "Пауза");
        if (refs.pauseIcon) refs.pauseIcon.style.display = isPaused ? "none" : "block";
        if (refs.playIcon) refs.playIcon.style.display = isPaused ? "block" : "none";
    }

    function setCollapsed(collapsed) {
        isCollapsed = Boolean(collapsed);
        refs.details.style.display = isCollapsed ? "none" : "block";
        refs.collapseBtn.setAttribute("aria-expanded", String(!isCollapsed));
        refs.collapseBtn.title = isCollapsed ? "Развернуть" : "Свернуть";
        refs.collapseBtn.setAttribute("aria-label", refs.collapseBtn.title);
    }

    refs.header.addEventListener("click", () => {
        setOpen(!card.classList.contains("is-open"));
    });

    refs.pauseBtn.addEventListener("click", () => {
        onTogglePause?.(!isPaused);
    });

    refs.stopBtn.addEventListener("click", () => {
        refs.pauseBtn.disabled = true;
        refs.stopBtn.disabled = true;
        refs.status.textContent = "Остановка...";
        onStop?.();
    });

    refs.collapseBtn.addEventListener("click", () => {
        setCollapsed(!isCollapsed);
    });

    refs.reloadBtn.addEventListener("click", () => {
        onReload?.();
    });

    refs.reportBtn.addEventListener("click", () => {
        onOpenReport?.();
    });

    refs.dismissBtn.addEventListener("click", () => {
        if (refs.dismissBtn.disabled) return;
        hideRunPanel();
        onDismiss?.();
    });

    function showRunPanel(variant = "neutral") {
        refs.runPanel.classList.remove("neutral", "success", "error");
        refs.runPanel.classList.add("visible", variant);
    }

    function hideRunPanel() {
        refs.runPanel.classList.remove("visible", "neutral", "success", "error");
        refs.summary.classList.remove("visible");
        refs.summary.textContent = "";
        refs.actions.classList.remove("visible");
        refs.reportBtn.hidden = true;
        refs.barFill.style.width = "0%";
        setPaused(false);
        setCollapsed(false);
        refs.pauseBtn.disabled = true;
        refs.stopBtn.disabled = true;
        refs.dismissBtn.disabled = true;
        setBadge("", "");
    }

    function setRunning(running) {
        refs.pauseBtn.disabled = !running;
        refs.stopBtn.disabled = !running;
        refs.dismissBtn.disabled = Boolean(running);
        if (running) {
            setOpen(true);
            setPaused(false);
            setBadge("Идёт", "is-running");
        }
    }

    function setPausedState(paused, statusText = "На паузе") {
        setPaused(paused);
        setBadge(paused ? "Пауза" : "Идёт", paused ? "is-paused" : "is-running");
        refs.status.textContent = paused ? statusText : "Обработка...";
    }

    function setResultBadge(state) {
        if (state === "paused") {
            setBadge("Остановлено", "is-paused");
        } else if (state === "error") {
            setBadge("Ошибка", "is-error");
        } else if (state === "success") {
            setBadge("Готово", "is-success");
        } else {
            setBadge("", "");
        }
    }

    return {
        element: card,
        refs,
        setOpen,
        setCollapsed,
        showRunPanel,
        hideRunPanel,
        setRunning,
        setPausedState,
        setBadge,
        setResultBadge
    };
}
