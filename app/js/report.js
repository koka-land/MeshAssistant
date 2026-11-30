const STATUS_LABELS = {
    success: "Выставлено",
    skipped: "Пропущено",
    no_data: "Нет данных",
    error: "Ошибка"
};

const VALID_STYLES = new Set(["calm", "swiss", "bw", "editorial"]);

let historyList = [];
let currentReport = null;

function pluralizeRu(n, one, few, many) {
    const abs = Math.abs(Number(n) || 0);
    const mod100 = abs % 100;
    if (mod100 >= 11 && mod100 <= 14) return many;
    const mod10 = abs % 10;
    if (mod10 === 1) return one;
    if (mod10 >= 2 && mod10 <= 4) return few;
    return many;
}

function formatDate(iso) {
    return new Date(iso).toLocaleString("ru-RU", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit"
    });
}

function escapeHtml(str) {
    return String(str ?? "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;");
}

function isLessonsReport(report) {
    return Boolean(report && (report.assistantId === "lessons" || Array.isArray(report.lessons)));
}

function getAssistantTitle(report) {
    if (!report) return "";
    if (report.assistant) return report.assistant;
    if (isLessonsReport(report)) return "Запуск уроков";
    return "Учебные умения";
}

function normalizeLessonStatus(lesson) {
    const raw = String(lesson?.status || "").toLowerCase();
    const scenarioAdded = Boolean(lesson?.scenarioAdded) || raw.includes("добавлен сценарий");
    const isConducted = scenarioAdded || raw.includes("проведен") || raw.includes("проведён");
    if (scenarioAdded) {
        return { key: "added", label: "Проведён и добавлен сценарий" };
    }
    if (isConducted) {
        return { key: "conducted", label: "Проведён" };
    }
    return { key: "skipped", label: "Пропущен" };
}

function applyReportStyle(style) {
    const valid = VALID_STYLES.has(style) ? style : "calm";
    document.documentElement.setAttribute("data-style", valid);
    const select = document.getElementById("styleSelect");
    if (select) select.value = valid;
}

function renderHistorySelect() {
    const select = document.getElementById("historySelect");
    if (!historyList.length) {
        select.innerHTML = `<option value="">Нет отчётов</option>`;
        return;
    }
    select.innerHTML = historyList.map((r, idx) => {
        const title = getAssistantTitle(r);
        let suffix = "";
        if (isLessonsReport(r)) {
            const lessons = Array.isArray(r.lessons) ? r.lessons : [];
            const conducted = lessons.filter(l => normalizeLessonStatus(l).key !== "skipped").length;
            const total = r.summaryStats?.total ?? lessons.length;
            suffix = total ? ` · ${conducted} из ${total} ур.` : "";
        } else {
            const disputedCount = r.summary?.disputed ?? 0;
            const disputedWord = pluralizeRu(disputedCount, "спорный", "спорных", "спорных");
            suffix = disputedCount ? ` · ${disputedCount} ${disputedWord}` : "";
        }
        const label = `${formatDate(r.createdAt)} · ${title}${suffix}`;
        return `<option value="${idx}">${escapeHtml(label)}</option>`;
    }).join("");

    const activeIdx = historyList.indexOf(currentReport);
    if (activeIdx >= 0) {
        select.value = String(activeIdx);
    }
}

function renderClassFilter() {
    const select = document.getElementById("classFilter");
    const source = isLessonsReport(currentReport)
        ? (currentReport?.lessons || [])
        : (currentReport?.items || []);
    const classes = [...new Set(source.map(i => i.className || "Без названия"))];
    select.hidden = classes.length <= 1;
    select.innerHTML = `<option value="">Все классы (${classes.length})</option>` +
        classes.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("");
}

function syncControlsForReportType() {
    const onlyDisputedToggle = document.getElementById("onlyDisputedToggle");
    const disputedChip = onlyDisputedToggle?.closest(".filter-chip") || onlyDisputedToggle?.parentElement;
    if (disputedChip) {
        disputedChip.hidden = isLessonsReport(currentReport);
    }
}

