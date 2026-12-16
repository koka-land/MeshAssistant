const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const script = name => fs.readFileSync(path.join(__dirname, "../app/js", name), "utf8");
const day = new Date(Date.now() + 10800000).toISOString().slice(0, 10);
const original = "11111111-2222-4333-a444-555555555555";
const local = "99999999-2222-4333-a444-555555555555";
const material = { uuid: local, original_uuid: original, learningTargets: { forHome: true, forLesson: true } };
const lesson = { id: 1, lesson_id: 7, lesson_plan_id: 6, group_id: 3, subject_id: 4, teacher_id: 101, class_level: 5,
    iso_date_time: day + "T10:00:00", lesson_name: "Условия в алгоритмах", ordinal: 23, is_hw_planned: false,
    didactic_units: [{ id: 80, integration_id: 8 }], scripts_new: [material] };
const row = { uuid: original, name: "ДЗ 42. Условия в алгоритмах", subject_ids: ["4"], class_level_ids: ["5"],
    theme_frame_ids: ["8"], tags: [{ name: "цдз" }], business_type: "test_specification", auto_check: null,
    card_url: "https://uchebnik.mos.ru/material/" + original };
const profile = { profileId: "101", academicYearId: "14" };

function harness(items = [lesson], catalogue = () => [row]) {
    let connect, changed = false;
    const calls = [];
    const env = {
        URLSearchParams, AbortController, AbortSignal,
        chrome: { runtime: { getURL: n => "chrome-extension://fixture/" + n, onConnect: { addListener: fn => connect = fn } } },
        MOS_SCHOOL_ORIGIN: "https://school.mos.ru", smartPickContexts: new WeakMap(),
        readAvailableTeacherContext: async () => ({ owner: profile, headers: {} }),
        requireInitiatingProfile(expected, owner) {
            assert.ok(env.MeshSubjectContext.sameProfileContext(expected, owner));
        },
        assertSmartPickContext: async () => { if (changed) throw Error("changed"); },
        readSmartPickJson: async (url, opts) => {
            const u = new URL(url);
            assert.equal(u.origin, env.MOS_SCHOOL_ORIGIN);
            assert.equal(opts.redirect, "error");
            calls.push([u.pathname, opts.body && JSON.parse(opts.body)]);
            if (u.pathname.endsWith("/schedule_items")) {
                assert.equal(opts.method, undefined);
                assert.equal(u.searchParams.get("teacher_id"), profile.profileId);
                assert.equal(u.searchParams.get("from"), day);
                return items;
            }
            if (u.pathname.endsWith("/lesson_plans/6")) return { id: 6, class_level_id: 5, subject_id: 4,
                modules: [{ topics: [{ lessons: [{ id: 7, scripts: JSON.stringify([material]) }] }] }] };
            assert.equal(u.pathname, "/api/lib/search/v3/materials");
            assert.equal(opts.method, "POST");
            return { data: await catalogue(JSON.parse(opts.body).query.filter, opts.signal) };
        }
    };
    vm.createContext(env);
    for (const file of ["subject-context.js", "assistants/cdz-read.js"]) vm.runInContext(script(file), env);
    let cancel;
    const run = async (mode, extra = {}, sender = { url: env.chrome.runtime.getURL("sidepanel.html") }) => {
        let handle;
        const responses = [];
        connect({ name: "cdz-preview", sender, onMessage: { addListener: fn => handle = fn },
            onDisconnect: { addListener: fn => cancel = fn }, postMessage: value => responses.push(value) });
        await handle?.({ mode, profile, windowId: 1, ...extra });
        return responses;
    };
    async function keys() {
        return (await run("schedule")).at(-1).slots.map(x => x.key);
    }
    const pick = async (mode = "pick") => (await run(mode, { keys: await keys() })).find(r => r.result || r.error);
    return { calls, run, keys, pick, cancel: () => cancel(), change: () => { changed = true; } };
}

