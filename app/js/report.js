const STATUS_LABELS = {
    success: "Выставлено",
    skipped: "Пропущено",
    no_data: "Нет данных",
    error: "Ошибка"
};

const LESSON_RESULT_META = Object.freeze({
    timer_completed: { badgeKey: "conducted", rowClass: "" },
    open_failed: { badgeKey: "failed", rowClass: "row-lesson-failed" },
    interrupted_unknown: { badgeKey: "interrupted", rowClass: "row-lesson-interrupted" },
    skipped: { badgeKey: "skipped", rowClass: "row-lesson-skipped" },
    legacy_unknown: { badgeKey: "legacy", rowClass: "row-lesson-skipped" }
});

const VALID_STYLES = new Set(["calm", "swiss", "bw", "editorial"]);

let historyList = [];
let currentReport = null;
let missingRequestedReportId = null;
let reportRequest = 0;

function sendBg(message) {
    return new Promise((resolve) => {
        chrome.runtime.sendMessage(message, (res) => {
            if (chrome.runtime.lastError) {
                resolve({ ok: false, error: chrome.runtime.lastError.message });
                return;
            }
            resolve(res || { ok: false, error: "Нет ответа от background" });
        });
    });
}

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

function isHomeworkReport(report) { return report?.assistantId === "no-homework"; }

function getAssistantTitle(report) {
    if (!report) return "";
    if (report.assistant) return report.assistant;
    if (isLessonsReport(report)) return "Запуск уроков";
    return "Учебные умения";
}

function getLessonResultView(lesson) {
    const technicalResult = lesson?.technicalResult || "legacy_unknown";
    const meta = LESSON_RESULT_META[technicalResult] || LESSON_RESULT_META.legacy_unknown;
    const scenarioPicked = Boolean(lesson?.scenarioPicked);
    const reasonCode = lesson?.reasonCode || lesson?.errorReason || "";

    let label = lesson?.status || "";
    if (!label) {
        switch (technicalResult) {
            case "timer_completed":
                label = scenarioPicked ? "Таймер завершён · сценарий подобран" : "Таймер завершён";
                break;
            case "open_failed":
                label = reasonCode ? `Ошибка открытия (${reasonCode})` : "Ошибка открытия";
                break;
            case "interrupted_unknown":
                label = reasonCode === "USER_STOPPED"
                    ? "Остановлен пользователем (результат неизвестен)"
                    : "Прерван (результат неизвестен)";
                break;
            case "skipped":
                label = reasonCode === "USER_STOPPED"
                    ? "Пропущен (остановлен пользователем)"
                    : "Пропущен";
                break;
            default:
                label = "Неизвестный результат (legacy)";
        }
    }

    const badgeKey = technicalResult === "timer_completed" && scenarioPicked ? "added" : meta.badgeKey;
    return {
        technicalResult,
        badgeKey,
        rowClass: meta.rowClass,
        label,
        scenarioPicked
    };
}

