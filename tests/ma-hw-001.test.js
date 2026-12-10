const assert = require("node:assert/strict");
const { test } = require("node:test");
require("../app/js/subject-context.js");
require("../app/js/assistants/no-homework.js");

const { plan, createSimulation, example } = globalThis.MeshNoHomework;
const morning = Date.parse("2026-12-06T09:00:00+03:00");
const clock = () => morning;
const today = "2026-12-06";
const fixture = () => example(morning);
const scope = data => ({ from: today, through: data.publishedThrough, groups: [1, 2] });

test("groups by exact date, group and subject; an occupied lesson protects its whole slot", () => {
    const data = fixture();
    const result = plan(data, scope(data), today);
    assert.deepEqual(result.keys, ["2026-12-07/1/1", "2026-12-07/2/1", "2026-12-10/1/2"]);
    assert.equal(result.occupied, 3); // Ordinary, digital, and existing no-homework marker.
    assert.deepEqual(plan(data, { ...scope(data), groups: [2] }, today).keys, ["2026-12-07/2/1"]);
    data.pages[1].rows.push({ ...data.pages[0].rows[1], id: 11, subjectId: 3 });
    assert.ok(plan(data, scope(data), today).keys.includes("2026-12-07/1/3"));
});

test("refuses unknown homework, incomplete pages, read failure, duplicates and foreign rows", () => {
    const invalid = [
        ["UNKNOWN_HOMEWORK", data => { delete data.pages[0].rows[2].state; }],
        ["INCOMPLETE", data => { data.pages.length = 1; }],
        ["INCOMPLETE", data => { delete data.pages[0]; }],
        ["READ_FAILED", data => { data.readFailed = true; }],
        ["INVALID_RECORD", data => { data.pages[1].rows[0].id = 2; }],
        ["CONTEXT_CHANGED", data => { data.pages[1].rows[0].context.profileId = "999"; }],
        ["INVALID_GROUPS", data => { data.groups.push(null); }],
        ["CONTRACT_UNVERIFIED", data => { data.synthetic = false; }]
    ];
    for (const [code, change] of invalid) {
        const data = fixture();
        change(data);
        assert.deepEqual(plan(data, scope(data), today), { ok: false, code });
    }
});

test("rejects dates outside the published span and handles Moscow midnight", () => {
    const data = fixture();
    for (const input of [
        { from: "2026-12-05" }, { from: "2026-12-12", through: "2026-12-07" },
        { through: "2026-12-13" }, { through: "2026-02-30" }
    ]) {
        assert.equal(plan(data, { ...scope(data), ...input }, today).code, "INVALID_RANGE");
    }
    assert.equal(example(Date.parse("2026-12-05T21:00:00Z")).coveredFrom, today);
    assert.equal(plan(data, { ...scope(data), through: today }, today).keys.length, 0);
});

test("requires confirmation, allows one active run, and stops before the next write simulation", async () => {
    const data = fixture();
    let runs = 0;
    let finish;
    const sim = createSimulation(data, { clock, outcome() {
        runs++;
        return new Promise(resolve => { finish = resolve; });
    } });
    assert.equal(sim.check(scope(data)).candidates, 3);
    assert.equal((await sim.apply(false)).code, "CONFIRMATION_REQUIRED");
    const result = sim.apply(true);
    assert.equal((await sim.apply(true)).code, "BUSY");
    sim.stop();
    finish("applied");
    assert.deepEqual(await result, { ok: true, code: "STOPPED", applied: 1, skipped: 0, uncertain: 0, total: 3 });
    assert.equal(runs, 1);
    assert.equal(sim.check(scope(data)).candidates, 2);
});

test("rechecks occupancy after waiting and does not retry an uncertain result", async () => {
    const data = fixture();
    const attempts = [];
    const sim = createSimulation(data, { clock,
        pause: async () => { data.pages[0].rows[1].state = "digital"; },
        outcome: async key => { attempts.push(key); throw Error("synthetic transport"); }
    });
    assert.equal(sim.check(scope(data)).candidates, 3);
    assert.equal((await sim.apply(true)).code, "UNKNOWN_RESULT");
    assert.deepEqual(sim.getReport(), { code: "UNKNOWN_RESULT", applied: 0, skipped: 1, uncertain: 1, total: 3 });
    assert.equal(sim.check(scope(data)).candidates, 1);
    await sim.apply(true);
    assert.equal(new Set(attempts).size, attempts.length);
});

test("withholds late results and reports upon profile, year or snapshot change", async () => {
    for (const key of ["profileId", "academicYearId", "snapshotOwner"]) {
        const data = fixture();
        let finish;
        const sim = createSimulation(data, { clock, outcome: () => new Promise(resolve => { finish = resolve; }) });
        sim.check(scope(data));
        const pending = sim.apply(true);
        await Promise.resolve();
        if (key === "snapshotOwner") data.snapshotOwner = { ...data.snapshotOwner, profileId: "999" };
        else data.context[key] = "999";
        finish("applied");
        assert.equal((await pending).code, "CONTEXT_CHANGED");
        assert.equal(sim.getReport(), null);
    }
});

test("drops stale confirmation when the next check fails and rejects changes in the publication boundary", async () => {
    const data = fixture();
    const sim = createSimulation(data, { clock });
    sim.check(scope(data));
    assert.equal(sim.check({ ...scope(data), groups: [] }).code, "INVALID_GROUPS");
    assert.equal((await sim.apply(true)).code, "CONFIRMATION_REQUIRED");
    sim.check(scope(data));
    data.publishedThrough = "2026-12-11";
    assert.equal((await sim.apply(true)).code, "CONTEXT_CHANGED");
    assert.equal(sim.getReport(), null);
});