function renderLessonsReport(metaEl, summaryEl, contentEl, selectedClass) {
    const lessons = Array.isArray(currentReport.lessons) ? currentReport.lessons : [];
    const stopped = Boolean(currentReport.stopped || currentReport.summaryStats?.stopped);
    const stoppedLabel = stopped ? " · остановлено" : "";
    metaEl.textContent = `${getAssistantTitle(currentReport)} · Фоновый режим · ${formatDate(currentReport.createdAt)}${stoppedLabel}`;

    const totalCount = lessons.length;
    const addedCount = lessons.filter(l => normalizeLessonStatus(l).key === "added").length;
    const conductedCount = lessons.filter(l => normalizeLessonStatus(l).key !== "skipped").length;
    const skippedCount = totalCount - conductedCount;

    const totalLabel = pluralizeRu(totalCount, "Урок", "Урока", "Уроков");

    summaryEl.classList.add("summary-cols-4");
    summaryEl.innerHTML = `
        <div class="stat-item"><span class="stat-value">${totalCount}</span><span class="stat-label">${totalLabel}</span></div>
        <div class="stat-item"><span class="stat-value">${conductedCount}</span><span class="stat-label">Проведено</span></div>
        <div class="stat-item"><span class="stat-value">${addedCount}</span><span class="stat-label">Добавлен сценарий</span></div>
        <div class="stat-item${skippedCount > 0 ? " disputed" : ""}"><span class="stat-value">${skippedCount}</span><span class="stat-label">Пропущено</span></div>
    `;

    const filtered = lessons.filter(item => {
        if (selectedClass && (item.className || "Без названия") !== selectedClass) return false;
        return true;
    });

    if (!filtered.length) {
        contentEl.innerHTML = `<div class="empty-report">Нет уроков для отображения.</div>`;
        return;
    }

    const dayStr = new Date(currentReport.createdAt || Date.now()).toLocaleDateString("ru-RU", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric"
    });
    const filteredConducted = filtered.filter(l => normalizeLessonStatus(l).key !== "skipped").length;

    contentEl.innerHTML = `
        <details class="class-block" open>
            <summary class="class-header">
                <span class="class-title">Расписание на ${escapeHtml(dayStr)}</span>
                <span class="class-meta">
                    ${filtered.length} ур. · проведено ${filteredConducted}
                </span>
            </summary>
            <div class="class-table-card">
                <table class="report-table lessons-report-table">
                    <thead>
                        <tr>
                            <th>Время</th>
                            <th>Класс</th>
                            <th>Предмет</th>
                            <th>Событие</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${filtered.map(lesson => {
                            const timeLabel = lesson.startTime && lesson.endTime
                                ? `${lesson.startTime}–${lesson.endTime}`
                                : (lesson.startTime || "—");
                            const st = normalizeLessonStatus(lesson);
                            const classText = lesson.className || "—";
                            const subjectText = lesson.subjectName || lesson.displayTitle || "Урок";
                            const scenarioHint = st.key === "added" && lesson.scenarioTitle
                                ? `<div class="lesson-scenario-note">${escapeHtml(lesson.scenarioTitle)}</div>`
                                : "";
                            return `
                                <tr class="${st.key === "skipped" ? "row-lesson-skipped" : ""}">
                                    <td class="lesson-time-cell">${escapeHtml(timeLabel)}</td>
                                    <td class="student-cell">${escapeHtml(classText)}</td>
                                    <td>${escapeHtml(subjectText)}${scenarioHint}</td>
                                    <td class="event-cell">
                                        <span class="event-badge ev-${st.key}">
                                            <span class="status-dot st-lesson-${st.key}"></span>
                                            <span>${escapeHtml(st.label)}</span>
                                        </span>
                                    </td>
                                </tr>
                            `;
                        }).join("")}
                    </tbody>
                </table>
            </div>
        </details>
    `;
}

