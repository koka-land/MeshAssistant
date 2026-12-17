const test = require("node:test");
const assert = require("node:assert/strict");
require("../app/js/subject-context.js");
require("../dev/cdz/js/assistants/cdz-diagnostics.js");

const { pick } = globalThis.MeshCdzDiagnostics;
const scope = {
    profileId: 7, academicYearId: 12, subjectId: 41, classLevelId: 8,
    groupId: 52, planId: 63, lessonId: 74, sessionId: "fixture-a"
};
const units = [{ id: 101, programIds: [201] }, { id: 102, programIds: [202] }];
const request = { scope, units };
const sample = { kind: "synthetic-cdz", title: "Задание", scope, units };

test("CDZ requires the requested kind and matching DE/program pairs and ranks by distinct DE overlap", () => {
    const single = { ...sample, title: "Одно совпадение", units: [units[0], units[0]] };
    const crossed = { ...sample, units: [{ id: 101, programIds: [202] }, { id: 102, programIds: [201] }] };
    const scenario = { ...sample, kind: "LessonTemplate" };
    const malformed = { ...sample, units: [units[0], { id: 102, programIds: [null] }] };
    assert.deepEqual(pick(request, { scope, items: [single, crossed, scenario, malformed, sample] }), {
        code: "MATCHES_FOUND",
        matches: [
            { title: "Задание", didacticIds: [101, 102] },
            { title: "Одно совпадение", didacticIds: [101] }
        ]
    });
});

for (const [field, value] of Object.entries(scope)) {
    test("CDZ rejects foreign or unverified scope: " + field, () => {
        for (const replacement of [undefined, typeof value === "number" ? value + 1 : "fixture-b"]) {
            const other = { ...scope, [field]: replacement };
            assert.deepEqual(pick(request, { scope: other, items: [sample] }),
                { code: "CONTEXT_MISMATCH", matches: [] });
            assert.deepEqual(pick(request, { scope, items: [{ ...sample, scope: other }] }),
                { code: "NO_MATCHES", matches: [] });
        }
        const incomplete = { ...scope, [field]: undefined };
        assert.deepEqual(pick({ ...request, scope: incomplete }, { scope, items: [sample] }),
            { code: "CONTEXT_UNVERIFIED", matches: [] });
    });
}

test("CDZ does not fall back without verified DE and distinguishes an invalid catalogue", () => {
    for (const invalid of [undefined, [], [{ id: 101, programIds: [] }]]) {
        assert.deepEqual(pick({ ...request, units: invalid }, { scope, items: [sample] }),
            { code: "DIDACTIC_UNITS_UNVERIFIED", matches: [] });
    }
    assert.deepEqual(pick(request, { scope, items: null }), { code: "CATALOGUE_INVALID", matches: [] });
    assert.deepEqual(pick(request, { scope, items: [sample] }).matches,
        [{ title: "Задание", didacticIds: [101, 102] }]);
    assert.deepEqual(pick(request, { scope, items: [] }), { code: "NO_MATCHES", matches: [] });
});
