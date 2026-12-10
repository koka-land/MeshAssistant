/** MA-003A: pure contract tests; no real API or browser operations. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const APP = path.resolve(__dirname, "..", "app");
const load = name => fs.readFileSync(path.join(APP, name), "utf8");
const sandbox = vm.createContext({});
vm.runInContext(load("js/subject-context.js"), sandbox, {filename: "subject-context.js"});
const api = sandbox.MeshSubjectContext;

function runContractTests(api, eq, report) {
    const tests = [
        ["invalid explicit reason and class-level warning", () => {
            eq(api.resolveAcademicYearId({explicit:"2026",profile:15}).reason,"INVALID_EXPLICIT");
            eq(api.resolveAcademicYearId({}).reason,"MISSING_OR_INVALID_SOURCES");
            const r=api.normalizeSubjectContext({academicYearId:15,subjectId:701,source:"explicit",classLevelId:"abc",classNumber:7});
            eq(r.warnings,["CLASS_LEVEL_ID_INVALID"]); eq(r.context.classLevelId,null);
        }],
        ["explicit before profile and cookie", () => {
            eq(api.resolveAcademicYearId({explicit:"15",profile:14,cookieAid:"13"}), {ok:true,academicYearId:"15",source:"explicit",warnings:["ACADEMIC_YEAR_SOURCE_MISMATCH"]});
        }],
        ["fresh profile wins over cookie, mismatch is explicit", () => {
            eq(api.resolveAcademicYearId({profile:15,cookieAid:"14"}), {ok:true,academicYearId:"15",source:"api_profile",warnings:["ACADEMIC_YEAR_SOURCE_MISMATCH"]});
        }],
        ["cookie fallback when profile unavailable", () => {
            eq(api.resolveAcademicYearId({profile:null,cookieAid:" 015 "}), {ok:true,academicYearId:"15",source:"cookie_aid",warnings:[]});
        }],
        ["calendar year, invalid explicit, missing year fail closed", () => {
            for (const input of [{},{profile:"2026",cookieAid:"0"},{explicit:"2026",profile:15},{explicit:true,cookieAid:"15"},{explicit:"1e2"}]) {
                eq(api.resolveAcademicYearId(input).code,"ACADEMIC_YEAR_MISSING");
            }
        }],
        ["multiple subjects stay independent", () => {
            const ids=[701,702,703,704];
            for (const subjectId of ids) {
                const r=api.normalizeSubjectContext({academicYearId:"15",subjectId,source:"api_schedule",subjectName:"Example"});
                eq(r.ok,true);
                eq(r.context.subjectId,subjectId);
                eq(r.context.programStatus,"unknown");
                eq(r.context.classLevelId,null);
            }
        }],
        ["name alone and unknown provenance are not subject confirmation", () => {
            eq(api.normalizeSubjectContext({academicYearId:"15",subjectName:"Example",source:"api_schedule"}).code,"SUBJECT_CONTEXT_MISSING");
            eq(api.normalizeSubjectContext({academicYearId:"15",subjectId:701}).code,"SUBJECT_CONTEXT_MISSING");
        }],
        ["class number is not a class level ID", () => {
            const base={academicYearId:15,subjectId:"701",source:"explicit",classNumber:7,classLevel:7};
            const a=api.normalizeSubjectContext(base).context;
            eq(a.classNumber,7); eq(a.classLevelId,null);
            eq(api.normalizeSubjectContext({...base,classLevelId:9901}).context.classLevelId,9901);
        }],
        ["program IDs normalized, deduplicated and sorted without mutation", () => {
            const ids=[33,"11",33,22];
            const input={academicYearId:15,subjectId:701,source:"api_ktp",programStatus:"known",subjectProgramIds:ids};
            const r=api.normalizeSubjectContext(input);
            eq(r.context.subjectProgramIds,[11,22,33]); eq(r.context.programStatus,"known");
            eq(ids,[33,"11",33,22]);
        }],
        ["empty, unknown and malformed program data are distinct", () => {
            const b={academicYearId:15,subjectId:701,source:"api_ktp"};
            eq(api.normalizeSubjectContext({...b,programStatus:"empty",subjectProgramIds:[]}).context.programStatus,"empty");
            for (const item of [{programStatus:"unknown",subjectProgramIds:[]},{programStatus:"known",subjectProgramIds:[11,null]},{programStatus:"known",subjectProgramIds:[]},{programStatus:"empty",subjectProgramIds:[11]},{subjectProgramIds:[]}]) {
                const c=api.normalizeSubjectContext({...b,...item}).context;
                eq(c.programStatus,"unknown"); eq(c.subjectProgramIds,[]);
            }
        }],
        ["invalid mandatory year is not replaced and IDs cannot be guessed", () => {
            eq(api.normalizeSubjectContext({academicYearId:"2026",subjectId:701,source:"explicit"}).code,"ACADEMIC_YEAR_MISSING");
            for (const subjectId of [true,0,-1,"12.5","1e3",null,Number.MAX_SAFE_INTEGER+1]) {
                eq(api.normalizeSubjectContext({academicYearId:"15",subjectId,source:"explicit"}).code,"SUBJECT_CONTEXT_MISSING");
            }
        }]
    ];
    for (const [name,test] of tests) { test(); report(name); }
    return tests.length;
}

const count = runContractTests(api, (actual, expected) => assert.equal(JSON.stringify(actual), JSON.stringify(expected)), name => console.log("PASS: " + name));
console.log("ALL " + count + " MA-003A CONTRACT TESTS PASSED");

// Exercise actual content-core and read-only schedule entry points using synthetic fetches.
async function integrationTests() {
    const calls = [];
    const env = vm.createContext({
        document: { cookie: "aupd_token=test_token; profile_id=701; aid=15" },
        window: {},
        URL,
        console: { log() {}, warn() {}, error() {} },
        fetch: async (url, options) => {
            calls.push({url: String(url), options});
            return {ok:true, json:async () => String(url).includes("/acl/v1/sessions")
                ? {profiles:[{id:701,type:"teacher"}]} : []};
        }
    });
    vm.runInContext(load("js/subject-context.js"), env, {filename:"subject-context.js"});
    vm.runInContext(load("js/settings.js"), env, {filename:"settings.js"});
    vm.runInContext(load("js/content-core.js"), env, {filename:"content-core.js"});
    vm.runInContext(load("js/assistants/lessons.js"), env, {filename:"lessons.js"});
    const core = env.window.MeshCore;
    const lessons = env.window.MeshLessons;
    await core.apiFetch("https://school.mos.ru/synthetic");
    assert.equal(calls.at(-1).options.headers.aid,"15");
    env.document.cookie = "aupd_token=test_token; profile_id=701; aid=16";
    await core.apiFetch("https://school.mos.ru/synthetic");
    assert.equal(calls.at(-1).options.headers.aid,"16");
    console.log("PASS: actual content API headers follow the current validated year");
    env.document.cookie = "aupd_token=test_token; profile_id=701";
    let n=calls.length;
    await assert.rejects(() => core.apiFetch("https://school.mos.ru/synthetic"), e => e.code === "ACADEMIC_YEAR_MISSING");
    assert.equal(calls.length,n);
    assert.equal((await lessons.syncTodaySchedule()).ok,false);
    assert.equal(calls.length,n);
    console.log("PASS: missing year stops content and schedule requests before fetch");
    for (const year of ["15","16"]) {
        env.document.cookie = "aupd_token=test_token; profile_id=701; aid="+year;
        assert.equal((await lessons.syncTodaySchedule()).ok,true);
        assert.equal(new URL(calls.at(-1).url).searchParams.get("academic_year_id"),year);
    }
    assert.equal(calls.filter(c=>c.url.includes("/acl/v1/sessions")).length,2);
    console.log("PASS: read-only schedule follows year changes without stale teacher cache");
    console.log("ALL 3 MA-003A INTEGRATION TESTS PASSED");
}
integrationTests().catch(error => { console.error(error); process.exitCode = 1; });
