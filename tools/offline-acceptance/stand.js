"use strict";

(() => {
    const stand = window.ScheduleStand;
    const view = window.MeshLessonsUI;
    const day = "2026-12-07";
    const nextDay = "2026-12-08";
    const select = document.getElementById("scenario");
    const actions = document.getElementById("actions");
    const events = document.getElementById("events");
    const scenarios = {
        ordinary: ["Учебный день", "Шесть уроков в хронологическом порядке, с номерами, временем и предметами. Нет отметок замены или пересечения."],
        states: ["Завершённый, текущий, предстоящий", "В 10:10 МСК первый урок завершён и приглушён, второй выделен как текущий, третий ещё не начался."],
        empty: ["День без уроков", "Панель показывает «На сегодня уроков не найдено»."],
        replacement: ["Замена учителя", "Основная запись и замена видны отдельными строками. У замены есть отметка «Замена», у обеих строк — пометка ручной проверки."],
        overlap: ["Совмещённые уроки", "Два одновременных урока разных классов остаются отдельными. Обе строки помечены как пересечение, третий урок без пометки."],
        context: ["Смена даты и профиля", "После смены даты панель показывает 08.12 и предметы второго дня. После смены профиля прежний список исчезает и отображаются предметы профиля Б."],
        error: ["Ошибка получения расписания", "Вызов ошибки HTTP 503 заменяет прежний список сообщением SCHEDULE_READ_FAILED. После восстановления снова показываются уроки."],
        late: ["Запоздалый ответ сервера", "Получите новое расписание, затем отпустите старый ответ. Новая строка остаётся, хотя журнал подтверждает получение старого ответа."]
    };

    let scenario = "ordinary";
    let revision = 0;
    let requests = 0;
    let phase;
    let held;
    let fail = false;

    function note(value) {
        const item = document.createElement("li");
        item.textContent = value;
        events.prepend(item);
        while (events.children.length > 10) events.lastElementChild.remove();
    }

    function contextLabels() {
        const now = window.MeshSubjectContext.getMoscowScheduleTime();
        document.getElementById("clock").textContent = now.date + " " + now.time;
        document.getElementById("profile").textContent = stand.identity().profileId === "901" ? "А" : "Б";
    }

    function lesson(date, number, name, start, end, extra = {}) {
        return {
            id: number,
            study_ordinal: number,
            subject_id: 700 + number,
            group_id: 810,
            class_unit_name: "7-А",
            subject_name: name,
            begin_at: date + "T" + start + ":00+03:00",
            end_at: date + "T" + end + ":00+03:00",
            replaced: false,
            ...extra
        };
    }

    function six(date) {
        return [
            lesson(date, 1, "Математика", "09:00", "09:45"),
            lesson(date, 2, "Русский язык", "09:55", "10:40"),
            lesson(date, 3, "История", "10:55", "11:40"),
            lesson(date, 4, "География", "11:55", "12:40"),
            lesson(date, 5, "Биология", "13:00", "13:45"),
            lesson(date, 6, "Литература", "13:55", "14:40")
        ];
    }

    function records(date, profile) {
        if (scenario === "states") return six(date).slice(0, 3);
        if (scenario === "empty") return [];
        if (scenario === "replacement") return [
            lesson(date, 1, "Математика", "09:00", "09:45"),
            lesson(date, 2, "Математика", "09:00", "09:45", { subject_id: 701, replaced: true }),
            lesson(date, 3, "История", "10:00", "10:45")
        ];
        if (scenario === "overlap") return [
            lesson(date, 1, "Физика", "10:00", "10:45"),
            lesson(date, 2, "Химия", "10:00", "10:45", { group_id: 811, class_unit_name: "7-Б" }),
            lesson(date, 3, "Информатика", "11:00", "11:45")
        ];
        if (scenario === "context") {
            if (profile === "902") return [lesson(date, 1, "Астрономия · профиль Б", "10:00", "10:45")];
            if (date === nextDay) return [lesson(date, 1, "Физика · новый день", "10:00", "10:45")];
        }
        if (scenario === "late") return [lesson(date, 1, "Новое расписание", "10:00", "10:45")];
        return six(date);
    }

    const mockResponse = rows => ({ ok: true, json: async () => rows });
    stand.mockSchedule(({ date, profile }) => {
        if (scenario === "late" && phase === "armed") {
            phase = "held";
            return new Promise(resolve => {
                held = () => resolve(mockResponse([lesson(date, 1, "Устаревшее расписание", "10:00", "10:45")]));
                note("Старый ответ удерживается стендом.");
                renderActions();
            });
        }
        if (scenario === "error" && fail) return { ok: false, status: 503 };
        return mockResponse(records(date, profile));
    });

    function renderActions() {
        actions.replaceChildren();
        function button(label, handler, disabled = false) {
            const element = document.createElement("button");
            element.type = "button";
            element.textContent = label;
            element.disabled = disabled;
            element.addEventListener("click", handler);
            actions.append(element);
        }
        if (scenario === "context") {
            button("Следующий день", () => {
                stand.setClock(nextDay + "T10:10:00+03:00");
                contextLabels();
                window.dispatchEvent(new Event("focus"));
            });
            button("Профиль Б", () => {
                stand.setProfile("902");
                contextLabels();
                view.handleMessage({ type: "lessons_schedule_invalidated" });
            });
        }
        if (scenario === "error") {
            button("Вызвать HTTP 503", () => { fail = true; view.requestTodaySchedule(true); }, fail);
            button("Восстановить ответ", () => { fail = false; view.requestTodaySchedule(true); }, !fail);
        }
        if (scenario === "late") {
            button("Получить новое раньше", () => {
                phase = "new-request";
                renderActions();
                view.requestTodaySchedule(true);
            }, phase !== "held");
            button("Отпустить старый ответ", () => {
                const release = held;
                held = null;
                phase = "released";
                renderActions();
                release();
            }, phase !== "new-response");
        }
        button("Повторить сценарий", reset);
    }

    function reset() {
        const release = held;
        held = null;
        scenario = select.value;
        revision += 1;
        phase = scenario === "late" ? "armed" : null;
        fail = false;
        stand.setClock(day + (scenario === "ordinary" ? "T08:30:00+03:00" : "T10:10:00+03:00"));
        stand.setProfile("901");
        events.replaceChildren();
        document.getElementById("expected").textContent = scenarios[scenario][1];
        contextLabels();
        renderActions();
        view.handleMessage({ type: "lessons_schedule_invalidated" });
        release?.();
    }

    for (const [key, [title]] of Object.entries(scenarios)) {
        select.add(new Option(title, key));
    }
    select.addEventListener("change", reset);
    view.init({
        onFetchSchedule: async () => {
            const number = ++requests;
            const selection = revision;
            const delayed = scenario === "late" && phase === "armed";
            const { date } = window.MeshSubjectContext.getMoscowScheduleTime();
            const profile = stand.identity().profileId === "901" ? "А" : "Б";
            note("Запрос " + number + " · " + date + " · профиль " + profile);
            const reply = await stand.read();
            if (selection === revision) {
                note("Ответ " + number + (delayed ? " · старый" : "") + " · " +
                    (reply.ok ? "уроков " + reply.lessons.length : (reply.code || "ошибка")));
                if (!delayed && phase === "new-request" && reply.ok) phase = "new-response";
                renderActions();
            }
            return reply;
        },
        onSendRunCommand: async () => ({ ok: true, active: false, state: null })
    });
    reset();
    view.setVisible(true);
})();
