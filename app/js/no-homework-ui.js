/* MA-HW-002. Shared assistant status UI; offline transport only. Derived from Jem's prototype. */
(() => {
    "use strict";
    const root = document.getElementById("noHomeworkPanel");
    if (!root) return;
    const part = name => root.querySelector(`[data-hw-${name}]`);
    const demo = part("demo"), controls = part("controls"), period = part("period");
    const all = part("all"), groups = part("groups"), check = part("check");
    const confirm = part("confirm"), apply = part("apply"), summary = part("summary");
    const confirmation = part("confirmation");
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
    card.refs.reloadBtn.textContent = "Сбросить демо";
    root.append(card.element);

    function publishProgress() {
        const label = [currentGroup, currentDate, `${completed} из ${total}`].filter(Boolean).join(" · ");
        status(paused ? "paused" : "running", `${paused ? "Пауза" : "Демо"} · ${label}`);
    }

    function setRunning(value) {
        running = value;
        all.disabled = check.disabled = confirm.disabled = demo.disabled = value;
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
        simulation?.close(); simulation = null; fixture = null;
        paused = stopping = false;
        controls.hidden = true; groups.replaceChildren();
        invalidatePreview(); setRunning(false); card.hideRunPanel(); clearStatus();
    }

    demo.addEventListener("click", () => {
        reset();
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

    controls.addEventListener("change", event => {
        if (running) return;
        if (event.target === confirm) { apply.disabled = !confirm.checked; return; }
        invalidatePreview(); setRunning(false);
    });

    check.addEventListener("click", () => {
        if (!simulation || running) return;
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

    globalThis.MeshNoHomeworkUI = Object.freeze({ reset });
})();