function getLessonsSummary(report) {
    const lessons = Array.isArray(report?.lessons) ? report.lessons : [];
    const s = report?.summaryStats;
    if (s && typeof s.timerCompleted === "number") {
        return {
            total: s.total ?? lessons.length,
            timerCompleted: s.timerCompleted ?? 0,
            openFailed: s.openFailed ?? 0,
            interruptedUnknown: s.interruptedUnknown ?? 0,
            skipped: s.skipped ?? 0,
            legacyUnknown: s.legacyUnknown ?? 0,
            scenarioPicked: s.scenarioPicked ?? 0,
            stopped: Boolean(s.stopped ?? report?.stopped)
        };
    }

    const stats = {
        total: lessons.length,
        timerCompleted: 0,
        openFailed: 0,
        interruptedUnknown: 0,
        skipped: 0,
        legacyUnknown: 0,
        scenarioPicked: 0,
        stopped: Boolean(report?.stopped)
    };
    for (const l of lessons) {
        const res = l?.technicalResult;
        if (res === "timer_completed") stats.timerCompleted += 1;
        else if (res === "open_failed") stats.openFailed += 1;
        else if (res === "interrupted_unknown") stats.interruptedUnknown += 1;
        else if (res === "skipped") stats.skipped += 1;
        else stats.legacyUnknown += 1;
        if (l?.scenarioPicked === true) stats.scenarioPicked += 1;
    }
    return stats;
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
            const st = getLessonsSummary(r);
            suffix = st.total ? ` · тайм. ${st.timerCompleted}/${st.total}` : "";
        } else if (isHomeworkReport(r)) {
            const h = r.homework;
            suffix = h?.mode === "apply" ? ` · проставлено ${h.totals.applied}` : ` · пропусков ${h?.totals?.candidates ?? 0}`;
        } else {
            const disputedCount = r.summary?.disputed ?? 0;
            const disputedWord = pluralizeRu(disputedCount, "спорный", "спорных", "спорных");
            suffix = disputedCount ? ` · ${disputedCount} ${disputedWord}` : "";
        }
        const label = `${formatDate(r.createdAt)} · ${title}${suffix}`;
        return `<option value="${idx}">${escapeHtml(label)}</option>`;
    }).join("");

    const activeIdx = currentReport ? historyList.findIndex(r => String(r.id) === String(currentReport.id)) : -1;
    if (activeIdx >= 0) {
        select.value = String(activeIdx);
    }
}

function renderClassFilter() {
    const select = document.getElementById("classFilter");
    const source = isHomeworkReport(currentReport) ? (currentReport.homework?.rows || []).map(row => ({className: row.group})) : isLessonsReport(currentReport)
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
        disputedChip.hidden = !currentReport || isLessonsReport(currentReport) || isHomeworkReport(currentReport);
    }
}

