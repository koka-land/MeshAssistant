"use strict";

const assert = require("node:assert/strict");
const { createScenario } = require("./functional.cjs");

async function main() {
    const pick = createScenario("pick");
    assert.deepEqual(await pick("pick"), { ok: true, status: "ktp_direct", material: "888", mockReads: 2 });
    assert.deepEqual(await pick("pickDenied"), { ok: false, status: "PROFILE_CONTEXT_CHANGED", material: null, mockReads: 0 });
    assert.equal((await pick("pickUnknown")).status, "SUBJECT_PROGRAMS_UNAVAILABLE");
    console.log("PASS MA-TEST-002");

    let queue = createScenario("queue");
    assert.equal((await queue("start")).queue[0].source, "ktp_direct");
    assert.equal((await queue("pause")).queueState, "paused");
    assert.equal((await queue("resume")).queueState, "running");
    assert.equal((await queue("stop")).reportSaved, true);
    assert.equal((await queue("state")).queueState, null);
    queue = createScenario("queue");
    await queue("start");
    await queue("pause");
    await queue("profileB");
    const denied = await queue("resume");
    assert.equal(denied.status, "PROFILE_CONTEXT_CHANGED");
    assert.equal(denied.mockOpenings, 1);
    console.log("PASS MA-TEST-003");

    const skills = createScenario("skills");
    assert.equal((await skills("skills")).syntheticWrites, 1);
    const quota = await skills("skillsQuota");
    assert.equal(quota.status, "REPORT_STORAGE_ERROR");
    assert.equal(quota.syntheticWrites, 1);
    const switched = await skills("skillsSwitch");
    assert.equal(switched.ok, false);
    assert.equal(switched.syntheticWrites, 0);
    console.log("PASS MA-TEST-004");

    const reports = createScenario("reports");
    await reports("seed");
    assert.deepEqual((await reports("list")).reports, ["Синтетический отчёт А"]);
    assert.equal((await reports("ownId")).ok, true);
    await reports("profileB");
    assert.deepEqual((await reports("list")).reports, ["Синтетический отчёт Б"]);
    assert.equal((await reports("ownId")).status, "REPORT_NOT_FOUND");
    assert.equal((await reports("clear")).ok, true);
    assert.deepEqual((await reports("list")).reports, []);
    await reports("profileA");
    assert.deepEqual((await reports("list")).reports, ["Синтетический отчёт А"]);
    console.log("PASS MA-TEST-005");

    const journey = createScenario("journey");
    assert.equal((await journey("schedule")).rows.length, 1);
    assert.equal((await journey("start")).queue[0].source, "ktp_direct");
    assert.equal((await journey("pause")).queueState, "paused");
    assert.equal((await journey("resume")).queueState, "running");
    assert.equal((await journey("stop")).reportSaved, true);
    assert.equal((await journey("skills")).syntheticWrites, 1);
    assert.deepEqual((await journey("list")).reports, ["Учебные умения", "Запуск уроков"]);
    await journey("profileB");
    assert.deepEqual((await journey("list")).reports, []);
    assert.equal((await journey("ownId")).status, "REPORT_NOT_FOUND");
    console.log("PASS MA-TEST-006");
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
