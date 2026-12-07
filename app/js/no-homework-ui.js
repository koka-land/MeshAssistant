/* MA-HW-002. Shared assistant status UI; live preview is read-only. Derived from Jem's prototype. */
(() => {
    "use strict";
    const root = document.getElementById("noHomeworkPanel");
    if (!root) return;
    const part = name => root.querySelector(`[data-hw-${name}]`);
    const demo = part("demo"), live = part("live"), controls = part("controls"), period = part("period");
    const note = part("note");
    const all = part("all"), groups = part("groups"), check = part("check");
    const confirm = part("confirm"), apply = part("apply"), summary = part("summary");
    const confirmation = part("confirmation"), gapsPanel = part("gaps");
    const ID = "no-homework";
    const errors = {
        BUSY: "Демонстрация уже выполняется.",
        CONTEXT_CHANGED: "Контекст или дата изменились. Откройте демо заново.",
        INVALID_RANGE: "Граница расписания не подтверждена.",
        INVALID_GROUPS: "Выберите хотя бы одну группу.",
        INCOMPLETE: "Расписание неполное.",
        READ_FAILED: "Чтение расписания не удалось.",
        INVALID_RECORD: "Обнаружена противоречивая запись расписания.",
        UNKNOWN_HOMEWORK: "Состояние ДЗ не подтверждено.",
        CONFIRMATION_REQUIRED: "Проверьте расписание и подтвердите применение.",
        UNKNOWN_RESULT: "Результат попытки неизвестен. Повтор заблокирован."
    };
    let simulation = null, fixture = null, running = false, paused = false, stopping = false;
    let livePreview = null, generation = 0, activeReadId = null;
    let completed = 0, total = 0, currentGroup = "", currentDate = "";
    const status = (state, detail) => globalThis.upsertAssistantStatus?.(ID, { state, detail });
    const clearStatus = () => globalThis.clearNoHomeworkStatus?.();
    const card = createAssistantCard({
        id: ID, title: "Без ДЗ", open: true,
        onTogglePause(next) {
            if (!running || stopping) return;
            paused = next;
            card.setPausedState(paused, "На паузе (демо)");
            if (!paused) card.refs.status.textContent = "Имитация...";
            publishProgress();
        },
        onStop() {
            if (!running) return;
            stopping = true; paused = false; simulation?.stop();
            status("running", "Остановка (демо)...");
        },
        onDismiss: clearStatus,
        onReload: () => { if (!running) reset(); }
    });
    card.refs.header.hidden = true;
    card.refs.reloadBtn.textContent = "Сбросить";
    root.append(card.element);

    function publishProgress() {
        const label = [currentGroup, currentDate, `${completed} из ${total}`].filter(Boolean).join(" · ");
        status(paused ? "paused" : "running", `${paused ? "Пауза" : "Демо"} · ${label}`);
    }

    function setRunning(value) {
        running = value;
        all.disabled = check.disabled = confirm.disabled = demo.disabled = live.disabled = value;
        groups.querySelectorAll("input").forEach(input => { input.disabled = value || all.checked; });
        apply.disabled = value || !confirm.checked || confirmation.hidden;
        card.setRunning(value);
    }

    function invalidatePreview() {
        simulation?.clearPreview();
        confirmation.hidden = true; confirm.checked = false; apply.disabled = true;
        summary.textContent = "";
    }

    function reset() {
        generation++; livePreview = null; activeReadId = null;
        gapsPanel.hidden = true; gapsPanel.replaceChildren();
        simulation?.close(); simulation = null; fixture = null;
        paused = stopping = false;
        controls.hidden = true; check.hidden = false; check.textContent = "Проверить"; groups.replaceChildren();
        invalidatePreview(); setRunning(false); card.hideRunPanel(); clearStatus();
    }

    demo.addEventListener("click", () => {
        reset();
        note.textContent = "Синтетическое расписание. Текущий день и отмены исключены. Только имитация.";
        fixture = globalThis.MeshNoHomework.example();
        simulation = globalThis.MeshNoHomework.createSimulation(fixture, {
            pause: async () => {
                await new Promise(resolve => setTimeout(resolve, 120));
                while (paused && !stopping) await new Promise(resolve => setTimeout(resolve, 100));
            }
        });
        period.textContent = `${fixture.coveredFrom.split("-").reverse().join(".")} — ${fixture.publishedThrough.split("-").reverse().join(".")}`;
        all.checked = true;
        for (const group of fixture.groups) {
            const label = document.createElement("label");
            label.className = "check-row";
            const input = document.createElement("input");
            input.type = "checkbox"; input.value = group.id;
            label.append(input, document.createTextNode(group.title)); groups.append(label);
        }
        controls.hidden = false; setRunning(false); check.focus();
    });


    function selectedLiveRows() {
        const selected = new Set([...groups.querySelectorAll("input")].filter(input => all.checked || input.checked).map(input => input.value));
        return livePreview?.groups.filter(group => selected.has(String(group.id))) || [];
    }

    function renderLiveCounts() {
        if (!livePreview) return;
        const rows = selectedLiveRows();
        check.disabled = !rows.length;
        if (!rows.length) {
            summary.textContent = "Выберите хотя бы одну группу.";
            card.refs.summary.textContent = summary.textContent;
            card.refs.counter.textContent = "0 групп";
            status("done", summary.textContent);
            return;
        }
        const sums = { candidates: 0, homework: 0, marked: 0, blocked: 0 };
        for (const row of rows) for (const k of Object.keys(sums)) sums[k] += row[k];
        const detail = `Групп: ${rows.length}. Возможных пропусков: ${sums.candidates}. ДЗ: ${sums.homework}. Без ДЗ: ${sums.marked}. Недоступно: ${sums.blocked}.`;
        summary.textContent = detail;
        card.refs.summary.textContent = detail;
        card.refs.className.textContent = "Проверка журнала";
        card.refs.studentName.textContent = "Только чтение";
        card.refs.counter.textContent = `${rows.length} групп`;
        status("done", detail);
    }

    function showGaps() {
        const rows = selectedLiveRows();
        gapsPanel.replaceChildren(); gapsPanel.hidden = false;
        const heading = document.createElement("strong");
        heading.textContent = "Возможные пропуски"; gapsPanel.append(heading);
        if (!rows.length) { gapsPanel.append(document.createTextNode("Выберите хотя бы одну группу.")); return; }
        if (rows.some(row => !Array.isArray(row.gaps) || row.gaps.length !== row.candidates)) {
            gapsPanel.append(document.createTextNode("Детали недоступны. Обновите расширение и повторите проверку.")); return;
        }
        const items = rows.flatMap(row => row.gaps.map(gap => ({ ...gap, group: row.title })));
        items.sort((a,b) => a.date.localeCompare(b.date) || a.group.localeCompare(b.group, "ru"));
        if (!items.length) gapsPanel.append(document.createTextNode("В выбранных группах пропусков не найдено."));
        for (const item of items) {
            const line = document.createElement("div");
            line.textContent = `${item.date.split("-").reverse().join(".")} · ${item.group} · ${item.subjectName}`;
            gapsPanel.append(line);
        }
        const note = document.createElement("p"); note.className = "settings-note";
        note.textContent = "Сверьте список с журналом. Изменения не внесены."; gapsPanel.append(note);
        gapsPanel.scrollIntoView?.({ block: "nearest", behavior: "auto" });
    }

    function handleProgress(msg) {
        if (!running || !activeReadId || msg.readId !== activeReadId) return;
        const { phase, done, total } = msg.progress || {};
        if (!Number.isSafeInteger(done) || !Number.isSafeInteger(total) || total < 1 || done < 0 || done > total) return;
        const labels = { schedule: "Загрузка расписания", homework: "Проверка ДЗ и ЦДЗ", absences: "Проверка отметок «Без ДЗ»", groupDone: "Группа проверена", summary: "Подготовка результата" };
        if (!Object.hasOwn(labels, phase)) return;
        const isSchedule = phase === "schedule", isSummary = phase === "summary";
        const counter = isSummary ? "Сводка" : `${done} из ${total}`;
        card.refs.status.textContent = labels[phase];
        card.refs.className.textContent = isSchedule ? "Этап 1 из 3 · интервалы" : isSummary ? "Этап 3 из 3" : "Этап 2 из 3 · группы";
        card.refs.studentName.textContent = "Только чтение";
        card.refs.counter.textContent = counter;
        card.refs.barFill.style.width = `${isSummary ? 0 : 100 * done / total}%`;
        status("running", `${labels[phase]} · ${counter}`);
    }

    live.addEventListener("click", async () => {
        if (running) return;
        reset();
        const request = generation;
        activeReadId = crypto.randomUUID();
        card.showRunPanel("neutral"); setRunning(true);
        // No pause/stop protocol for this diagnostic read. Never imply cancellation.
        card.refs.pauseBtn.disabled = card.refs.stopBtn.disabled = true;
        card.refs.status.textContent = "Чтение расписания и ДЗ...";
        card.refs.className.textContent = "Проверка журнала";
        card.refs.studentName.textContent = "Только чтение";
        card.refs.counter.textContent = "—";
        status("running", "Чтение расписания и ДЗ...");
        let response;
        try {
            response = await globalThis.sendMessageToBackground({
                target: "content", payload: { action: "preview_no_homework", readId: activeReadId }
            });
        } catch { response = { ok: false, code: "READ_FAILED" }; }
        if (generation !== request) return;
        activeReadId = null;
        setRunning(false);
        const result = response?.preview;
        if (!response?.ok || !result || !Array.isArray(result.groups)) {
            const code = response?.code || "READ_FAILED";
            const detail = errors[code] || `Чтение недоступно (${code}${Number.isInteger(response?.status) ? ", HTTP " + response.status : ""}).`;
            card.showRunPanel("error"); card.setResultBadge("error");
            card.refs.status.textContent = "Проверка не завершена";
            card.refs.summary.textContent = detail;
            card.refs.summary.classList.add("visible");
            status("error", detail); return;
        }
        livePreview = result;
        note.textContent = "Предварительная проверка журнала. Полнота API проверяется при приёмке. Запись отключена.";
        period.textContent = result.through
            ? `${result.from.split("-").reverse().join(".")} — ${result.through.split("-").reverse().join(".")}`
            : "Будущие уроки не найдены";
        all.checked = true;
        for (const group of result.groups) {
            const label = document.createElement("label");
            label.className = "check-row";
            const input = document.createElement("input");
            input.type = "checkbox"; input.value = group.id;
            label.append(input, document.createTextNode(group.title)); groups.append(label);
        }
        controls.hidden = false; setRunning(false);
        check.hidden = false; check.textContent = "Показать пропуски";
        card.showRunPanel("success"); card.setResultBadge("success");
        card.refs.status.textContent = "Чтение завершено";
        card.refs.summary.classList.add("visible");
        card.refs.barFill.style.width = "100%";
        if (result.groups.length) renderLiveCounts();
        else {
            summary.textContent = "Будущие уроки не найдены.";
            card.refs.summary.textContent = summary.textContent;
            status("done", summary.textContent);
        }
    });

    controls.addEventListener("change", event => {
        if (running) return;
        if (livePreview) { gapsPanel.hidden = true; gapsPanel.replaceChildren(); setRunning(false); renderLiveCounts(); return; }
        if (event.target === confirm) { apply.disabled = !confirm.checked; return; }
        invalidatePreview(); setRunning(false);
    });

    check.addEventListener("click", () => {
        if (running) return;
        if (livePreview) { renderLiveCounts(); showGaps(); return; }
        if (!simulation) return;
        invalidatePreview();
        const inputs = [...groups.querySelectorAll("input")];
        const result = simulation.check({
            from: globalThis.MeshSubjectContext.getMoscowScheduleTime(Date.now()).date,
            through: fixture.publishedThrough,
            groups: inputs.filter(input => all.checked || input.checked).map(input => input.value)
        });
        if (!result.ok) {
            summary.textContent = errors[result.code] || "Проверка недоступна.";
            status("error", summary.textContent); return;
        }
        confirmation.hidden = !result.candidates;
        total = result.candidates;
        summary.textContent = `Проверка демо завершена. Кандидатов: ${total}. Уже заполнено: ${result.occupied}. Уже обработано: ${result.attempted}.`;
        status("done", summary.textContent);
    });

    apply.addEventListener("click", async () => {
        const run = simulation;
        if (running || !run || !confirm.checked || confirmation.hidden) return;
        paused = stopping = false; completed = 0; currentGroup = ""; currentDate = "";
        card.hideRunPanel(); card.showRunPanel("neutral"); card.setCollapsed(false);
        card.refs.status.textContent = "Имитация...";
        card.refs.className.textContent = "Подготовка";
        card.refs.studentName.textContent = "Офлайн-демо";
        card.refs.counter.textContent = `0 из ${total}`;
        setRunning(true); publishProgress();
        let result;
        try {
            result = await run.apply(true, (done, count, key) => {
                if (simulation !== run) return;
                completed = done; total = count;
                if (key) {
                    const [date, group] = key.split("/");
                    currentGroup = fixture.groups.find(g => String(g.id) === group)?.title || "Группа";
                    currentDate = date.split("-").reverse().join(".");
                }
                card.refs.className.textContent = currentGroup || "Офлайн-демо";
                card.refs.studentName.textContent = currentDate || "Имитация";
                card.refs.counter.textContent = `${done} из ${count}`;
                card.refs.barFill.style.width = `${count ? 100 * done / count : 0}%`;
                if (!stopping) publishProgress();
            });
        } catch { result = { ok: false, code: "READ_FAILED" }; }
        if (simulation !== run) return;
        paused = stopping = false; invalidatePreview(); setRunning(false);
        card.setPausedState(false);
        const scoped = result.ok ? run.getReport() : null;
        const code = scoped?.code || result.code;
        const stopped = code === "STOPPED", success = code === "DONE";
        const detail = scoped ? `Из ${scoped.total}: имитировано ${scoped.applied}, пропущено ${scoped.skipped}, результат неизвестен ${scoped.uncertain}, не обработано ${scoped.total - scoped.applied - scoped.skipped - scoped.uncertain}.` : (errors[code] || "Имитация прервана.");
        card.showRunPanel(success ? "success" : stopped ? "neutral" : "error");
        card.setResultBadge(success ? "success" : stopped ? "paused" : "error");
        card.refs.status.textContent = success ? "Имитация завершена" : stopped ? "Остановлено (демо)" : "Ошибка (демо)";
        card.refs.summary.textContent = detail;
        card.refs.summary.classList.add("visible");
        card.refs.actions.classList.add("visible");
        if (success) card.refs.barFill.style.width = "100%";
        status(success ? "done" : stopped ? "stopped" : "error", `Демо · ${detail}`);
    });

    globalThis.MeshNoHomeworkUI = Object.freeze({ reset, handleProgress });
})();