function renderLessonsReport(metaEl, summaryEl, contentEl, selectedClass) {
    const lessons = Array.isArray(currentReport.lessons) ? currentReport.lessons : [];
    const stats = getLessonsSummary(currentReport);
    const stoppedLabel = stats.stopped ? " · остановлено пользователем" : "";
    const legacyLabel = currentReport.legacyMigrated ? " · старый формат" : "";
    metaEl.textContent = `${getAssistantTitle(currentReport)} · Фоновый режим · ${formatDate(currentReport.createdAt)}${stoppedLabel}${legacyLabel}`;

    const totalLabel = pluralizeRu(stats.total, "Урок", "Урока", "Уроков");
    const issuesCount = stats.openFailed + stats.interruptedUnknown + stats.legacyUnknown;

    summaryEl.classList.add("summary-cols-4");
    summaryEl.innerHTML = `
        <div class="stat-item"><span class="stat-value">${stats.total}</span><span class="stat-label">${totalLabel}</span></div>
        <div class="stat-item"><span class="stat-value">${stats.timerCompleted}</span><span class="stat-label">Таймер завершён</span></div>
        <div class="stat-item"><span class="stat-value">${stats.scenarioPicked}</span><span class="stat-label">Сценарий подобран</span></div>
        <div class="stat-item${issuesCount > 0 ? " disputed" : ""}"><span class="stat-value">${stats.openFailed} / ${stats.interruptedUnknown} / ${stats.skipped}${stats.legacyUnknown > 0 ? ` / ${stats.legacyUnknown}` : ""}</span><span class="stat-label">Ошибки / Прерв. / Проп.${stats.legacyUnknown > 0 ? " / Legacy" : ""}</span></div>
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
    const filteredCompleted = filtered.filter(l => l.technicalResult === "timer_completed").length;

    contentEl.innerHTML = `
        <details class="class-block" open>
            <summary class="class-header">
                <span class="class-title">Расписание на ${escapeHtml(dayStr)}</span>
                <span class="class-meta">
                    ${filtered.length} ур. · таймеров завершено: ${filteredCompleted}
                </span>
            </summary>
            <div class="class-table-card">
                <table class="report-table lessons-report-table">
                    <thead>
                        <tr>
                            <th>Время</th>
                            <th>Класс</th>
                            <th>Предмет</th>
                            <th>Технический результат</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${filtered.map(lesson => {
                            const timeLabel = lesson.startTime && lesson.endTime
                                ? `${lesson.startTime}–${lesson.endTime}`
                                : (lesson.startTime || "—");
                            const view = getLessonResultView(lesson);
                            const classText = lesson.className || "—";
                            const subjectText = lesson.subjectName || lesson.displayTitle || "Урок";
                            const scenarioHint = view.scenarioPicked && lesson.scenarioTitle
                                ? `<div class="lesson-scenario-note">Подобран сценарий: ${escapeHtml(lesson.scenarioTitle)}</div>`
                                : "";
                            const legacyNote = view.technicalResult === "legacy_unknown" && lesson.legacyStatus
                                ? `<div class="lesson-scenario-note">Исходный статус (v1): ${escapeHtml(lesson.legacyStatus)}</div>`
                                : "";
                            return `
                                <tr class="${view.rowClass}">
                                    <td class="lesson-time-cell">${escapeHtml(timeLabel)}</td>
                                    <td class="student-cell">${escapeHtml(classText)}</td>
                                    <td>${escapeHtml(subjectText)}${scenarioHint}${legacyNote}</td>
                                    <td class="event-cell">
                                        <span class="event-badge ev-${view.badgeKey}">
                                            <span class="status-dot st-lesson-${view.badgeKey}"></span>
                                            <span>${escapeHtml(view.label)}</span>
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

function renderHomeworkReport(metaEl, summaryEl, contentEl, selectedGroup) {
    const h = currentReport.homework;
    summaryEl.classList.remove("summary-cols-4");
    if (!h || !h.totals || !Array.isArray(h.rows)) {
        metaEl.textContent = "Без ДЗ";
        summaryEl.textContent = "";
        contentEl.textContent = "Данные отчёта недоступны.";
        return;
    }
    const t = h.totals, date = value => value ? value.split("-").reverse().join(".") : "—";
    const applying = h.mode === "apply";
    metaEl.textContent = `Без ДЗ · ${applying ? "Применение" : "Только чтение"} · ${date(h.from)} — ${date(h.through)} · ${formatDate(currentReport.createdAt)}`;
    const stats = [["Групп",t.groups],["Проверено дат/слотов",t.homework+t.marked+t.candidates+t.blocked],
        ["ДЗ уже задано",t.homework],["Без ДЗ уже есть",t.marked],
        [applying ? "Проставлено" : "Возможных пропусков",applying ? t.applied : t.candidates],["Недоступно",t.blocked]];
    if (applying) stats.push(["Заполнено при перепроверке",t.skipped],["Не подтверждено",t.uncertain],["Не обработано",t.remaining]);
    summaryEl.innerHTML = stats.map(([label,value]) => `<div class="stat-item"><span class="stat-value">${escapeHtml(value)}</span><span class="stat-label">${escapeHtml(label)}</span></div>`).join("");
    const labels = { candidate:"Возможный пропуск", blocked:"Недоступно", applied:"Проставлено", skipped:"Уже заполнено", uncertain:"Не подтверждено", remaining:"Не обработано" };
    const rows = h.rows.filter(row => !selectedGroup || row.group === selectedGroup).sort((a,b) => a.date.localeCompare(b.date) || a.group.localeCompare(b.group,"ru"));
    const note = [!applying ? "Проверка без записи. Изменения в журнал не внесены." : "", h.code ? "Операция завершена не полностью: " + h.code : "", t.blocked ? "Недоступные записи требуют проверки." : ""].filter(Boolean).join(" ");
    contentEl.innerHTML = (note ? `<p class="empty-report">${escapeHtml(note)}</p>` : "") +
        (rows.length ? `<div class="class-table-card"><table class="report-table"><thead><tr><th>Дата</th><th>Группа</th><th>Предмет</th><th>Результат</th></tr></thead><tbody>${rows.map(row => `<tr><td>${escapeHtml(date(row.date))}</td><td>${escapeHtml(row.group)}</td><td>${escapeHtml(row.subject)}</td><td>${escapeHtml(labels[row.status] || "Неизвестно")}</td></tr>`).join("")}</tbody></table></div>` :
        `<div class="empty-report">${selectedGroup ? "Нет записей для выбранной группы." : h.code || t.blocked || t.uncertain || t.remaining ? "Нет подробных записей." : !t.groups ? "Будущие уроки не найдены." : "Дополнительные отметки не нужны."}</div>`);
}

function renderReport() {
    const metaEl = document.getElementById("reportMeta");
    const summaryEl = document.getElementById("reportSummary");
    const contentEl = document.getElementById("reportContent");
    const onlyDisputed = document.getElementById("onlyDisputedToggle").checked;
    const selectedClass = document.getElementById("classFilter").value;

    syncControlsForReportType();

    if (missingRequestedReportId && !currentReport) {
        metaEl.textContent = "Отчёт недоступен";
        summaryEl.classList.remove("summary-cols-4");
        summaryEl.innerHTML = "";
        contentEl.innerHTML = `<div class="empty-report">Запрошенный отчёт не найден или был удалён. Выберите другой отчёт в списке выше.</div>`;
        return;
    }

    if (!currentReport) {
        metaEl.textContent = "";
        summaryEl.classList.remove("summary-cols-4");
        summaryEl.innerHTML = "";
        contentEl.innerHTML = `<div class="empty-report">Сохранённых отчётов пока нет.</div>`;
        return;
    }

    if (isHomeworkReport(currentReport)) {
        renderHomeworkReport(metaEl, summaryEl, contentEl, selectedClass);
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

async function loadReportHistory() {
    const request = ++reportRequest;
    const requestedId = new URLSearchParams(window.location.search).get("id");
    const [list, selected] = await Promise.all([
        sendBg({ action: "reports:list" }),
        requestedId ? sendBg({ action: "reports:get", id: requestedId }) : null
    ]);
    if (request !== reportRequest) return;

    historyList = list?.ok && Array.isArray(list.reports) ? list.reports : [];
    const sameProfile = list?.profileContext && selected?.profileContext &&
        list.profileContext.profileId === selected.profileContext.profileId &&
        list.profileContext.academicYearId === selected.profileContext.academicYearId;
    currentReport = requestedId ? (sameProfile && selected.ok ? selected.report : null) : historyList[0] || null;
    missingRequestedReportId = currentReport ? null : requestedId;
    renderHistorySelect();
    renderClassFilter();
    renderReport();
}

async function init() {
    const prefs = await chrome.storage.local.get(["settings", "reportStyle"]);
    const { themeMode } = globalThis.MeshSettings.normalize(prefs.settings);
    document.documentElement.setAttribute("data-theme", themeMode);

    applyReportStyle(prefs.reportStyle || "calm");
    loadReportHistory();

    document.getElementById("styleSelect").addEventListener("change", async (e) => {
        const nextStyle = e.target.value;
        applyReportStyle(nextStyle);
        await chrome.storage.local.set({ reportStyle: nextStyle });
    });

    document.getElementById("historySelect").addEventListener("change", (e) => {
        missingRequestedReportId = null;
        currentReport = historyList[Number(e.target.value)] || null;
        renderClassFilter();
        renderReport();
    });

    document.getElementById("classFilter").addEventListener("change", renderReport);
    document.getElementById("onlyDisputedToggle").addEventListener("change", renderReport);
    document.getElementById("printPdfBtn").addEventListener("click", () => window.print());
}

chrome.runtime.onMessage.addListener(message => {
    if (message?.type === "mesh_context_changed") {
        reportRequest += 1;
        historyList = [];
        currentReport = null;
        missingRequestedReportId = null;
        renderHistorySelect();
        renderClassFilter();
        renderReport();
        loadReportHistory();
    }
});

init();
