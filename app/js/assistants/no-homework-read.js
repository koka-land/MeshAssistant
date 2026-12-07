/* MA-HW-003: verified read and guarded application, injected transports. */
(() => {
    "use strict";
    const { normalizeMa003Id: id, getMoscowScheduleTime } = globalThis.MeshSubjectContext;
    const PLAN = "https://school.mos.ru/api/ej/plan/teacher/v1/schedule_items";
    const ABS = "https://school.mos.ru/api/ej/core/teacher/v1/homework_absences";
    const DAY = 86400000;
    const fail = code => { throw Object.assign(new Error(code), { code }); };
    const date = value => {
        if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail("INVALID_RECORD");
        const ms = Date.parse(value + "T00:00:00Z");
        if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== value) fail("INVALID_RECORD");
        return value;
    };
    const step = (value, n) => new Date(Date.parse(value + "T00:00:00Z") + n * DAY).toISOString().slice(0, 10);
    const lessonDate = row => {
        if (!Array.isArray(row.date) || row.date.length !== 3 || !row.date.every(Number.isSafeInteger)) fail("INVALID_RECORD");
        const [y, m, d] = row.date;
        const iso = date(`${y}-${String(m).padStart(2,"0")}-${String(d).padStart(2,"0")}`);
        if (typeof row.iso_date_time !== "string" || !row.iso_date_time.startsWith(iso + "T")) fail("INVALID_RECORD");
        return iso;
    };
    const absenceDate = value => {
        if (typeof value !== "string" || !/^\d{2}\.\d{2}\.\d{4}$/.test(value)) fail("INVALID_RECORD");
        return date(value.split(".").reverse().join("-"));
    };
    const ru = value => value.split("-").reverse().map(Number).join(".");
    const key = (d,g,s) => `${d}/${g}/${s}`;
    const object = row => row && typeof row === "object" && !Array.isArray(row);
    function homeworkRefs(value) {
        if (value === null) return false;
        if (!Array.isArray(value) || value.some(x => !object(x) || !id(x.id))) fail("UNKNOWN_HOMEWORK");
        return value.length > 0;
    }
    function url(path, params) {
        const u = new URL(path);
        for (const [k,v] of Object.entries(params)) u.searchParams.set(k, String(v));
        return u.toString();
    }
    async function readPreview({ profileContext, read, guard, onProgress = () => {}, today = getMoscowScheduleTime(Date.now()).date, day = null, groupIds = null, futureOnly = false }) {
        const teacher = id(profileContext?.profileId), year = id(profileContext?.academicYearId);
        if (!teacher || !year) fail("PROFILE_CONTEXT_MISSING");
        date(today);
        // Calendar horizon of the current academic year, not a publication-date assumption.
        const horizon = `${Number(today.slice(0,4)) + (Number(today.slice(5,7)) >= 9 ? 1 : 0)}-08-31`;
        if (day !== null && (date(day) <= today || day > horizon)) fail("INVALID_RANGE");
        const start = day || (futureOnly ? step(today, 1) : today), end = day || horizon;
        if (groupIds !== null && (!Array.isArray(groupIds) || groupIds.some(g => !id(g)))) fail("INVALID_GROUPS");
        const selected = groupIds === null ? null : new Set(groupIds.map(id));
        if (selected && (!selected.size || selected.has(null) || selected.has(undefined))) fail("INVALID_GROUPS");
        const readArray = async (path, params) => {
            await guard();
            const rows = await read(url(path, params));
            await guard();
            if (!Array.isArray(rows) || rows.some(row => !object(row))) fail("INVALID_RECORD");
            return rows;
        };
        async function pages(path, params, size) {
            const rows = [], seen = new Set();
            // An empty page is required; repeated pages or an exhausted bound fail closed.
            for (let page = 1; page <= 100; page++) {
                const batch = await readArray(path, { ...params, page, per_page: size });
                if (!batch.length) return rows;
                if (batch.length > size) fail("INCOMPLETE");
                for (const row of batch) {
                    const rowId = id(row.id);
                    if (!rowId || seen.has(rowId)) fail("INCOMPLETE");
                    seen.add(rowId); rows.push(row);
                }
            }
            fail("INCOMPLETE");
        }
        const groups = new Map(), lessonIds = new Set();
        const intervalTotal = Math.ceil((Date.parse(end + "T00:00:00Z") - Date.parse(start + "T00:00:00Z") + DAY) / (21 * DAY));
        let intervalDone = 0;
        const progress = (phase, done, total) => onProgress({ phase, done, total });
        for (let from = start; from <= end; from = step(from,21)) {
            const to = [step(from,20), end].sort()[0];
            progress("schedule", intervalDone, intervalTotal);
            const rows = await pages(PLAN, { academic_year_id: year, teacher_id: teacher, from, to,
                with_group_class_subject_info: true, original: true }, 500);
            for (const row of rows) {
                const d = lessonDate(row), rid = id(row.id), gid = id(row.group_id), sid = id(row.subject_id);
                if (!rid || lessonIds.has(rid) || d < from || d > to || id(row.teacher_id) !== teacher ||
                    typeof row.cancelled !== "boolean") fail("INVALID_RECORD");
                lessonIds.add(rid);
                if (row.cancelled) continue;
                if (!gid || !sid || typeof row.group_name !== "string" || !row.group_name.trim()) fail("INVALID_RECORD");
                let group = groups.get(gid);
                if (!group) {
                    group = { title: row.group_name, lessons: new Map(), subjects: new Set() };
                    groups.set(gid, group);
                }
                group.subjects.add(sid);
                const occupied = homeworkRefs(row.homeworks_to_verify);
                group.lessons.set(rid, { date: d, subject: sid, occupied,
                    subjectName: typeof row.subject_name === "string" && row.subject_name.trim() ? row.subject_name.trim() : `Предмет (ID ${sid})`,
                    eligible: row.replaced === false && row.transferred === false &&
                        row.lesson_type === "NORMAL" && row.is_homework_add_allowed === true });
            }
            intervalDone++;
            progress("schedule", intervalDone, intervalTotal);
        }
        let through = null;
        const result = [];
        const chosen = [...groups].filter(([gid]) => !selected || selected.has(gid));
        for (const [gid, group] of chosen) {
            progress("homework", result.length, chosen.length);
            const short = await readArray(PLAN + "/short", { group_id: gid, from: start, per_page: 400 });
            if (short.length >= 400) fail("INCOMPLETE");
            const seen = new Set(), slots = new Map(), daySubjects = new Map();
            for (const row of short) {
                const rid = id(row.schedule_item_id), d = lessonDate(row), lesson = group.lessons.get(rid);
                if (day !== null && d > end) continue;
                if (!rid || seen.has(rid) || !lesson || lesson.date !== d) fail("INCOMPLETE");
                seen.add(rid);
                if (!through || d > through) through = d;
                const subjects = daySubjects.get(d) || new Set(); subjects.add(lesson.subject); daySubjects.set(d, subjects);
                const k = key(d,gid,lesson.subject), has = homeworkRefs(row.homeworks_to_verify);
                const slot = slots.get(k) || { date: d, subjectId: lesson.subject, subjectName: lesson.subjectName, homework: false, marked: false, eligible: true, marks: [] };
                slot.homework ||= has || lesson.occupied;
                slot.eligible &&= lesson.eligible;
                slots.set(k, slot);
            }
            if (seen.size !== group.lessons.size) fail("INCOMPLETE");
            progress("absences", result.length, chosen.length);
            const abs = await pages(ABS, { group_id_list: gid, begin_date: ru(start), end_date: ru(end) },100);
            for (const row of abs) {
                const d = absenceDate(row.date), sid = id(row.subject_id);
                if (id(row.group_id) !== gid || (row.subject_id !== null && !sid) || d < start || d > end ||
                    typeof row.lesson_is_deleted !== "boolean" ||
                    !(row.deleted_at === null || typeof row.deleted_at === "string")) fail("INVALID_RECORD");
                if (row.lesson_is_deleted || row.deleted_at !== null) continue;
                if (row.subject_id === null) {
                    for (const slot of slots.values()) if (slot.date === d) slot.eligible = false;
                    continue;
                }
                const slot = slots.get(key(d,gid,sid));
                if (slot) { slot.marked = true; slot.marks.push({ id: id(row.id), author: id(row.created_by) }); }
                else for (const other of slots.values()) if (other.date === d) other.eligible = false;
            }
            const counts = { candidates: 0, homework: 0, marked: 0, blocked: 0 };
            const gaps = [], blockedSlots = [], marks = [], daySlots = [];
            for (const slot of slots.values()) {
                if (slot.homework) counts.homework++;
                else if (slot.marked) counts.marked++;
                else if (!slot.eligible || daySubjects.get(slot.date)?.size !== 1) {
                    counts.blocked++; blockedSlots.push({ date: slot.date, subjectName: slot.subjectName });
                }
                else { counts.candidates++; gaps.push({ date: slot.date, subjectId: slot.subjectId, subjectName: slot.subjectName }); }
                if (day !== null) {
                    daySlots.push({ subjectId: slot.subjectId, homework: slot.homework, marked: slot.marked });
                    for (const mark of slot.marks) marks.push({ ...mark, date: slot.date, subjectId: slot.subjectId });
                }
            }
            result.push({ id: gid, title: group.title, ...counts, gaps, blockedSlots, ...(day !== null && { marks, daySlots }) });
            progress("groupDone", result.length, chosen.length);
        }
        await guard();
        progress("summary", 1, 1);
        return { from: start, through, groups: result };
    }
    function reportPreview(preview) {
        const totals = { groups: preview.groups.length, homework: 0, marked: 0, candidates: 0, blocked: 0, applied: 0, skipped: 0, uncertain: 0, remaining: 0 };
        const rows = [];
        for (const group of preview.groups) {
            for (const k of ["homework", "marked", "candidates", "blocked"]) totals[k] += group[k];
            for (const gap of group.gaps) rows.push({ date: gap.date, groupId: String(group.id), group: group.title, subject: gap.subjectName, status: "candidate" });
            for (const gap of group.blockedSlots) rows.push({ date: gap.date, groupId: String(group.id), group: group.title, subject: gap.subjectName, status: "blocked" });
        }
        const groups = preview.groups.map(({ id, title }) => ({ id: String(id), title }));
        return { mode: "read", from: preview.from, through: preview.through, totals, groups, rows, code: null };
    }
    async function applyPreview({ profileContext, read, guard, post, reserve, release,
        today = getMoscowScheduleTime(Date.now()).date, onProgress = () => {}, shouldStop = () => false }) {
        const teacher = id(profileContext?.profileId);
        if (!teacher || typeof post !== "function" || typeof reserve !== "function" || typeof release !== "function") fail("INVALID_RECORD");
        const checkStop = () => { if (shouldStop()) fail("STOPPED"); };
        const preview = await readPreview({ profileContext, read, guard: async () => { await guard(); checkStop(); }, today, onProgress, futureOnly: true });
        const candidates = preview.groups.flatMap(group => group.gaps.map(gap => ({ ...gap, groupId: group.id, group: group.title, status: "remaining" })))
            .sort((a,b) => a.date.localeCompare(b.date) || Number(a.groupId)-Number(b.groupId));
        const result = { from: preview.from, through: preview.through, groups: preview.groups.length,
            total: candidates.length, applied: 0, skipped: 0, blocked: preview.groups.reduce((n,g) => n + g.blocked,0),
            uncertain: 0, remaining: candidates.length, code: null };
        const readDay = item => readPreview({ profileContext, read, guard, today, day: item.date, groupIds: [item.groupId] });
        const format = value => value.split("-").reverse().join(".");
        for (const item of candidates) {
            let attempted = false;
            try {
                await guard(); checkStop();
                onProgress({ phase: "apply", done: result.total-result.remaining, total: result.total });
                const fresh = (await readDay(item)).groups[0];
                if (!fresh) fail("CONTEXT_CHANGED");
                if (!fresh.gaps.some(g => g.date === item.date && g.subjectId === item.subjectId)) {
                    if (fresh.gaps.length || fresh.blocked) fail("CONTEXT_CHANGED");
                    if (!fresh.daySlots.some(slot => slot.subjectId === item.subjectId && (slot.homework || slot.marked))) fail("CONTEXT_CHANGED");
                    result.skipped++; result.remaining--; item.status = "skipped"; continue;
                }
                const slotKey = `${item.date}/${item.groupId}`;
                checkStop();
                if (!await reserve(slotKey)) fail("UNRESOLVED_WRITE");
                await guard();
                if (shouldStop()) { await release(slotKey); fail("STOPPED"); }
                attempted = true;
                const created = await post({ group_id: Number(item.groupId), date: format(item.date),
                    created_by: Number(teacher), date_assigned_on: format(today) });
                await guard();
                if (!object(created) || !id(created.id) || id(created.group_id) !== item.groupId ||
                    id(created.created_by) !== teacher || created.date !== format(item.date) ||
                    created.date_assigned_on !== format(today) || created.lesson_is_deleted !== false ||
                    created.deleted_at !== null || (created.subject_id !== null && id(created.subject_id) !== item.subjectId)) fail("UNKNOWN_RESULT");
                const observed = (await readDay(item)).groups[0];
                if (observed?.marks.length !== 1 || !observed.marks.some(m => m.id === id(created.id) && m.subjectId === item.subjectId && m.author === teacher)) fail("UNKNOWN_RESULT");
                result.applied++; result.remaining--; item.status = "applied"; attempted = false;
                await release(slotKey);
            } catch (error) {
                if (attempted) { result.uncertain++; result.remaining--; item.status = "uncertain"; }
                result.code = attempted ? "UNKNOWN_RESULT" : (error?.code || "READ_FAILED");
                break;
            }
        }
        if (result.total) onProgress({ phase: "apply", done: result.total-result.remaining, total: result.total });
        await guard();
        const report = reportPreview(preview);
        report.mode = "apply"; report.code = result.code;
        Object.assign(report.totals, { applied: result.applied, skipped: result.skipped, uncertain: result.uncertain, remaining: result.remaining });
        report.rows = report.rows.filter(row => row.status === "blocked").concat(candidates.map(item => ({ date: item.date, groupId: String(item.groupId), group: item.group, subject: item.subjectName, status: item.status })));
        return { ...result, report };
    }
    globalThis.MeshNoHomeworkRead = Object.freeze({ readPreview, applyPreview, reportPreview });
})();
