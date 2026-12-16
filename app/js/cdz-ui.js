(() => {
    const panel = document.getElementById("cdzPanel");
    if (!panel) return;
    const stages = { profile: "Проверяем профиль", schedule: "Загружаем расписание",
        plan: "Читаем КТП", home: "Получаем материал из КТП", library: "Ищем тесты в библиотеке" };
    const messages = {
        CDZ_SESSION: "Не удалось подтвердить профиль. Проверьте подключение к журналу.",
        CDZ_DAY: "Дата расписания изменилась. Обновите уроки.",
        CDZ_CHANGED: "Расписание изменилось. Обновите уроки.",
        CDZ_READ: "МЭШ не вернула данные. Повторите запрос.",
        CDZ_TIMEOUT: "Ответ задержался. Попробуйте ещё раз.",
        CDZ_CONTEXT: "Не удалось подтвердить группу, предмет или параллель.",
        CDZ_TOPIC: "Для поиска не хватает темы или дидактических единиц урока.",
        CDZ_PLAN_FORMAT: "Не удалось распознать материалы КТП.",
        CDZ_BINDING: "Библиотека не вернула карточку из КТП.",
        CDZ_CATALOG_FORMAT: "Не удалось прочитать ответ библиотеки.",
        CDZ_SCHEDULE_FORMAT: "Не удалось проверить расписание на сегодня."
    };
    const explain = code => (messages[code] || messages.CDZ_READ) + " · " + code;
    function node(tag, value, cls) {
        const el = document.createElement(tag);
        if (value) el.textContent = value;
        if (cls) el.className = cls;
        return el;
    }
    function button(label, fn, primary = false) {
        const btn = node("button", label, primary ? "kgc-btn kgc-btn--primary" : "kgc-btn");
        btn.type = "button";
        btn.addEventListener("click", fn);
        return btn;
    }
    const note = value => node("p", value, "cdz-note");
    const status = note("");
    status.setAttribute("role", "status");
    const body = node("div", "", "cdz-stack"), tools = node("div", "", "cdz-actions");
    const refresh = button("Обновить расписание", () => start("schedule"));
    refresh.title = "Обновить расписание";
    let profile = null, windowId = null, opened = false, pending = null, day = "";
    let slots = [];
    const selected = new Set(), results = new Map(), saved = new Map();

    function stop() {
        const job = pending;
        pending = null;
        refresh.disabled = false;
        if (job) {
            clearInterval(job.interval);
            job.port.disconnect();
        }
    }
    function clear() {
        stop();
        slots = [];
        selected.clear();
        results.clear();
        saved.clear();
        day = "";
        panel.replaceChildren();
        body.replaceChildren();
        tools.replaceChildren();
        status.textContent = "";
    }
    function invalidate(code = "CDZ_CHANGED") {
        clear();
        if (opened) panel.append(note(explain(code)), refresh);
    }
    function controls() {
        tools.replaceChildren();
        if (pending) {
            tools.append(button("Остановить", () => {
                stop();
                status.textContent = "Остановлено. Полученные результаты сохранены до закрытия окна.";
                render();
            }));
        } else if (slots.length) {
            const remaining = [...selected].filter(key => !results.has(key) || results.get(key).code);
            const btn = button(remaining.length ? "Подобрать ЦДЗ · " + remaining.length :
                selected.size ? "Подбор завершён" : "Выберите уроки", () => start("pick", remaining), true);
            btn.disabled = !remaining.length;
            tools.append(btn);
        } else tools.append(refresh);
    }
    function showTest(card, slot, result) {
        if (result.code) card.append(note(explain(result.code)));
        else if (!result.picks.length) card.append(note("На первой странице нет подходящих тестов."));
        else {
            const pick = result.picks.find(p => p.key === result.choice) || result.picks[0];
            const title = result.source === "home" ? "КТП · На дом" :
                pick.exact ? "Библиотека · Точное совпадение темы" : "Библиотека · Проверьте соответствие теме";
            card.append(node("strong", title, "cdz-origin"), node("div", pick.title, "cdz-title"));
            const meta = node("div", "", "cdz-meta");
            const auto = pick.auto === true ? "Автопроверка" : pick.auto === false ?
                "Без автопроверки" : "Автопроверка не подтверждена";
            meta.append(node("span", auto));
            if (pick.rating != null) meta.append(node("span", "★ " + pick.rating.toFixed(1) + " (" + pick.votes + ")"));
            if (pick.author) meta.append(node("span", pick.author));
            card.append(meta);
            if (result.picks.length > 1) {
                const list = node("select");
                list.setAttribute("aria-label", "Выбрать другой тест");
                for (const test of result.picks) {
                    const option = node("option", test.title);
                    option.value = test.key;
                    option.selected = test.key === pick.key;
                    list.append(option);
                }
                list.disabled = !!pending;
                list.onchange = () => { result.choice = list.value; render(); };
                card.append(list);
            }
            if (result.incomplete) card.append(note(result.source === "home" ?
                "Показаны только подтверждённые карточки КТП." : "Подбор по первым 30 материалам."));
            if (pick.card) {
                const open = node("a", "Открыть в библиотеке ↗", "cdz-link");
                open.href = pick.card;
                open.target = "_blank";
                open.rel = "noopener noreferrer";
                card.append(open);
            } else card.append(note("Нет подтверждённой ссылки для просмотра."));
        }
        if (pending) return;
        const key = slot.key;
        if (result.source === "home" || result.code) {
            card.append(button("Поиск по теме", () => start("library", [key])));
        }
        if (saved.has(key) && result.source !== "home") {
            card.append(button("Вернуть тест из КТП", () => { results.set(key, saved.get(key)); render(); }));
        }
        if (result.code) card.append(button("Повторить", () => start(result.mode, [key])));
    }
    function render() {
        body.replaceChildren();
        for (const slot of slots) {
            const card = node("section", "", "cdz-slot");
            const label = node("label");
            const check = node("input");
            check.type = "checkbox";
            check.checked = selected.has(slot.key);
            check.disabled = !!pending;
            check.onchange = () => {
                if (check.checked) selected.add(slot.key);
                else selected.delete(slot.key);
                render();
            };
            label.append(check, node("b", slot.time + " · " + slot.label));
            card.append(label, note(slot.topic || "Тема не указана"));
            if (check.checked && results.has(slot.key)) showTest(card, slot, results.get(slot.key));
            body.append(card);
        }
        controls();
    }
    function start(mode, keys = []) {
        if (!opened || pending) return;
        if (!profile || !Number.isInteger(windowId)) return invalidate("CDZ_SESSION");
        if (mode === "schedule") clear();
        let port;
        try { port = chrome.runtime.connect({ name: "cdz-preview" }); }
        catch { return invalidate("CDZ_SESSION"); }
        const job = pending = { port, stage: "profile", started: Date.now(), index: 0 };
        refresh.disabled = true;
        const elapsed = () => Math.floor((Date.now() - job.started) / 1000);
        const tick = () => {
            if (pending !== job) return;
            const seconds = elapsed();
            if (seconds >= 25) {
                stop();
                status.textContent = stages[job.stage] + " · " + explain("CDZ_TIMEOUT");
                render();
                return;
            }
            status.textContent = (job.index ? job.index + "/" + keys.length + " · " : "") +
                stages[job.stage] + "… " + seconds + " с" + (seconds >= 5 ? " · Ждём ответ МЭШ" : "");
        };
        panel.replaceChildren(note("Только просмотр · Задания ученикам не выдаются"), status, tools, body);
        job.interval = setInterval(tick, 1000);
        tick();
        render();
        port.onMessage.addListener(msg => {
            if (pending !== job) return;
            if (msg.stage) {
                Object.assign(job, { stage: msg.stage, index: msg.index, started: Date.now() });
                tick();
            } else if (msg.error) invalidate(msg.error);
            else if (msg.result) {
                const result = { ...msg.result, mode };
                if (result.source === "home") saved.set(msg.key, result);
                results.set(msg.key, result);
                render();
            } else if (msg.done) {
                stop();
                if (msg.slots) {
                    slots = msg.slots;
                    day = msg.day.split("-").reverse().join(".");
                    status.textContent = day + (slots.length ? " · Отметьте уроки" : " · Уроков нет");
                } else status.textContent = day + " · Проверьте предложенные материалы";
                render();
            }
        });
        port.onDisconnect.addListener(() => {
            if (pending === job) invalidate("CDZ_READ");
        });
        try { port.postMessage({ windowId, profile, mode, keys }); }
        catch { invalidate("CDZ_SESSION"); }
    }
    globalThis.MeshCdzUI = {
        refresh, invalidate,
        profile(next) {
            if (opened && !MeshSubjectContext.sameProfileContext(profile, next)) invalidate("CDZ_SESSION");
            profile = next;
        },
        open(id) { windowId = id; opened = true; start("schedule"); },
        close() { opened = false; clear(); }
    };
})();
