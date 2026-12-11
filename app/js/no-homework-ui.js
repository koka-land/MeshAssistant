/* MA-HW-003: one explicit action, shared assistant card. Derived from Jem's prototype. */
(() => {
    "use strict";
    const root = document.getElementById("noHomeworkPanel");
    if (!root) return;
    const part = name => root.querySelector(`[data-hw-${name}]`);
    const button = part("live"), previewButton = part("preview"), period = part("period");
    const ID = "no-homework";
    const errors = {
        BUSY: "Проверка уже выполняется.",
        CONTEXT_CHANGED: "Контекст или дата изменились. Обновите проверку.",
        PROFILE_CONTEXT_CHANGED: "Активный профиль изменился. Обновите проверку.",
        INCOMPLETE: "Расписание неполное. Запись не продолжается.",
        INVALID_GROUPS: "Выбранная группа недоступна.",
        UNKNOWN_RESULT: "Результат записи неизвестен. Проверьте журнал; автоматический повтор запрещён.",
        UNRESOLVED_WRITE: "Есть неподтверждённая попытка записи. Повтор заблокирован.",
        LOCK_UNAVAILABLE: "Не удалось получить безопасную блокировку записи.",
        PRIVATE_WRITE_UNAVAILABLE: "Запись в режиме инкогнито пока недоступна. Проверка без записи доступна."
    };
    let running = false, generation = 0, activeReadId = null, applying = false;
    let reportId = null, stopping = false;
    const status = (state, detail) => globalThis.upsertAssistantStatus?.(ID, { state, detail });
    const clearStatus = () => globalThis.clearNoHomeworkStatus?.();
    const card = createAssistantCard({
        id: ID, title: "Без ДЗ", open: true,
        onDismiss: clearStatus,
        onOpenReport: () => { if (reportId) globalThis.openReportPage?.(reportId); },
        onStop: async () => {
            if (!running || stopping || !activeReadId) return;
            const readId = activeReadId;
            stopping = true; status("running", "Остановка…");
            try {
                const response = await globalThis.sendMessageToBackground({ target: "content", payload: { action: "stop_no_homework", readId } });
                if (activeReadId !== readId || !running) return;
                if (!response?.ok) throw Error("stop unavailable");
                card.refs.status.textContent = "Остановка после текущего запроса…";
            } catch {
                if (activeReadId !== readId || !running) return;
                stopping = false; card.refs.stopBtn.disabled = false;
                card.refs.status.textContent = "Остановка не подтверждена";
                status("running", "Остановка не подтверждена");
            }
        },
        onReload: () => {
            if (!running && !card.refs.reloadBtn.hidden) {
                globalThis.sendMessageToBackground({ action: "reload_active_tab", meshOnly: true });
            }
        }
    });
    card.refs.header.hidden = true;
    root.append(card.element);
    const format = d => d.split("-").reverse().join(".");
    function syncControls() {
        button.disabled = previewButton.disabled = running;
    }
    function reset() {
        generation++; activeReadId = null; running = false; applying = false; stopping = false; reportId = null;
        period.textContent = "Определяется по расписанию";
        card.setRunning(false); card.hideRunPanel(); clearStatus(); syncControls();
    }
    function start(isApply) {
        running = true; applying = isApply; stopping = false; reportId = null; activeReadId = crypto.randomUUID();
        card.hideRunPanel(); card.showRunPanel("neutral"); card.setRunning(true);
        card.refs.pauseBtn.disabled = true;
        card.refs.status.textContent = "Подготовка";
        card.refs.className.textContent = "Проверка журнала";
        card.refs.studentName.textContent = isApply ? "Проверка и запись" : "Только чтение";
        card.refs.counter.textContent = "—";
        card.refs.barFill.style.width = "0%";
        status("running", "Подготовка"); syncControls();
    }
    function finish(ok, title, detail, stopped = false, didApply = false) {
        running = applying = stopping = false; activeReadId = null; card.setRunning(false);
        card.showRunPanel(stopped ? "neutral" : ok ? "success" : "error"); card.setResultBadge(stopped ? "paused" : ok ? "success" : "error");
        card.refs.status.textContent = title;
        card.refs.summary.textContent = detail; card.refs.summary.classList.add("visible");
        if (ok) card.refs.barFill.style.width = "100%";
        card.refs.reportBtn.hidden = !reportId;
        card.refs.actions.classList.toggle("visible", Boolean(reportId) || didApply);
        card.refs.reloadBtn.hidden = !didApply;
        status(stopped ? "stopped" : ok ? "done" : "error", detail); syncControls();
    }
    function handleProgress(msg) {
        if (!running || stopping || !activeReadId || msg.readId !== activeReadId) return;
        const { phase, done, total } = msg.progress || {};
        if (!Number.isSafeInteger(done) || !Number.isSafeInteger(total) || total < 1 || done < 0 || done > total) return;
        const labels = { schedule: "Загрузка расписания", homework: "Проверка домашнего задания",
            absences: "Проверка домашнего задания", groupDone: "Проверка домашнего задания",
            summary: "Подготовка результата", apply: "Проставление «Без ДЗ»" };
        if (!Object.hasOwn(labels, phase)) return;
        const counter = phase === "summary" ? "Сводка" : `${done} из ${total}`;
        card.refs.status.textContent = labels[phase];
        card.refs.className.textContent = phase === "schedule" ? "Интервалы расписания" :
            phase === "apply" ? "Отметки" : phase === "summary" ? "Сводка" : "Группы";
        card.refs.studentName.textContent = applying ? "Проверка и запись" : "Только чтение";
        card.refs.counter.textContent = counter;
        card.refs.barFill.style.width = `${phase === "summary" ? 0 : 100 * done / total}%`;
        status("running", `${labels[phase]} · ${counter}`);
    }
    function renderPeriod(data) {
        period.textContent = data.through ? format(data.from) + " — " + format(data.through) : "Будущие уроки не найдены";
    }
    async function run(isApply = false) {
        if (running) return;
        const request = ++generation; start(isApply);
        let response;
        try {
            response = await globalThis.sendMessageToBackground({ target: "content", payload: {
                action: isApply ? "apply_no_homework" : "preview_no_homework", readId: activeReadId,
                ...(isApply && { confirmed: true, scope: "all" })
            }});
        } catch { response = { ok: false, code: isApply ? "UNKNOWN_RESULT" : "READ_FAILED" }; }
        if (request !== generation) return;
        reportId = typeof response?.reportId === "string" && response.reportId ? response.reportId : null;
        if (!response?.ok) {
            const code = response?.code || (isApply ? "UNKNOWN_RESULT" : "READ_FAILED");
            if (code === "STOPPED") { finish(false, "Остановлено", "Проверка прервана. Отчёт не сформирован.", true); return; }
            finish(false, "Проверка не завершена", errors[code] || (isApply ? `${errors.UNKNOWN_RESULT} (${code})` : `Операция недоступна (${code}).`));
            return;
        }
        if (isApply) {
            const result = response.result;
            if (!result || !Number.isSafeInteger(result.applied)) {
                finish(false, "Результат неизвестен", errors.UNKNOWN_RESULT); return;
            }
            renderPeriod(result);
            const incomplete = Boolean(result.code || result.blocked || result.uncertain || result.remaining);
            const detail = `Проставлено: ${result.applied}. Уже заполнено при перепроверке: ${result.skipped}.` +
                (result.blocked ? ` Требуют проверки: ${result.blocked}.` : "") +
                (result.uncertain ? ` Не подтверждено: ${result.uncertain}.` : "") +
                (result.remaining ? ` Не обработано: ${result.remaining}.` : "") +
                (result.code ? " " + (errors[result.code] || result.code) : "");
            finish(!incomplete, result.code === "STOPPED" ? "Остановлено" : incomplete ? "Выполнено частично" : result.applied ? "Без ДЗ проставлено" : "Дополнительные отметки не нужны", detail + (reportId ? "" : " Отчёт не сохранён."), result.code === "STOPPED", result.applied > 0);
            return;
        }
        if (!response.preview || !Array.isArray(response.preview.groups)) {
            finish(false, "Проверка не завершена", "Некорректный результат."); return;
        }
        const preview = response.preview;
        renderPeriod(preview);
        const n = preview.groups.reduce((sum,g) => sum + g.candidates,0), blocked = preview.groups.reduce((sum,g) => sum + g.blocked,0);
        card.refs.counter.textContent = `${preview.groups.length} групп`;
        finish(!blocked, "Чтение завершено", `Пропусков: ${n}. Недоступно: ${blocked}. Изменения не внесены.${reportId ? "" : " Отчёт не сохранён."}`);
    }
    button.addEventListener("click", () => run(true));
    previewButton.addEventListener("click", () => run(false));
    globalThis.MeshNoHomeworkUI = Object.freeze({ reset, handleProgress, open: () => { /* Explicit launch only; opening the panel does not create reports. */ } });
    syncControls();
})();