function renderReport() {
    const metaEl = document.getElementById("reportMeta");
    const summaryEl = document.getElementById("reportSummary");
    const contentEl = document.getElementById("reportContent");
    const onlyDisputed = document.getElementById("onlyDisputedToggle").checked;
    const selectedClass = document.getElementById("classFilter").value;

    syncControlsForReportType();

    if (!currentReport) {
        metaEl.textContent = "";
        summaryEl.classList.remove("summary-cols-4");
        summaryEl.innerHTML = "";
        contentEl.innerHTML = `<div class="empty-report">Сохранённых отчётов пока нет.</div>`;
        return;
    }

    if (isLessonsReport(currentReport)) {
        renderLessonsReport(metaEl, summaryEl, contentEl, selectedClass);
        return;
    }

    summaryEl.classList.remove("summary-cols-4");

    const s = currentReport.summary || {};
    const modeLabel = currentReport.mode === "realtime" ? "В реальном времени" : "Фоновый режим";
    const stoppedLabel = currentReport.stopped ? " · остановлено" : "";
    metaEl.textContent = `${getAssistantTitle(currentReport)} · ${modeLabel} · ${formatDate(currentReport.createdAt)}${stoppedLabel}`;

    const classesCount = s.classes ?? 0;
    const disputedCount = s.disputed ?? 0;
    const classLabel = pluralizeRu(classesCount, "Класс", "Класса", "Классов");
    const disputedLabel = pluralizeRu(disputedCount, "Спорный", "Спорных", "Спорных");

    summaryEl.innerHTML = `
        <div class="stat-item"><span class="stat-value">${classesCount}</span><span class="stat-label">${classLabel}</span></div>
        <div class="stat-item"><span class="stat-value">${s.success ?? 0}</span><span class="stat-label">Выставлено</span></div>
        <div class="stat-item"><span class="stat-value">${s.skipped ?? 0}</span><span class="stat-label">Пропущено</span></div>
        <div class="stat-item"><span class="stat-value">${(s.noData ?? 0) + (s.errors ?? 0)}</span><span class="stat-label">Нет данных / ошибки</span></div>
        <div class="stat-item disputed"><span class="stat-value">${disputedCount}</span><span class="stat-label">${disputedLabel}</span></div>
    `;

    const items = (currentReport.items || []).filter(item => {
        if (onlyDisputed && !item.disputed) return false;
        if (selectedClass && (item.className || "Без названия") !== selectedClass) return false;
        return true;
    });

    if (!items.length) {
        contentEl.innerHTML = `<div class="empty-report">${onlyDisputed ? "Спорных записей в этом запуске нет." : "Нет записей для отображения."}</div>`;
        return;
    }

    const groups = new Map();
    for (const item of items) {
        const key = item.className || "Без названия";
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(item);
    }

    const isMultiClass = groups.size > 1;

    contentEl.innerHTML = Array.from(groups.entries()).map(([className, rows]) => {
        const rowDisputedCount = rows.filter(r => r.disputed).length;
        const isOpen = !isMultiClass || onlyDisputed || rowDisputedCount > 0;
        const rowDisputedWord = pluralizeRu(rowDisputedCount, "спорный", "спорных", "спорных");

        return `
            <details class="class-block" ${isOpen ? "open" : ""}>
                <summary class="class-header">
                    <span class="class-title">${escapeHtml(className)}</span>
                    <span class="class-meta">
                        ${rows.length} уч.${rowDisputedCount ? ` · <span class="text-disputed">${rowDisputedCount} ${rowDisputedWord}</span>` : ""}
                    </span>
                </summary>
                <div class="class-table-card">
                    <table class="report-table">
                        <thead>
                            <tr>
                                <th>Ученик</th>
                                <th>Статус</th>
                                <th class="num">Ср. балл</th>
                                <th class="num">Пропуски</th>
                                <th>Комментарий</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${rows.map(row => {
                                const st = escapeHtml(row.status || "skipped");
                                const label = STATUS_LABELS[row.status] || st;
                                return `
                                    <tr class="${row.disputed ? "row-disputed" : ""}">
                                        <td class="student-cell">${escapeHtml(row.student)}</td>
                                        <td class="status-cell"><span class="status-dot st-${st}"></span><span>${escapeHtml(label)}</span></td>
                                        <td class="num">${row.avg != null ? escapeHtml(row.avg) : "—"}</td>
                                        <td class="num">${row.absencePct != null ? `${escapeHtml(row.absencePct)}%` : "—"}</td>
                                        <td class="note-cell">${escapeHtml(row.note || (row.disputed ? "Требует проверки" : "—"))}</td>
                                    </tr>
                                `;
                            }).join("")}
                        </tbody>
                    </table>
                </div>
            </details>
        `;
    }).join("");
}

async function init() {
    const data = await chrome.storage.local.get(["reportHistory", "settings", "reportStyle"]);
    const themeMode = data.settings?.themeMode;
    if (themeMode && themeMode !== "auto") {
        document.documentElement.setAttribute("data-theme", themeMode);
    }

    applyReportStyle(data.reportStyle || "calm");

    historyList = Array.isArray(data.reportHistory) ? data.reportHistory : [];

    const params = new URLSearchParams(window.location.search);
    const requestedId = params.get("id");
    if (requestedId) {
        currentReport = historyList.find(r => String(r.id) === String(requestedId)) || historyList[0] || null;
    } else {
        currentReport = historyList[0] || null;
    }

    renderHistorySelect();
    renderClassFilter();
    renderReport();

    document.getElementById("styleSelect").addEventListener("change", async (e) => {
        const nextStyle = e.target.value;
        applyReportStyle(nextStyle);
        await chrome.storage.local.set({ reportStyle: nextStyle });
    });

    document.getElementById("historySelect").addEventListener("change", (e) => {
        currentReport = historyList[Number(e.target.value)] || null;
        renderClassFilter();
        renderReport();
    });

    document.getElementById("classFilter").addEventListener("change", renderReport);
    document.getElementById("onlyDisputedToggle").addEventListener("change", renderReport);
    document.getElementById("printPdfBtn").addEventListener("click", () => window.print());
}

init();