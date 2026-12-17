/* Synthetic diagnostic model. Field names and material kinds are local fixtures. */
(() => {
    const { normalizeMa003Id, normalizeAcademicYearId, indexDidacticPrograms, matchingDidacticFrames } =
        globalThis.MeshSubjectContext;

    const scopeFields = ["profileId", "academicYearId", "subjectId", "classLevelId", "groupId", "planId", "lessonId"];

    function normalizeScope(value) {
        const scope = {};
        for (const field of scopeFields) {
            scope[field] = field === "academicYearId" ?
                normalizeAcademicYearId(value?.[field]) : normalizeMa003Id(value?.[field]);
            if (scope[field] === null) return null;
        }
        // Opaque fixture session identity, independent of teacher and academic year.
        if (typeof value.sessionId !== "string" || !value.sessionId.trim()) return null;
        scope.sessionId = value.sessionId;
        return scope;
    }

    function sameScope(expected, input) {
        const actual = normalizeScope(input);
        return actual !== null && Object.keys(expected).every(key => expected[key] === actual[key]);
    }

    function pick(request, catalogue) {
        const scope = normalizeScope(request?.scope);
        if (!scope) return { code: "CONTEXT_UNVERIFIED", matches: [] };
        if (!sameScope(scope, catalogue?.scope)) return { code: "CONTEXT_MISMATCH", matches: [] };

        const themes = Array.isArray(request.units) ? indexDidacticPrograms(request.units) : null;
        if (!themes?.size) return { code: "DIDACTIC_UNITS_UNVERIFIED", matches: [] };
        if (!Array.isArray(catalogue.items)) return { code: "CATALOGUE_INVALID", matches: [] };

        const matches = [];
        for (const item of catalogue.items) {
            if (item?.kind !== "synthetic-cdz" || !sameScope(scope, item.scope) ||
                typeof item.title !== "string" || !item.title.trim() || !Array.isArray(item.units)) continue;

            const itemThemes = indexDidacticPrograms(item.units);
            if (!itemThemes) continue;
            const overlap = matchingDidacticFrames([...itemThemes.keys()], themes);
            const ids = [...overlap].filter(frame =>
                [...itemThemes.get(frame)].some(program => themes.get(frame).has(program)));
            if (ids.length) matches.push({ title: item.title, didacticIds: ids });
        }

        matches.sort((a, b) => b.didacticIds.length - a.didacticIds.length);
        return { code: matches.length ? "MATCHES_FOUND" : "NO_MATCHES", matches };
    }

    globalThis.MeshCdzDiagnostics = Object.freeze({ pick });
})();
