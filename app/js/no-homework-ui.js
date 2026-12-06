/* MA-HW-001. Offline flow derived from Jem's prototype. */
(() => {
    "use strict";
    const root = document.getElementById("noHomeworkPanel");
    if (!root) return;
    const part = name => root.querySelector(`[data-hw-${name}]`);
    const demo = part("demo");
    const controls = part("controls");
    const from = part("from");
    const through = part("through");
    const all = part("all");
    const groups = part("groups");
    const check = part("check");
    const confirm = part("confirm");
    const apply = part("apply");
    const stop = part("stop");
    const summary = part("summary");
    const progress = document.getElementById("noHomeworkProgress");
    const progressWrap = part("progress-wrap");
    const report = part("report");
    const reportWrap = part("report-wrap");
    const confirmation = part("confirmation");
    const errors = {
        BUSY: "Демонстрация уже выполняется.",
        CONTEXT_CHANGED: "Контекст или дата изменились. Откройте демо заново.",
        INVALID_RANGE: "Выберите даты внутри опубликованного периода.",
        INVALID_GROUPS: "Выберите хотя бы одну группу.",
        INCOMPLETE: "Расписание неполное.",
        READ_FAILED: "Чтение расписания не удалось.",
        INVALID_RECORD: "Обнаружена противоречивая запись расписания.",
        UNKNOWN_HOMEWORK: "Состояние ДЗ не подтверждено.",
        CONFIRMATION_REQUIRED: "Проверьте расписание и подтвердите применение.",
        UNKNOWN_RESULT: "Результат одной попытки неизвестен. Повтор для неё заблокирован."
    };
    let simulation = null;

    function setRunning(running) {
        const groupInputs = groups.querySelectorAll("input");
        from.disabled = through.disabled = all.disabled = check.disabled = confirm.disabled = running;
        groupInputs.forEach(input => { input.disabled = running || all.checked; });
        stop.disabled = !running;
        apply.disabled = running || !confirm.checked || confirmation.hidden;
        demo.disabled = running;
    }

    function invalidatePreview() {
        simulation?.clearPreview();
        confirmation.hidden = true;
        confirm.checked = false;
        apply.disabled = true;
        summary.textContent = "";
    }

    function reset() {
        simulation?.close();
        simulation = null;
        controls.hidden = progressWrap.hidden = reportWrap.hidden = true;
        progress.value = 0;
        report.textContent = "";
        groups.replaceChildren();
        invalidatePreview();
        setRunning(false);
    }

    demo.addEventListener("click", () => {
        reset();
        const fixture = globalThis.MeshNoHomework.example();
        simulation = globalThis.MeshNoHomework.createSimulation(fixture, {
            pause: () => new Promise(resolve => setTimeout(resolve, 120))
        });
        from.min = through.min = from.value = fixture.coveredFrom;
        from.max = through.max = through.value = fixture.publishedThrough;
        all.checked = true;
        for (const group of fixture.groups) {
            const label = document.createElement("label");
            label.className = "check-row";
            const input = document.createElement("input");
            input.type = "checkbox";
            input.value = group.id;
            label.append(input, document.createTextNode(group.title));
            groups.append(label);
        }
        controls.hidden = false;
        setRunning(false);
        from.focus();
    });

    controls.addEventListener("change", event => {
        if (event.target === confirm) {
            apply.disabled = !confirm.checked;
            return;
        }
        invalidatePreview();
        setRunning(false);
    });

    check.addEventListener("click", () => {
        if (!simulation) return;
        invalidatePreview();
        const inputs = [...groups.querySelectorAll("input")];
        const result = simulation.check({
            from: from.value, through: through.value,
            groups: inputs.filter(input => all.checked || input.checked).map(input => input.value)
        });
        if (!result.ok) {
            summary.textContent = errors[result.code] || "Проверка недоступна.";
            return;
        }
        confirmation.hidden = !result.candidates;
        summary.textContent = `Проверка завершена. Кандидатов: ${result.candidates}. Уже заполнено: ${result.occupied}. Уже обработано в демо: ${result.attempted}.`;
    });

    apply.addEventListener("click", async () => {
        const run = simulation;
        if (!run || !confirm.checked || confirmation.hidden) return;
        setRunning(true);
        progress.value = 0;
        progressWrap.hidden = false;
        reportWrap.hidden = true;
        const result = await run.apply(true, (done, total) => {
            if (simulation !== run) return;
            progress.max = total;
            progress.value = done;
        });
        if (simulation !== run) return;
        invalidatePreview();
        setRunning(false);
        if (!result.ok) {
            summary.textContent = errors[result.code] || "Применение не выполнено.";
            return;
        }
        const scoped = run.getReport();
        if (!scoped) return;
        const prefix = scoped.code === "DONE" ? "Имитация завершена." :
            scoped.code === "STOPPED" ? "Имитация остановлена." : (errors[scoped.code] || "Имитация прервана.");
        summary.textContent = prefix;
        const remaining = scoped.total - scoped.applied - scoped.skipped - scoped.uncertain;
        report.textContent = `Из ${scoped.total}: имитировано ${scoped.applied}, пропущено ${scoped.skipped}, результат неизвестен ${scoped.uncertain}, не обработано ${remaining}.`;
        reportWrap.hidden = false;
    });
    stop.addEventListener("click", () => {
        simulation?.stop();
        stop.disabled = true;
        summary.textContent = "Остановка после текущего шага…";
    });

    globalThis.MeshNoHomeworkUI = Object.freeze({ reset });
})();
