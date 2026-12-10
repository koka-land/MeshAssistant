/**
 * Синтетические тесты нормализации расписания и подготовки очереди в lessons.js (R-022, R-026, R-027).
 * Запуск: node tests/ma-002c-lessons.test.js
 */
const assert = require("node:assert/strict");
const testTime = Date.parse("2026-12-05T07:00:00Z");
class TestDate extends Date {
    constructor(...args) { super(...(args.length ? args : [testTime])); }
    static now() { return testTime; }
}
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const LESSONS_PATH = path.resolve(__dirname, "..", "app", "js", "assistants", "lessons.js");
const LESSONS_SOURCE = fs.readFileSync(LESSONS_PATH, "utf8");

function loadLessons({ fetchImpl = null, sendMessageImpl = null, cookies = "" } = {}) {
    const sentBgMessages = [];
    const chrome = {
        runtime: {
            lastError: null,
            sendMessage: (msg, cb) => {
                sentBgMessages.push(msg);
                const res = sendMessageImpl ? sendMessageImpl(msg) : { ok: true, active: true };
                cb?.(res);
            }
        }
    };

    const windowObj = {
        location: { href: "https://school.mos.ru/journal" }
    };

    const sandbox = {
        window: windowObj,
        document: { cookie: cookies },
        Date: TestDate,
        chrome,
        URL,
        Map,
        Set,
        Promise,
        console: { log: () => {}, warn: () => {}, error: () => {} },
        fetch: fetchImpl || (async () => ({ ok: true, json: async () => [] }))
    };
    sandbox.globalThis = sandbox;

    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.resolve(__dirname, "..", "app", "js/subject-context.js"), "utf8"), sandbox, { filename: "subject-context.js" });
    for (const file of ["settings.js", "content-core.js"]) {
        vm.runInContext(fs.readFileSync(path.resolve(__dirname, "..", "app", "js", file), "utf8"), sandbox, { filename: file });
    }
    vm.runInContext(LESSONS_SOURCE, sandbox, { filename: "lessons.js" });

    return {
        MeshLessons: windowObj.MeshLessons,
        sentBgMessages
    };
}

async function runTest(name, fn) {
    try {
        await fn();
        console.log(`PASS: ${name}`);
    } catch (err) {
        console.error(`FAIL: ${name}`);
        console.error(err);
        process.exitCode = 1;
    }
}

