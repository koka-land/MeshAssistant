"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { app } = require("./control.cjs");

const fixtures = path.join(app, "tests");
const signature = "const tests = [";

function borrow(name, exports, edit = value => value) {
    const source = fs.readFileSync(path.join(fixtures, name), "utf8");
    const end = source.indexOf(signature);
    if (end < 0 || source.lastIndexOf(signature) !== end) throw new Error("Неизвестный формат фикстуры " + name);
    return new Function("require", "__dirname", edit(source.slice(0, end)) + "\nreturn {" + exports + "};")(
        require, fixtures
    );
}

const worker = borrow("ma-003d2-profile-isolation.test.js", "createHarness, smartPick, useKtp, row, ok, material");
const skills = borrow("extension-security.test.js", "createHarness, writes, tick", source => {
    const line = "callback?.(hooks.reportReply);";
    if (!source.includes(line)) throw new Error("Не найдена граница доставки учебного отчёта.");
    return source.replace(line,
        'callback?.(message.action === "reports:save" && hooks.reportHandler ? await hooks.reportHandler(message) : hooks.reportReply);');
});

const cases = {
    pick: { title: "MA-TEST-002 · Smart Pick", actions: ["pick", "pickDenied", "pickUnknown"] },
    queue: { title: "MA-TEST-003 · Очередь уроков", actions: ["start", "pause", "resume", "stop", "profileB", "state"] },
    skills: { title: "MA-TEST-004 · Гибкие навыки", actions: ["skills", "skillsSwitch", "skillsQuota"] },
    reports: { title: "MA-TEST-005 · История отчётов", actions: ["seed", "list", "ownId", "profileA", "profileB", "clear"] },
    journey: { title: "MA-TEST-006 · Комплексный сценарий", actions: ["schedule", "start", "pause", "resume", "stop", "skills", "list", "profileB", "ownId"] }
};

const windowId = 7;
const date = "2026-12-05";

function createScenario(which) {
    if (!Object.hasOwn(cases, which)) throw new Error("Неизвестный сценарий.");
    const harness = worker.createHarness();
    const tab = harness.tabs[0];
    let firstReportId;
    worker.useKtp(harness);
    harness.attachContent(tab, url => {
        if (url.pathname.endsWith("/schedule_items")) {
            const title = harness.io.profile === "901" ? "Синтетическое расписание А" : "Синтетическое расписание Б";
            return worker.ok([{ ...worker.row(title), scripts_new: [] }]);
        }
        if (url.pathname.endsWith("/uuids")) return worker.ok([worker.material]);
        throw new Error("Стенд отклонил неизвестный запрос расписания.");
    });

    const profileContext = () => ({ profileId: harness.io.profile, academicYearId: "15" });
    const content = payload => harness.send({ target: "content", windowId, payload });
    const run = name => harness.send({ action: "lessons_run:" + name, windowId });
    const report = (name, data = {}) => harness.send({ action: "reports:" + name, windowId, ...data });
    function setProfile(id) {
        harness.changeProfile(id);
        return { status: "PROFILE_SELECTED", profile: id === "901" ? "А" : "Б" };
    }

    function result(reply, details = {}) {
        return { ok: reply.ok, status: reply.code || (reply.ok ? "OK" : "REFUSED"), ...details };
    }

    async function pick(kind) {
        const request = structuredClone(worker.smartPick);
        const reads = harness.reads.length;
        if (kind === "pickDenied") request.profileContext.profileId = "902";
        const before = harness.io.workerFetch;
        if (kind === "pickUnknown") harness.io.workerFetch = async () => worker.ok([]);
        try {
            const reply = await harness.send(request, tab);
            return {
                ok: reply.result?.ok ?? reply.ok,
                status: reply.result?.reason || reply.result?.source || reply.code,
                material: reply.result?.scenario?.id ?? null,
                mockReads: harness.reads.length - reads
            };
        } finally {
            harness.io.workerFetch = before;
        }
    }

    async function processSkills(kind) {
        const h = skills.createHarness();
        h.changeProfile(Number(harness.io.profile));
        if (kind === "skillsSwitch") {
            h.hooks.read = url => {
                if (url.pathname.endsWith("/periods")) {
                    h.changeProfile(902);
                    setProfile("902");
                }
            };
        }
        h.hooks.reportHandler = async message => {
            const previous = harness.io.beforeStorageWrite;
            if (kind === "skillsQuota") harness.io.beforeStorageWrite = values => {
                if (values.reportHistory) throw Error("Synthetic storage quota");
            };
            try {
                const reply = await harness.send(message, tab);
                if (harness.io.profile === "901" && reply.ok) firstReportId ??= reply.id;
                return reply;
            } finally {
                harness.io.beforeStorageWrite = previous;
            }
        };
        h.startClasses(harness.io.profile, false);
        for (let i = 0; i < 30 && h.window.isMeshRobotRunning; i++) await skills.tick();
        if (h.window.isMeshRobotRunning) throw new Error("Обработка не завершилась.");
        const end = h.traffic.find(message => message.type === "finish" || message.type === "error");
        if (!end) throw new Error("Контроллер не вернул итог.");
        return {
            ok: !end.isError, status: end.reportErrorCode || end.type.toUpperCase(),
            summary: end.summary, syntheticWrites: skills.writes(h).length
        };
    }

    async function seed() {
        harness.local.set("reportHistory", [{ id: "ownerless-fixture", assistantId: "skills" }]);
        for (const id of ["901", "902"]) {
            setProfile(id);
            const saved = await harness.send({
                action: "reports:save", profileContext: profileContext(),
                report: { assistantId: "skills", assistant: id === "901" ? "Синтетический отчёт А" : "Синтетический отчёт Б", items: [] }
            }, tab);
            if (!saved.ok) throw new Error("Фикстура отчёта не сохранена: " + saved.code);
            if (id === "901") firstReportId = saved.id;
        }
        setProfile("901");
        return { ok: true, status: "FIXTURES_READY", profile: "А" };
    }

    return async action => {
        if (!cases[which].actions.includes(action)) throw new Error("Действие недоступно в сценарии.");
        if (action.startsWith("pick")) return pick(action);
        if (action.startsWith("skills")) return processSkills(action);
        if (action === "profileA" || action === "profileB") return setProfile(action === "profileA" ? "901" : "902");
        if (action === "schedule") {
            const reply = await content({ action: "fetch_today_schedule" });
            return result(reply, { rows: reply.lessons?.map(row => row.displayTitle) ?? [] });
        }
        if (action === "start") {
            const reply = await content({ action: "start_lessons", scheduleDate: date, allRemaining: true, autoAttach: true });
            return result(reply, { queue: reply.state?.queue.map(item => ({ title: item.displayTitle, source: item.pickedSource })) ?? [],
                mockOpenings: harness.created.length });
        }
        if (["pause", "resume", "stop", "state"].includes(action)) {
            const reply = await run(action);
            return result(reply, { queueState: reply.state?.status ?? null, reportSaved: Boolean(reply.reportId),
                mockOpenings: harness.created.length });
        }
        if (action === "seed") return seed();
        if (action === "list") {
            const reply = await report("list");
            return result(reply, { reports: reply.reports?.map(report => report.assistant) ?? [] });
        }
        if (action === "clear") return result(await report("clear", { profileContext: profileContext() }));
        return result(await report("get", { id: firstReportId || "absent-fixture" }));
    };
}

module.exports = { cases, createScenario };
