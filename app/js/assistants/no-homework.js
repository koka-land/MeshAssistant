/* MA-HW-001. Offline adaptation of Jem's historical prototype. */
(() => {
    "use strict";
    const { normalizeMa003Id, normalizeProfileContext, sameProfileContext, getMoscowScheduleTime } = globalThis.MeshSubjectContext;
    const states = new Set(["empty", "homework", "digital", "no_homework"]);
    const DAY = 86_400_000;

    function dateKey(value) {
        if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
        const time = Date.parse(value + "T00:00:00Z");
        return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? value : null;
    }

    function plan(fixture, scope, today) {
        const fail = code => ({ ok: false, code });
        if (fixture?.synthetic !== true) return fail("CONTRACT_UNVERIFIED");
        const owner = normalizeProfileContext(fixture.context);
        if (!owner || !sameProfileContext(owner, fixture.snapshotOwner)) return fail("CONTEXT_CHANGED");
        const { from, through, groups = [] } = scope ?? {};
        const published = fixture.publishedThrough;
        if (![today, from, through, published, fixture.coveredFrom].every(dateKey) || from < today ||
            from < fixture.coveredFrom || from > through || through > published) return fail("INVALID_RANGE");
        if (!Array.isArray(groups) || !Array.isArray(fixture.groups)) return fail("INVALID_GROUPS");
        const available = new Set(Array.from(fixture.groups, group => normalizeMa003Id(group?.id)));
        const selected = new Set(Array.from(groups, normalizeMa003Id));
        if (available.has(null) || available.size !== fixture.groups.length || !selected.size ||
            [...selected].some(id => !available.has(id))) {
            return fail("INVALID_GROUPS");
        }
        const { pages, totalPages } = fixture;
        if (fixture.readFailed) return fail("READ_FAILED");
        if (fixture.complete !== true || !Array.isArray(pages) || !Number.isSafeInteger(totalPages) ||
            totalPages < 1 || pages.length !== totalPages ||
            Array.from(pages).some((page, index) => page?.number !== index + 1 || !Array.isArray(page.rows))) {
            return fail("INCOMPLETE");
        }

        const seen = new Set();
        const slots = new Map();
        for (const { rows } of pages) {
            for (const row of rows) {
                const id = normalizeMa003Id(row?.id);
                const group = normalizeMa003Id(row?.groupId);
                const subject = normalizeMa003Id(row?.subjectId);
                if (!sameProfileContext(owner, row?.context)) return fail("CONTEXT_CHANGED");
                if (!id || seen.has(id) || !available.has(group) || !subject || !dateKey(row.date) ||
                    row.date < fixture.coveredFrom || row.date > published || typeof row.cancelled !== "boolean") {
                    return fail("INVALID_RECORD");
                }
                seen.add(id);
                if (!selected.has(group) || row.date < from || row.date > through || row.date <= today || row.cancelled) continue;
                if (!states.has(row.state)) return fail("UNKNOWN_HOMEWORK");
                const key = `${row.date}/${group}/${subject}`;
                slots.set(key, (slots.get(key) ?? true) && row.state === "empty");
            }
        }
        const keys = [...slots].filter(([, free]) => free).map(([key]) => key);
        return { ok: true, owner, keys, occupied: slots.size - keys.length };
    }

    function createSimulation(fixture, { clock = Date.now, pause = async () => {}, outcome = () => "applied" } = {}) {
        let preview = null;
        let active = null;
        let report = null;
        let closed = false;
        const attempted = new Set();
        const today = () => getMoscowScheduleTime(clock()).date;
        const fail = code => ({ ok: false, code });
        const owner = normalizeProfileContext(fixture?.context);
        function scopeCurrent() {
            if (!sameProfileContext(owner, fixture?.context) || !sameProfileContext(owner, fixture?.snapshotOwner)) closed = true;
            return !closed;
        }
        const belongs = run => scopeCurrent() && run.day === today() && run.publishedThrough === fixture.publishedThrough;

        function check(scope) {
            if (fixture?.synthetic !== true) return fail("CONTRACT_UNVERIFIED");
            if (!scopeCurrent()) return fail("CONTEXT_CHANGED");
            if (active) return fail("BUSY");
            preview = null;
            const day = today();
            const result = plan(fixture, scope, day);
            if (!result.ok) return result;
            const scopeCopy = { ...scope, groups: [...scope.groups] };
            const keys = result.keys.filter(key => !attempted.has(key));
            preview = { ...result, keys, day, scope: scopeCopy, publishedThrough: fixture.publishedThrough };
            return { ok: true, candidates: keys.length, occupied: result.occupied, attempted: result.keys.length - keys.length };
        }

        async function apply(confirmed, onProgress = () => {}) {
            if (active) return fail("BUSY");
            if (!preview || confirmed !== true || !preview.keys.length) return fail("CONFIRMATION_REQUIRED");
            const run = { ...preview, stopped: false };
            preview = null;
            if (!belongs(run)) return fail("CONTEXT_CHANGED");
            active = run;
            report = null;
            const tally = { applied: 0, skipped: 0, uncertain: 0, total: run.keys.length };
            let code = "DONE";
            try {
                for (const key of run.keys) {
                    await pause();
                    if (!belongs(run)) return fail("CONTEXT_CHANGED");
                    if (run.stopped) { code = "STOPPED"; break; }
                    const current = plan(fixture, run.scope, run.day);
                    if (!current.ok) { code = current.code; break; }
                    if (!current.keys.includes(key) || attempted.has(key)) {
                        tally.skipped++;
                    } else {
                        attempted.add(key);
                        let result;
                        try { result = await outcome(key); } catch { result = "unknown"; }
                        if (!belongs(run)) return fail("CONTEXT_CHANGED");
                        if (result !== "applied") {
                            tally.uncertain++;
                            code = "UNKNOWN_RESULT";
                            break;
                        }
                        tally.applied++;
                    }
                    onProgress(tally.applied + tally.skipped, tally.total, key);
                    if (run.stopped) { code = "STOPPED"; break; }
                }
                report = { owner: run.owner, day: run.day, publishedThrough: run.publishedThrough, result: { code, ...tally } };
                return { ok: true, ...report.result };
            } finally {
                active = null;
            }
        }

        return Object.freeze({
            check, apply,
            stop() { if (active) active.stopped = true; },
            clearPreview() { preview = null; },
            getReport() { return report && belongs(report) ? { ...report.result } : null; },
            close() { closed = true; preview = null; report = null; }
        });
    }

    function example(now = Date.now()) {
        const today = getMoscowScheduleTime(now).date;
        const offset = days => new Date(Date.parse(today + "T00:00:00Z") + DAY * days).toISOString().slice(0, 10);
        const context = { profileId: "900001", academicYearId: "900002" }; // Synthetic scope.
        const row = (id, day, groupId, subjectId, state, cancelled = false) => ({
            id, date: offset(day), groupId, subjectId, state, cancelled, context: { ...context }
        });
        return {
            synthetic: true, context, snapshotOwner: { ...context }, coveredFrom: today, publishedThrough: offset(6),
            groups: [{ id: 1, title: "Тестовая группа А" }, { id: 2, title: "Тестовая группа Б" }],
            complete: true, totalPages: 2, pages: [
                { number: 1, rows: [row(1, 0, 1, 1, "empty"), row(2, 1, 1, 1, "empty"), row(3, 1, 1, 1, "empty"),
                    row(4, 1, 1, 2, "homework"), row(5, 2, 1, 1, "empty"), row(6, 2, 1, 1, "digital")] },
                { number: 2, rows: [row(7, 1, 2, 1, "empty"), row(8, 2, 2, 2, "no_homework"),
                    row(9, 3, 2, 2, "empty", true), row(10, 4, 1, 2, "empty")] }
            ]
        };
    }

    globalThis.MeshNoHomework = Object.freeze({ plan, createSimulation, example });
})();