async function main() {
    // 1. Нормализация элемента без поля date (используется scheduleDate и пояс +03:00)
    await runTest("1. R-026/R-022: нормализация элемента без поля date использует scheduleDate и пояс +03:00", async () => {
        const { MeshLessons } = loadLessons();
        const normalized = MeshLessons.normalizeLessonItem({
            id: 101,
            time: [9, 35],
            duration: 45,
            class_unit_name: "8-А",
            subject_name: "Информатика"
        }, "2026-12-03");

        assert.ok(normalized);
        assert.equal(normalized.startTime, "09:35");
        assert.equal(normalized.endTime, "10:20");
        assert.equal(normalized.scheduledStartAt, Date.parse("2026-12-03T09:35:00+03:00"));
        assert.equal(normalized.scheduledEndAt, Date.parse("2026-12-03T10:20:00+03:00"));
    });

    // 2. Нормализация элемента с исходной датой (date и ISO begin_at/end_at)
    await runTest("2. R-022: нормализация элемента с исходной датой и ISO timestamps сохраняет исходную дату и часовой пояс", async () => {
        const { MeshLessons } = loadLessons();

        const fromDate = MeshLessons.normalizeLessonItem({
            id: 102,
            date: "2026-12-02",
            time: [10, 40],
            duration: 45,
            class_unit_name: "9-Б",
            subject_name: "Информатика"
        }, "2026-12-03");

        assert.equal(fromDate.scheduledStartAt, Date.parse("2026-12-02T10:40:00+03:00"));
        assert.equal(fromDate.scheduledEndAt, Date.parse("2026-12-02T11:25:00+03:00"));

        const fromIso = MeshLessons.normalizeLessonItem({
            id: 103,
            begin_at: "2026-12-03T11:35:00+03:00",
            end_at: "2026-12-03T12:20:00+03:00",
            iso_date_time: "2026-12-03T11:35:00+03:00",
            duration: 45,
            class_unit_name: "10-А",
            subject_name: "Информатика"
        }, "2026-12-03");

        assert.equal(fromIso.scheduledStartAt, Date.parse("2026-12-03T11:35:00+03:00"));
        assert.equal(fromIso.scheduledEndAt, Date.parse("2026-12-03T12:20:00+03:00"));
    });

    // 3. Подготовка очереди и формирование lessons_run:start с подменёнными API и Chrome (без зависимости от времени суток)
    await runTest("3. R-027/R-022: prepareAndStartLessons сохраняет абсолютные timestamps и формирует lessons_run:start", async () => {
        const nowMs = testTime;
        const pastStart = new Date(nowMs - 2 * 60 * 60 * 1000).toISOString();
        const pastEnd = new Date(nowMs - 75 * 60 * 1000).toISOString();
        const futureStart = new Date(nowMs + 60 * 60 * 1000).toISOString();
        const futureEnd = new Date(nowMs + 105 * 60 * 1000).toISOString();

        const { MeshLessons, sentBgMessages } = loadLessons({
            cookies: "aupd_token=test_tok; profile_id=901; aid=15",
            fetchImpl: async (url) => {
                const u = String(url);
                if (u.includes("/acl/v1/sessions")) {
                    return {
                        ok: true,
                        json: async () => ({
                            profiles: [{ id: 901, type: "teacher" }]
                        })
                    };
                }
                if (u.includes("schedule_items")) {
                    assert.equal(new URL(u).searchParams.get("academic_year_id"), "15");
                    return {
                        ok: true,
                        json: async () => ([
                            {
                                id: 554,
                                group_id: 10,
                                subject_id: 20,
                                begin_at: pastStart,
                                end_at: pastEnd,
                                duration: 45,
                                class_unit_name: "11-Б (просрочен)",
                                subject_name: "Информатика",
                                scripts_new: [
                                    { uuid: "mat-uuid-old", original_uuid: "999000", learningTargets: { forLesson: true } }
                                ]
                            },
                            {
                                id: 555,
                                group_id: 10,
                                subject_id: 20,
                                begin_at: futureStart,
                                end_at: futureEnd,
                                duration: 45,
                                class_unit_name: "11-А",
                                subject_name: "Информатика",
                                scripts_new: [
                                    { uuid: "mat-uuid-1", original_uuid: "999001", learningTargets: { forLesson: true } }
                                ]
                            }
                        ])
                    };
                }
                if (u.includes("/materials/bulk/uuids")) {
                    return {
                        ok: true,
                        json: async () => ([
                            { id: 999001, uuid: "mat-uuid-1", original_uuid: "999001", type: "LessonTemplate" }
                        ])
                    };
                }
                return { ok: true, json: async () => ({}) };
            }
        });

        const res = await MeshLessons.prepareAndStartLessons({ allRemaining: true, autoAttach: false });
        assert.equal(res.ok, true);

        const startMsg = sentBgMessages.find((m) => m && m.action === "lessons_run:start");
        assert.ok(startMsg, "Ожидалось сообщение lessons_run:start");
        assert.equal(startMsg.queue.length, 1);
        assert.equal(startMsg.queue[0].id, 555);
        assert.equal(startMsg.queue[0].scheduledStartAt, Date.parse(futureStart));
        assert.equal(startMsg.queue[0].scheduledEndAt, Date.parse(futureEnd));
        assert.ok(startMsg.queue[0].launchUrl.includes("uchebnik.mos.ru/composer3/lesson/999001/management"));
    });

    if (!process.exitCode) {
        console.log("\nALL MA-002C LESSONS TESTS PASSED");
    }
}

main();