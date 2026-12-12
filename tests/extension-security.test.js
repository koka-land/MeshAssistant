/** Synthetic I/O through the actual skills assistant and content controller. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const privateMarker = "synthetic-private-api-detail";
const profile = id => "aupd_token=synthetic-token-" + id + "; profile_id=" + id + "; aid=15";
const scripts = ["js/subject-context.js", "js/settings.js", "js/content-core.js", "js/assistants/skills.js", "content.js"];
const response = data => ({ ok: true, json: async () => data });
const student = {
    id: 33, person_id: 44, short_name: "Synthetic learner", school_id: 77,
    groups: [{ id: 21, subject_id: 55 }], class_unit: { class_level_id: 66 }
};

function createHarness() {
    const calls = [];
    const traffic = [];
    const logs = [];
    const document = { cookie: profile(901), querySelector() { return null; } };
    const window = { location: new URL("https://school.mos.ru/journal") };
    let listener;

    const hooks = {
        afterPanel: null, wait: null, read: null, reportReply: { ok: true, id: "synthetic-report" },
        async fetch(url) {
            switch (url.pathname.split("/").at(-1)) {
            case "sessions": return response({ profiles: [{ id: 700, type: "teacher" }, { id: 901, type: "teacher" }] });
            case "schedule_items": return response([{ group_id: 21, class_unit_name: "7-A" }]);
            case "student_profiles": return response([student]);
            case "marks": return response([{ student_profile_id: 33, values: [{ grade: { five: 4 } }] }]);
            case "attendances": return response([]);
            case "control_forms": return response([]);
            case "periods": return response({ periods: [{ is_current: true, period_id: 12 }] });
            case "survey": return response({});
            default: throw Error("Unexpected synthetic endpoint");
            }
        }
    };
    const env = vm.createContext({
        document, window, URL,
        console: {
            log(...args) { logs.push(args); },
            warn(...args) { logs.push(args); },
            error(...args) { logs.push(args); }
        },
        setTimeout(callback, ms) {
            if (hooks.wait && ms === 150) { hooks.wait(callback); return; }
            queueMicrotask(callback);
        },
        chrome: {
            storage: { local: { async get() { return {}; } } },
            runtime: {
                onMessage: { addListener(fn) { listener = fn; } },
                async sendMessage(message, callback) {
                    traffic.push(structuredClone(message));
                    hooks.afterPanel?.(message);
                    callback?.(hooks.reportReply);
                }
            }
        },
        async fetch(url, options) {
            const parsed = new URL(url);
            assert.equal(parsed.hostname, "school.mos.ru");
            calls.push({ parsed, options });
            const result = await hooks.fetch(parsed, options);
            if (!hooks.read || !result.ok) return result;
            return { ...result, json: async () => {
                const data = await result.json();
                hooks.read(parsed);
                return data;
            } };
        }
    });
    for (const script of scripts) {
        vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "app", script), "utf8"), env, { filename: script });
    }
    const processSkills = () => window.MeshAssistants.skills.processAPI(
        true, "7-A", window.MeshCore.DEFAULT_SETTINGS, null, 21
    );
    return {
        hooks, calls, traffic, logs, window, core: window.MeshCore, processSkills,
        changeProfile(id) { document.cookie = profile(id); },
        requestClasses(profileId) {
            return new Promise(resolve => listener({
                action: "fetch_skills_classes", profileContext: { profileId, academicYearId: "15" }
            }, {}, resolve));
        },
        startSelection(selectedClasses, forceRecalc, profileId = "901") {
            return listener({
                action: "start", forceRecalc, selectedClasses,
                profileContext: { profileId, academicYearId: "15" }
            }, {});
        },
        startClasses(profileId = "901", includeSecond = true) {
            return listener({
                action: "start",
                profileContext: { profileId, academicYearId: "15" },
                selectedClasses: [
                    { className: "7-A", groupIds: [21] },
                    ...(includeSecond ? [{ className: "7-B", groupIds: [22] }] : [])
                ]
            }, {});
        }
    };
}

const writes = harness => harness.calls.filter(call => call.options.method === "POST");
const tick = () => new Promise(resolve => setImmediate(resolve));

const tests = [
    ["Stable skills context reaches the synthetic write with pinned authorization", async () => {
        const h = createHarness();
        const result = await h.processSkills();
        assert.equal(result.processed, 1);
        assert.equal(writes(h).length, 1);
        assert.equal(writes(h)[0].options.headers["profile-id"], "901");
        assert.equal(writes(h)[0].options.headers.aid, "15");
        assert.equal(writes(h)[0].options.headers.Authorization, "Bearer synthetic-token-901");
        assert.equal(JSON.parse(writes(h)[0].options.body).student_person_id, 44);
        assert.doesNotMatch(JSON.stringify(h.logs), /Synthetic learner|synthetic-token/);
    }],
    ["Profile switch during the pause after reads prevents any write", async () => {
        const h = createHarness();
        let wake;
        h.hooks.wait = callback => { wake = callback; };
        h.hooks.read = url => {
            if (url.pathname.endsWith("/control_forms")) h.window.meshRobotPaused = true;
        };
        const pending = h.processSkills();
        await tick();
        assert.equal(typeof wake, "function");
        h.changeProfile(902);
        h.window.meshRobotPaused = false;
        wake();
        await assert.rejects(pending, { code: "PROFILE_CONTEXT_CHANGED" });
        assert.equal(writes(h).length, 0);
    }],
    ["Profile switch while reading a period is detected before survey submission", async () => {
        const h = createHarness();
        h.hooks.read = url => {
            if (url.pathname.endsWith("/periods")) h.changeProfile(902);
        };
        await assert.rejects(h.processSkills(), { code: "PROFILE_CONTEXT_CHANGED" });
        assert.equal(writes(h).length, 0);
    }],
    ["Profile switch after the first learner write prevents a second submission", async () => {
        const h = createHarness();
        const original = h.hooks.fetch;
        h.hooks.fetch = url => {
            if (url.pathname.endsWith("/student_profiles")) {
                return response([student, { ...student, id: 34, person_id: 45 }]);
            }
            if (url.pathname.endsWith("/marks")) {
                return response([33, 34].map(id => ({
                    student_profile_id: id, values: [{ grade: { five: 4 } }]
                })));
            }
            return original(url);
        };
        h.hooks.read = url => {
            if (url.pathname.endsWith("/survey")) h.changeProfile(902);
        };
        await assert.rejects(h.processSkills(), { code: "PROFILE_CONTEXT_CHANGED" });
        assert.deepEqual(writes(h).map(call => JSON.parse(call.options.body).student_person_id), [44]);
    }],
    ["Controller pins one profile across classes and does not save a report under the next profile", async () => {
        const h = createHarness();
        h.hooks.afterPanel = message => {
            if (message.type === "skills_class_done") h.changeProfile(902);
        };
        h.startClasses();
        await tick();
        assert.equal(h.window.isMeshRobotRunning, false);
        assert.equal(writes(h).length, 1);
        assert.equal(h.calls.filter(call => call.parsed.pathname.endsWith("student_profiles")).length, 1);
        assert.ok(!h.traffic.some(message => message.action === "reports:save"));
        assert.match(h.traffic.find(message => message.type === "error").summary, /Профиль или учебный год/);
    }],
    ["Class loading returns the verified profile and refuses stale expected context", async () => {
        const h = createHarness();
        const classes = await h.requestClasses("901");
        assert.equal(classes.ok, true);
        assert.equal(classes.profileContext.profileId, "901");
        assert.equal(classes.classes[0].groupIds[0], "21");
        h.changeProfile(902);
        const refused = await h.requestClasses("901");
        assert.equal(refused.ok, false);
        assert.equal(refused.classes, undefined);
        assert.equal(h.calls.length, 2);
    }],
    ["Selections prepared under another profile are refused before any class read", async () => {
        const h = createHarness();
        h.changeProfile(902);
        h.startClasses("901");
        await tick();
        assert.equal(h.window.isMeshRobotRunning, false);
        assert.equal(h.calls.length, 0);
        assert.match(h.traffic.find(message => message.type === "error").summary, /Профиль или учебный год/);
    }],
    ["NUI-REPORT-002: confirmed subjects follow the group and learner references stay local to the report", async () => {
        for (const { forceRecalc, reverse, incomplete } of [
            { forceRecalc: false },
            { forceRecalc: true },
            { forceRecalc: true, reverse: true },
            { forceRecalc: true, incomplete: true }
        ]) {
            const h = createHarness();
            const groups = [{ id: 21, subject_id: 55 }, { id: 22, subject_id: 56 }];
            const shared = { ...student, groups };
            const learnerB = { ...student, id: 34, person_id: 145, short_name: "Synthetic learner B", groups: [groups[0]] };
            const learnerC = { ...student, id: 35, person_id: 146, short_name: "Synthetic learner C", groups: [groups[1]] };
            const savedAnswers = new Set();
            const surveyCalls = [];
            const rosterReads = [];
            const defaultFetch = h.hooks.fetch;
            h.hooks.fetch = (url, options) => {
                const groupId = Number(url.searchParams.get("group_ids"));
                switch (url.pathname.split("/").at(-1)) {
                    case "schedule_items": return response(groups.map((group, i) => ({
                        group_id: group.id, subject_id: group.subject_id,
                        class_unit_name: "Синтетический класс", subject_name: "Синтетический предмет " + (i + 1)
                    })));
                    case "student_profiles": {
                        rosterReads.push(groupId);
                        if (incomplete && groupId === 22) return response(Array(150).fill(shared));
                        return response([shared, groupId === 21 ? learnerB : learnerC]);
                    }
                    case "marks": return response([shared, groupId === 21 ? learnerB : learnerC].map(learner => ({
                        student_profile_id: learner.id, values: [{ grade: { five: groupId === 21 ? 5 : 2 } }]
                    })));
                    case "periods": {
                        const personId = Number(url.searchParams.get("student_person_id"));
                        return response({ periods: [{
                            is_current: true, period_id: 12, exist_teacher_answer: savedAnswers.has(personId)
                        }] });
                    }
                    case "survey": {
                        const body = JSON.parse(options.body);
                        savedAnswers.add(body.student_person_id);
                        if (forceRecalc) assert.equal(rosterReads.length, 2, "All rosters must be read before any write");
                        surveyCalls.push(body);
                        return response({});
                    }
                    default: return defaultFetch(url, options);
                }
            };
            const selection = await h.requestClasses("901");
            assert.equal(selection.ok, true);
            if (reverse) selection.classes[0].groupIds.reverse();
            h.startSelection(selection.classes, forceRecalc);
            await tick();
            if (incomplete) {
                assert.equal(surveyCalls.length, 0);
                assert.ok(h.traffic.some(message => message.type === "error"));
                continue;
            }
            assert.deepEqual(rosterReads, reverse ? [22, 21] : [21, 22]);
            const report = h.traffic.find(message => message.action === "reports:save").report;
            assert.equal(report.items.length, 4);
            assert.deepEqual(report.items.map(row => [row.groupId, row.subjectId, row.subjectName])
                .sort((a, b) => a[0] - b[0]), [
                [21, 55, "Синтетический предмет 1"], [21, 55, "Синтетический предмет 1"],
                [22, 56, "Синтетический предмет 2"], [22, 56, "Синтетический предмет 2"]
            ]);
            assert.deepEqual(report.items.map(row => row.studentRef), [1, 2, 1, 3]);
            assert.doesNotMatch(JSON.stringify(report), /person_id|student_profile_id|synthetic-token/);
            const repeats = surveyCalls.filter(call => call.student_person_id === shared.person_id);
            assert.equal(repeats.length, forceRecalc ? 0 : 1);
            assert.ok(surveyCalls.every(call => call.period_id === 12 && !("subject_id" in call) && !("group_id" in call)));
            assert.equal(report.summary.success, forceRecalc ? 2 : 3);
            assert.equal(report.summary.skipped, forceRecalc ? 0 : 1);
            if (forceRecalc) {
                assert.deepEqual(surveyCalls.map(call => call.student_person_id).sort(), [145, 146]);
                assert.equal(report.summary.noData, 2);
                for (const row of report.items.filter(row => row.studentRef === 1)) {
                    assert.equal(row.status, "skipped");
                    assert.equal(row.disputed, true);
                    assert.match(row.note, /несколько выбранных групп/);
                }
            }
        }
    }],
    ["NUI-REPORT-002: a conflicting schedule title cannot be assigned to a roster subject", async () => {
        const h = createHarness();
        const defaultFetch = h.hooks.fetch;
        h.hooks.fetch = (url, options) => url.pathname.endsWith("/schedule_items")
            ? response(["Название А", "Название Б"].map(subject_name => ({
                class_unit_name: "7-A", group_id: 21, subject_id: 55, subject_name
            })))
            : defaultFetch(url, options);
        const selection = await h.requestClasses("901");
        h.startSelection(selection.classes, false);
        await tick();
        const row = h.traffic.find(message => message.action === "reports:save").report.items[0];
        assert.equal(row.groupId, 21);
        assert.equal(row.subjectId, 55);
        assert.equal(row.subjectName, undefined);
    }],
    ["HTTP, parse, and network failures omit raw API body, identifiers and tokens from panel and console", async () => {
        for (const [fail, publicCode, expected] of [
            [() => ({ ok: false, status: 503, text() { throw Error("API body should never be read"); } }),
                "API_HTTP_ERROR", /HTTP 503/],
            [() => ({ ok: true, json() { throw Error(privateMarker); } }), "API_RESPONSE_INVALID", /прочитать ответ/],
            [() => { throw Error(privateMarker); }, "API_NETWORK_ERROR", /связаться с API/]
        ]) {
            const h = createHarness();
            h.hooks.fetch = fail;
            const requested = "https://school.mos.ru/synthetic-student?person_id=" + privateMarker;
            await assert.rejects(h.core.apiFetch(requested), error => {
                assert.equal(error.code, publicCode);
                assert.match(error.message, expected);
                assert.ok(!error.message.includes(privateMarker));
                assert.ok(!error.message.includes(requested));
                return true;
            });
            h.startClasses();
            await tick();
            assert.match(h.traffic.find(message => message.type === "error").summary, expected);
            assert.doesNotMatch(JSON.stringify([h.traffic, h.logs]), /synthetic-private|student_profiles|synthetic-token/);
        }
    }],
    ["Skills preserves completed writes but signals that the report failed to save", async () => {
        const h = createHarness();
        h.hooks.reportReply = { ok: false, code: "STORAGE_ERROR", error: privateMarker };
        h.startClasses("901", false);
        await tick();
        const finish = h.traffic.find(message => message.type === "finish");
        assert.equal(writes(h).length, 1);
        assert.equal(h.traffic.filter(message => message.action === "reports:save").length, 1);
        assert.equal(finish.reportErrorCode, "REPORT_STORAGE_ERROR");
        assert.equal(finish.isError, true);
        assert.notEqual(finish.title, "Готово!");
        assert.match(finish.summary, /Не удалось сохранить отчёт/);
        assert.doesNotMatch(JSON.stringify([finish, h.logs]), /synthetic-private/);
    }],
    ["Report-save messages carry the verified profile and year, with authorization kept local", async () => {
        const h = createHarness();
        await h.core.saveReportToHistory({ assistantId: "skills", items: [] }, h.core.captureApiContext());
        const message = h.traffic.find(item => item.action === "reports:save");
        assert.deepEqual(message.profileContext, { profileId: "901", academicYearId: "15" });
        assert.doesNotMatch(JSON.stringify(message), /synthetic-token|Authorization/);
    }]
];

(async () => {
    for (const [name, run] of tests) {
        await run();
        console.log("PASS: " + name);
    }
})().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
