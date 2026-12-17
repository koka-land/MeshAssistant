/** NSC-001A: active teacher resolution. Synthetic data only; no MES access. */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const app = path.resolve(__dirname, "..", "app");
const cookie = (profileId, aid = "15", token = "synthetic-token") =>
    `aupd_token=${token}; profile_id=${profileId}; aid=${aid}`;

const teacher = id => ({ id, type: "teacher" });
const admin = id => ({ id, type: "admin" });

function ok(data) {
    return { ok: true, status: 200, json: async () => data };
}

function createSkills({ profileCookie = "901", session, onSession, incognito = false }) {
    const calls = [];
    const env = {
        document: { cookie: cookie(profileCookie) },
        window: {},
        chrome: { extension: { inIncognitoContext: incognito } },
        URL,
        console: { log() {}, warn() {}, error() {} },
        setTimeout,
        Date
    };
    env.fetch = async (url, options = {}) => {
        const endpoint = new URL(url);
        calls.push({ pathname: endpoint.pathname, search: endpoint.searchParams, headers: options.headers || {}, method: options.method });
        if (endpoint.pathname.endsWith("/acl/v1/sessions")) {
            onSession?.(env);
            return session();
        }
        if (endpoint.pathname.endsWith("/schedule_items")) return ok([]);
        throw new Error("Unexpected synthetic endpoint");
    };
    vm.createContext(env);
    for (const file of ["js/subject-context.js", "js/settings.js", "js/content-core.js", "js/assistants/skills.js"]) {
        vm.runInContext(fs.readFileSync(path.join(app, file), "utf8"), env, { filename: file });
    }
    return { env, calls, skills: env.window.MeshAssistants.skills };
}

function apiContext(h) {
    return h.env.window.MeshCore.captureApiContext();
}

function selector(session, activeProfileId) {
    const env = vm.createContext({});
    vm.runInContext(fs.readFileSync(path.join(app, "js/subject-context.js"), "utf8"), env);
    return JSON.parse(JSON.stringify(env.MeshSubjectContext.selectActiveTeacherProfile(session, activeProfileId)));
}

test("one teacher profile matching the active profile is accepted", () => {
    assert.deepEqual(selector({ profiles: [teacher(901)] }, "901"), { ok: true, profileId: "901" });
});

test("teacher and administrator: the teacher matching the active profile is selected", () => {
    const session = { profiles: [admin(900), teacher(902)] };
    assert.deepEqual(selector(session, "902"), { ok: true, profileId: "902" });
    assert.equal(selector(session, "900").ok, false);
});

test("two teacher profiles of different organizations: only the active one is selected", () => {
    const session = { profiles: [teacher(901), teacher(902)] };
    assert.deepEqual(selector(session, "902"), { ok: true, profileId: "902" });
    assert.deepEqual(selector(session, "901"), { ok: true, profileId: "901" });
});

test("active profile not in the first position is selected, never profiles[0]", () => {
    const session = { profiles: [teacher(701), teacher(702), teacher(901)] };
    assert.deepEqual(selector(session, "901"), { ok: true, profileId: "901" });
});

test("active profile absent from the response fails closed", () => {
    assert.deepEqual(selector({ profiles: [teacher(701)] }, "901"), { ok: false, code: "PROFILE_CONTEXT_MISSING" });
});

test("active profile that is not a teacher fails closed", () => {
    assert.equal(selector({ profiles: [admin(901)] }, "901").ok, false);
    assert.equal(selector({ profiles: [{ id: 901, type: "student" }] }, "901").ok, false);
});

test("duplicate active identifier fails closed even when one entry is a teacher", () => {
    assert.equal(selector({ profiles: [teacher(901), teacher(901)] }, "901").ok, false);
    assert.equal(selector({ profiles: [admin(901), teacher(901)] }, "901").ok, false);
});

test("malformed sessions responses fail closed", () => {
    for (const session of [null, undefined, "text", {}, { profiles: "901" }, { profiles: null }]) {
        assert.equal(selector(session, "901").ok, false);
    }
    assert.equal(selector({ profiles: [null, "901", { id: "bad", type: "teacher" }] }, "901").ok, false);
});

test("missing or invalid active profile identifier fails closed", () => {
    assert.equal(selector({ profiles: [teacher(901)] }, "").ok, false);
    assert.equal(selector({ profiles: [teacher(901)] }, undefined).ok, false);
});