test("CDZ: forHome uses original_uuid, retains unknown auto-check, no library broadening", async () => {
    const h = harness();
    const { result } = await h.pick();
    assert.equal(result.source, "home");
    assert.equal(result.picks[0].auto, null);
    assert.equal(result.picks[0].card, row.card_url);
    assert.deepEqual(h.calls.filter(c=>c[1]).map(c=>c[1].query.filter), [{ uuids: [original] }]);
});
test("CDZ: string scripts and legacy plan metadata", async () => {
    for (const item of [{ ...lesson, scripts_new: [], scripts: JSON.stringify([material]) },
        { ...lesson, class_level: null, subject_id: null, scripts_new: null }]) {
        assert.equal((await harness([item]).pick()).result.source, "home");
    }
});
test("CDZ: same time groups stay separate, batch reuses one lookup", async () => {
    const h = harness([lesson, { ...lesson, id: 2, group_id: 9 }]);
    const keys = await h.keys();
    assert.notEqual(keys[0], keys[1]);
    const results = await h.run("pick", { keys });
    assert.equal(results.filter(r => r.result).length, 2);
    assert.equal(h.calls.filter(c => c[1]).length, 1);
});
test("CDZ: search by integration IDs, exact title before rating, reject wrong grade and individual tasks", async () => {
    const h = harness([{ ...lesson, scripts_new: [] }], () => [
        { ...row, uuid: local, name: "Другой тест", rating: 5, user_votes_count: 70, auto_check: true },
        { ...row, class_level_ids: [7] }, { ...row, business_type: "test_task" }, row, row
    ]);
    const { result } = await h.pick();
    assert.equal(result.picks.length, 2);
    assert.equal(result.picks[0].title, row.name);
    assert.deepEqual(h.calls.at(-1)[1].query.filter, { class_level_ids:[5], tags:["цдз"], theme_frame_ids:[8] });
});
test("CDZ: manual alternatives use topic, keep subject and exclude arbitrary URLs", async () => {
    const h = harness([lesson], () => [{ ...row, subject_ids:[8] }, { ...row, card_url:"https://example.org/" }]);
    const { result } = await h.pick("library");
    assert.equal(result.source, "library");
    assert.equal(result.picks.length, 1);
    assert.equal(result.picks[0].card, null);
});
test("CDZ: unreturned KTP binding is not silently replaced", async () => {
    const h = harness([lesson], () => [{ ...row, uuid:local }]);
    assert.equal((await h.pick()).result.code, "CDZ_BINDING");
    assert.equal(h.calls.length, 3);
});
test("CDZ: malformed KTP or absent topic is visible", async () => {
    assert.equal((await harness([{ ...lesson, scripts_new:null, scripts:"[" }]).pick()).result.code, "CDZ_PLAN_FORMAT");
    assert.equal((await harness([{ ...lesson, scripts_new:[], didactic_units:[] }]).pick()).result.code, "CDZ_TOPIC");
});
test("CDZ: other senders and other profiles cannot read", async () => {
    const h = harness();
    assert.equal((await h.run("schedule", {}, {tab:{},url:"https://example.org"})).length, 0);
    assert.equal((await h.run("schedule",{profile:{...profile,profileId:2}})).at(-1).error,"CDZ_SESSION");
    assert.equal(h.calls.length,0);
});
test("CDZ: recheck after response prevents stale results", async () => {
    const h = harness([lesson], () => { h.change(); return [row]; });
    assert.equal((await h.pick()).error, "CDZ_SESSION");
});
test("CDZ: closing the port aborts the active request and suppresses late replies", async () => {
    const h = harness([lesson], (_,signal) => { h.cancel(); assert.ok(signal.aborted); return [row]; });
    assert.equal(await h.pick(),undefined);
});
test("CDZ: selection invalidated when lesson moves groups", async () => {
    const items = [{...lesson}], h = harness(items), keys = await h.keys();
    items[0].group_id = 17;
    assert.equal((await h.run("pick",{keys})).at(-1).error,"CDZ_CHANGED");
});
test("CDZ: no record from a different day or teacher", async () => {
    for(const l of [{ ...lesson, teacher_id: 888 },{ ...lesson, iso_date_time:"2001-01-01T10:00:00" }]){
        assert.ok((await harness([l]).run("schedule")).at(-1).error);
    }
});
