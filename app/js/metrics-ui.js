(() => {
    if (window.MeshMetricsUI) return;

    const privateContext = globalThis.chrome?.extension?.inIncognitoContext === true;
    let isInitialized = false;
    let isOnMesh = false;
    let profileId;
    let academicYearId;
    let dashboardRequest = 0;
    let isOpen = false;
    let userToggledAccordion = false;
    let activeAssistantsCount = 1;
    let refreshCallback = null;
    let renderedCardsKey = null;

    function isMeshUrl(url = "") {
        return typeof url === "string" && url.startsWith("https://school.mos.ru/");
    }

    function formatPeriodLabel(period) {
        if (!period?.startAt && !period?.endAt) return "Период";
        const fmt = (iso) => {
            if (!iso) return "";
            const d = new Date(iso);
            return Number.isNaN(d.getTime())
                ? iso
                : d.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" });
        };
        const base = `${fmt(period.startAt)} — ${fmt(period.endAt)}`;
        const isActive = window.MeshTeacherMetrics?.isCurrentDateInPeriod?.(period);
        return isActive ? `${base} · текущий` : base;
    }

    function formatRubles(amount) {
        const num = Number(amount) || 0;
        return `${num.toLocaleString("ru-RU")} ₽`;
    }

    function showUpdateTime(period, fetchedAt) {
        const line = document.getElementById("metricsMetaLine");
        if (!line) return;
        const stamp = [period?.updateAt, fetchedAt].find(v => v && Number.isFinite(new Date(v).getTime()));
        line.textContent = stamp ? (stamp === period?.updateAt ? "Обновлено " : "Получено ") +
            new Date(stamp).toLocaleString("ru-RU", {
                day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Moscow"
            }) : "";
    }

    function renderSemiGaugeSvg(actualPct, targetPct) {
        const r = 38;
        const xLeft = 6;
        const xRight = 82;
        const yBase = 46;
        const arcPath = `M ${xLeft} ${yBase} A ${r} ${r} 0 0 1 ${xRight} ${yBase}`;
        const arcLen = Math.PI * r;

        const clampedActual = Math.max(0, Math.min(100, Number(actualPct) || 0));
        const actualOffset = arcLen - (clampedActual / 100) * arcLen;

        const hasTarget = typeof targetPct === "number" && !Number.isNaN(targetPct);
        const clampedTarget = hasTarget ? Math.max(0, Math.min(100, targetPct)) : 0;
        const targetOffset = arcLen - (clampedTarget / 100) * arcLen;

        const targetArcSvg = hasTarget
            ? `
                <path
                    class="metric-semi-target"
                    d="${arcPath}"
                    style="--arc-len:${arcLen.toFixed(2)}"
                    stroke-dasharray="${arcLen.toFixed(2)}"
                    stroke-dashoffset="${targetOffset.toFixed(2)}"
                ></path>
            `
            : "";

        return `
            <svg class="metric-semi-svg" viewBox="0 0 88 52" aria-hidden="true">
                <path class="metric-semi-track" d="${arcPath}"></path>
                ${targetArcSvg}
                <path
                    class="metric-semi-actual"
                    d="${arcPath}"
                    style="--arc-len:${arcLen.toFixed(2)}"
                    stroke-dasharray="${arcLen.toFixed(2)}"
                    stroke-dashoffset="${actualOffset.toFixed(2)}"
                ></path>
            </svg>
        `;
    }

    function renderChartCard(card) {
        const node = document.createElement("div");
        node.className = "metric-chart-card";
        node.classList.toggle("is-done", Boolean(card.success));
        const gauge = document.createElement("div");
        gauge.className = "metric-semi-box";
        gauge.innerHTML = renderSemiGaugeSvg(card.arcPct, card.dotPct);
        const values = document.createElement("div");
        values.className = "metric-semi-values";
        const actual = document.createElement("span");
        actual.className = "metric-actual-val";
        actual.textContent = card.actualText;
        values.append(actual);
        if (card.thresholdText) {
            const threshold = document.createElement("span");
            threshold.className = "metric-threshold-val";
            threshold.textContent = card.thresholdText;
            values.append(threshold);
        }
        const caption = document.createElement("div");
        caption.className = "metric-card-caption";
        caption.textContent = card.title;
        gauge.append(values);
        node.append(gauge, caption);
        return node;
    }

    function renderBonusBlock(allowance) {
        if (!allowance) return "";
        return `
            <div class="metrics-bonus-box">
                <span class="metrics-bonus-label">Примерная надбавка</span>
                <span class="metrics-bonus-sum">${formatRubles(allowance.estimatedAmount)} / ${formatRubles(allowance.maxAmount)}</span>
            </div>
        `;
    }

    function replayGaugeAnimation() {
        const grids = ["metricsMandatoryGrid", "metricsAdditionalGrid"]
            .map(id => document.getElementById(id))
            .filter(grid => grid?.firstElementChild && grid.getClientRects().length);
        if (!grids.length) return;

        grids.forEach(grid => grid.classList.add("is-animating"));
        // Commit the starting stroke before restoring the CSS transition.
        grids.forEach(grid => {
            const arc = grid.querySelector(".metric-semi-actual");
            if (arc) void getComputedStyle(arc).strokeDashoffset;
        });
        grids.forEach(grid => grid.classList.remove("is-animating"));
    }

    function applyAccordionState() {
        const sectionEl = document.getElementById("metricsDashboardSection");
        const triggerBtn = document.getElementById("metricsAccordionBtn");
        const bodyEl = document.getElementById("metricsAccordionBody");

        if (!sectionEl) return false;
        sectionEl.style.display = isOnMesh ? "" : "none";

        if (!isOnMesh || !triggerBtn || !bodyEl) return false;

        const wasOpen = isOpen;
        if (!userToggledAccordion) {
            isOpen = activeAssistantsCount <= 1;
        }

        triggerBtn.setAttribute("aria-expanded", String(isOpen));
        bodyEl.classList.toggle("is-open", isOpen);

        const chevron = triggerBtn.querySelector(".accordion-chevron");
        if (chevron) {
            chevron.textContent = isOpen ? "▴" : "▾";
        }


        return !wasOpen && isOpen;
    }

    function setAccordionOpen(open, { byUser = false } = {}) {
        if (byUser) {
            userToggledAccordion = true;
        }
        const becameOpen = !isOpen && Boolean(open);
        isOpen = Boolean(open);
        applyAccordionState();

        if (becameOpen) {
            replayGaugeAnimation();
        }
    }

    async function renderDashboard(overrideRawState = null, { animate = false, animateIfChanged = false } = {}) {
        const request = ++dashboardRequest;
        const becameOpen = applyAccordionState();
        if (!isOnMesh) return;

        const periodLabel = document.getElementById("metricsPeriodLabel");
        const mandatoryGrid = document.getElementById("metricsMandatoryGrid");
        const additionalGrid = document.getElementById("metricsAdditionalGrid");
        const bonusContainer = document.getElementById("metricsBonusBox");
        const stateBox = document.getElementById("metricsStateBox");

        if (!mandatoryGrid || !additionalGrid || !window.MeshMetricsAssistant) return;

        const owner = profileId;
        const year = academicYearId;
        const model = await window.MeshMetricsAssistant.getDashboardModel(overrideRawState, owner, year);
        if (!isOnMesh || request !== dashboardRequest) return;

        if (!model.hasData) {
            if (periodLabel) periodLabel.textContent = "Период недоступен";
            showUpdateTime(null);
            renderedCardsKey = null;
            mandatoryGrid.innerHTML = "";
            additionalGrid.innerHTML = "";
            if (bonusContainer) bonusContainer.innerHTML = "";
            if (stateBox) {
                stateBox.textContent =
                    model.lastError ||
                    "Что-то пошло не так — данные показателей не загружены. Обновите страницу и попробуйте ещё раз.";
                stateBox.style.display = "block";
            }
            return;
        }

        const activePeriod = model.periods[model.selectedPeriodIndex] || model.periods[0];
        if (periodLabel) {
            periodLabel.textContent = formatPeriodLabel(activePeriod);
        }
        showUpdateTime(activePeriod, model.fetchedAt);

        if (stateBox) {
            stateBox.textContent = model.lastError || "";
            stateBox.style.display = model.lastError ? "block" : "none";
        }

        const cardsKey = JSON.stringify([model.mandatoryCards, model.additionalCards]);
        const cardsChanged = cardsKey !== renderedCardsKey;
        if (cardsChanged) {
            mandatoryGrid.replaceChildren(...model.mandatoryCards.map(renderChartCard));
            additionalGrid.replaceChildren(...model.additionalCards.map(renderChartCard));
            renderedCardsKey = cardsKey;
        }
        if (bonusContainer) {
            bonusContainer.innerHTML = renderBonusBlock(model.allowance);
        }

        if (animate || becameOpen || (animateIfChanged && cardsChanged)) {
            replayGaugeAnimation();
        }
    }


    let isScreenMode = false;

    function setScreenMode(enabled = false) {
        isScreenMode = Boolean(enabled);
        if (isScreenMode && isOnMesh) {
            isOpen = true;
            const becameOpen = applyAccordionState();
            renderDashboard(null, { animate: becameOpen });
        }
    }

    function setPageContext({ url = "", isMesh, assistantsCount, forceSync = false, profileId: nextProfileId, academicYearId: nextYear } = {}) {
        if (profileId !== nextProfileId || academicYearId !== nextYear) {
            dashboardRequest += 1;
            renderedCardsKey = null;
            for (const id of ["metricsMandatoryGrid", "metricsAdditionalGrid", "metricsBonusBox", "metricsMetaLine", "metricsPeriodLabel", "metricsStateBox"]) {
                document.getElementById(id)?.replaceChildren();
            }
        }
        profileId = nextProfileId;
        academicYearId = nextYear;
        const prevOnMesh = isOnMesh;
        const prevCount = activeAssistantsCount;

        isOnMesh = !privateContext && (typeof isMesh === "boolean" ? isMesh : isMeshUrl(url));
        if (typeof assistantsCount === "number" && assistantsCount > 0) {
            activeAssistantsCount = assistantsCount;
        }

        if (!isOnMesh) {
            userToggledAccordion = false;
            isOpen = false;
            applyAccordionState();
            return;
        }

        if (!prevOnMesh || prevCount !== activeAssistantsCount) {
            userToggledAccordion = false;
        }

        const becameOpen = applyAccordionState();
        renderDashboard(null, { animate: becameOpen });
        refreshCallback?.(Boolean(forceSync));
    }

    function initMetricsUI({ onRefreshRequest } = {}) {
        if (privateContext) {
            applyAccordionState();
            return;
        }
        refreshCallback = onRefreshRequest || null;

        if (isInitialized) {
            renderDashboard();
            return;
        }
        isInitialized = true;

        const accordionBtn = document.getElementById("metricsAccordionBtn");
        const refreshBtn = document.getElementById("metricsRefreshBtn");

        accordionBtn?.addEventListener("click", () => {
            setAccordionOpen(!isOpen, { byUser: true });
        });

        refreshBtn?.addEventListener("click", async () => {
            refreshBtn.classList.add("is-loading");
            replayGaugeAnimation();
            try {
                if (refreshCallback) {
                    await refreshCallback(true);
                } else if (window.MeshMetricsAssistant?.refreshMetrics) {
                    await window.MeshMetricsAssistant.refreshMetrics(true);
                }
            } finally {
                setTimeout(() => {
                    refreshBtn.classList.remove("is-loading");
                }, 600);
            }
        });

        if (chrome?.storage?.onChanged) {
            chrome.storage.onChanged.addListener((changes, area) => {
                if (area === "local" && changes.teacherMetrics) {
                    renderDashboard(changes.teacherMetrics.newValue, { animateIfChanged: true });
                }
            });
        }

        applyAccordionState();
    }

    window.MeshMetricsUI = {
        isMeshUrl,
        setAccordionOpen,
        setPageContext,
        renderDashboard,
        replayGaugeAnimation,
        initMetricsUI
    };
})();