test("skills resolves the teacher from the active profile and uses it for schedule reads", async () => {
    const h = createSkills({
        profileCookie: "902",
        session: () => ok({ profiles: [teacher(901), teacher(902)] })
    });
    await h.skills.fetchTeacherClasses(apiContext(h));
    const schedule = h.calls.find(call => call.pathname.endsWith("/schedule_items"));
    assert.equal(schedule.search.get("teacher_id"), "902");
    assert.equal(schedule.headers["profile-id"], "902");
});

test("private skills class selection still reads the session using POST", async () => {
    const h = createSkills({ incognito: true, session: () => ok({ profiles: [teacher(901)] }) });
    assert.equal((await h.skills.fetchTeacherClasses(apiContext(h))).length, 0);
    assert.equal(h.calls[0].method, "POST");
    assert.match(h.calls[0].pathname, /\/sessions$/);
    assert.match(h.calls[1].pathname, /\/schedule_items$/);
});

test("skills refuses when the active profile is absent from sessions", async () => {
    const h = createSkills({ session: () => ok({ profiles: [teacher(701)] }) });
    await assert.rejects(h.skills.fetchTeacherClasses(apiContext(h)), /Не удалось определить ID учителя/);
    assert.equal(h.calls.some(call => call.pathname.endsWith("/schedule_items")), false);
});

test("skills refuses when sessions is unavailable or returns an error status", async () => {
    const failing = createSkills({ session: () => Promise.reject(new Error("synthetic network failure")) });
    await assert.rejects(failing.skills.fetchTeacherClasses(apiContext(failing)), /Не удалось определить ID учителя/);
    const status = createSkills({ session: () => ({ ok: false, status: 503, json: async () => ({}) }) });
    await assert.rejects(status.skills.fetchTeacherClasses(apiContext(status)), /Не удалось определить ID учителя/);
    assert.equal(status.calls.some(call => call.pathname.endsWith("/schedule_items")), false);
});

test("skills refuses malformed sessions body", async () => {
    const h = createSkills({ session: () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError("synthetic"); } }) });
    await assert.rejects(h.skills.fetchTeacherClasses(apiContext(h)), /Не удалось определить ID учителя/);
});

test("skills rejects when the active profile changes while sessions is in flight", async () => {
    const h = createSkills({
        profileCookie: "901",
        session: () => ok({ profiles: [teacher(901), teacher(902)] }),
        onSession: env => { env.document.cookie = cookie("902"); }
    });
    await assert.rejects(h.skills.fetchTeacherClasses(apiContext(h)), { code: "PROFILE_CONTEXT_CHANGED" });
    assert.equal(h.calls.some(call => call.pathname.endsWith("/schedule_items")), false);
});

test("skills rejects when the academic year changes while sessions is in flight", async () => {
    const h = createSkills({
        profileCookie: "901",
        session: () => ok({ profiles: [teacher(901)] }),
        onSession: env => { env.document.cookie = cookie("901", "16"); }
    });
    await assert.rejects(h.skills.fetchTeacherClasses(apiContext(h)), { code: "PROFILE_CONTEXT_CHANGED" });
});

test("schedule and skills share one pending session read, never a completed one", async () => {
    const h = createSkills({ session: () => ok({ profiles: [teacher(901)] }) });
    vm.runInContext(fs.readFileSync(path.join(app, "js/assistants/lessons.js"), "utf8"), h.env);
    const count = () => h.calls.filter(call => call.pathname.endsWith("/sessions")).length;
    const [schedule, classes] = await Promise.all([
        h.env.window.MeshLessons.syncTodaySchedule(),
        h.skills.fetchTeacherClasses(apiContext(h))
    ]);
    assert.equal(schedule.ok, true);
    assert.equal(classes.length, 0);
    assert.equal(count(), 1);
    await h.skills.fetchTeacherClasses(apiContext(h));
    assert.equal(count(), 2);
});

test("greeting obtains only a given name from the shared active teacher read", async () => {
    const h = createSkills({session: () => ok({first_name:" Александр ",last_name:"Тестов",profiles:[teacher(901)]})});
    vm.runInContext(fs.readFileSync(path.join(app, "js/assistants/lessons.js"), "utf8"), h.env);
    const names = [];
    await Promise.all([h.env.window.MeshLessons.syncTodaySchedule(),
        h.skills.fetchTeacherClasses(apiContext(h), value => names.push(value))]);
    assert.deepEqual(names, ["Александр"]);
    assert.equal(h.calls.filter(call => call.pathname.endsWith("/sessions")).length, 1);
    const other = createSkills({session: () => ok({first_name:"Другой",profiles:[teacher(902)]})});
    await assert.rejects(other.skills.fetchTeacherClasses(apiContext(other), value => names.push(value)));
    assert.deepEqual(names, ["Александр"]);
});
