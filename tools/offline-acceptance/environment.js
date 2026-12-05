"use strict";

(() => {
    const RealDate = globalThis.Date;
    let time = RealDate.parse("2026-12-07T10:10:00+03:00");
    let profile = "901";
    let listener;
    let replyToSchedule;

    globalThis.Date = class FixtureDate extends RealDate {
        constructor(...args) {
            super(...(args.length ? args : [time]));
        }
        static now() { return time; }
    };

    const identity = () => ({ profileId: profile, academicYearId: "15" });
    const teacherId = () => Number(profile) + 100;
    Object.defineProperty(document, "cookie", {
        get: () => "aupd_token=fixture-" + profile + "; profile_id=" + profile + "; aid=15"
    });

    const browser = window.chrome || (window.chrome = {});
    Object.defineProperty(browser, "runtime", {
        value: { onMessage: { addListener(callback) { listener = callback; } } }
    });
    window.MeshCore = { reportJournalContext() {} };

    // These names are request selectors for the mocked transport. No native fetch is retained.
    globalThis.fetch = async (location, options) => {
        const url = new URL(location);
        if (url.origin !== "https://school.mos.ru") throw new Error("Сетевой запрос заблокирован стендом.");
        if (url.pathname === "/api/ej/acl/v1/sessions" && options?.method === "POST") {
            return { ok: true, json: async () => ({ profiles: [{ id: teacherId(), type: "teacher" }] }) };
        }
        if (url.pathname === "/api/ej/plan/teacher/v1/schedule_items" && !options?.method) {
            const date = url.searchParams.get("from");
            if (date !== url.searchParams.get("to") ||
                url.searchParams.get("teacher_id") !== String(teacherId()) ||
                url.searchParams.get("academic_year_id") !== identity().academicYearId) {
                throw new Error("Стенд отклонил неожиданный контекст запроса.");
            }
            return replyToSchedule({ date, profile });
        }
        throw new Error("Стенд разрешает только синтетическое чтение расписания.");
    };

    window.ScheduleStand = {
        identity,
        setProfile(value) { profile = value; },
        setClock(value) { time = RealDate.parse(value); },
        mockSchedule(callback) { replyToSchedule = callback; },
        read() {
            return new Promise(resolve => {
                if (!listener?.({ action: "fetch_today_schedule", profileContext: identity() }, {}, resolve)) {
                    resolve({ ok: false, error: "Обработчик расписания не запущен." });
                }
            });
        }
    };
})();
