"use strict";

const labels = {
    pick: "Подобрать из КТП", pickDenied: "Несовпадение профиля", pickUnknown: "Программы неизвестны",
    start: "Запустить очередь", pause: "Пауза", resume: "Возобновить", stop: "Остановить", state: "Проверить очередь",
    skills: "Обработать учебные умения", skillsSwitch: "Смена профиля при чтении", skillsQuota: "Отказ сохранения отчёта",
    seed: "Подготовить отчёты А и Б", list: "Показать историю", ownId: "Запросить отчёт А по ID",
    profileA: "Профиль А", profileB: "Профиль Б", clear: "Очистить текущий профиль", schedule: "Загрузить расписание",
    reset: "Сбросить сценарий"
};
const hints = {
    pick: "Сравните метод подбора и число синтетических чтений для трёх действий.",
    queue: "Пройдите запуск, паузу, возобновление и остановку. После сброса смените профиль во время паузы.",
    skills: "Сравните число записей при обычной обработке, смене профиля и отказе сохранения отчёта. Сбрасывайте состояние между проверками.",
    reports: "Подготовьте фикстуры, проверьте историю А и Б, прямой запрос чужого отчёта и очистку своего профиля.",
    journey: "Загрузите расписание, пройдите очередь, обработайте учебные умения, проверьте отчёты А и затем переключитесь на Б."
};
const select = document.getElementById("scenario");
const actions = document.getElementById("actions");
const result = document.getElementById("result");
const events = document.getElementById("events");
let cases;

async function send(action) {
    select.disabled = true;
    for (const button of actions.children) button.disabled = true;
    try {
        const reply = await fetch("./action", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-MA-Test": "1" },
            body: JSON.stringify({ case: select.value, action })
        });
        const outcome = await reply.json();
        result.textContent = JSON.stringify(outcome, null, 2);
        if (action === "reset") events.replaceChildren();
        const item = document.createElement("li");
        item.textContent = labels[action] + " · " + outcome.status;
        events.prepend(item);
        while (events.children.length > 16) events.lastElementChild.remove();
    } catch {
        result.textContent = "Нет связи с локальным стендом. Проверьте, что процесс Node работает.";
    } finally {
        select.disabled = false;
        for (const button of actions.children) button.disabled = false;
    }
}

function choose() {
    const current = cases[select.value];
    document.getElementById("instructions").textContent = hints[select.value];
    actions.replaceChildren();
    for (const action of [...current.actions, "reset"]) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = labels[action];
        button.addEventListener("click", () => send(action));
        actions.append(button);
    }
    return send("reset");
}

(async () => {
    if (location.protocol === "file:") {
        document.getElementById("instructions").textContent =
            "Запустите node server.cjs из папки стенда и откройте напечатанный адрес 127.0.0.1.";
        return;
    }
    const reply = await fetch("./cases");
    if (!reply.ok) {
        result.textContent = "Список сценариев недоступен. HTTP " + reply.status +
            ". Откройте точный адрес, напечатанный server.cjs.";
        return;
    }
    cases = await reply.json();
    for (const [key, value] of Object.entries(cases)) select.add(new Option(value.title, key));
    select.addEventListener("change", choose);
    await choose();
})().catch(() => { result.textContent = "Не удалось открыть список сценариев."; });
