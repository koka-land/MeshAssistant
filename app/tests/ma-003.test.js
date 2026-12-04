/** MA-003A: pure contract tests; no real API or browser operations. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const source = fs.readFileSync(path.resolve(__dirname, "..", "background.js"), "utf8");
const marker = "// MA-003A: pure subject/year contract. Wiring to callers is a later step.";
const start = source.indexOf(marker);
const end = source.indexOf("const CONTENT_SCRIPT_FILES = [", start);
assert.ok(start >= 0 && end > start, "MA-003A contract block not found");
const sandbox = vm.createContext({});
vm.runInContext(source.slice(start, end), sandbox, {filename: "background.js:MA-003A"});
const api = {resolveAcademicYearId: sandbox.resolveAcademicYearId, normalizeSubjectContext: sandbox.normalizeSubjectContext};

function runContractTests(api, eq, report) {
    const tests = [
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
