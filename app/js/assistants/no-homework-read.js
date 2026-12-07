/* MA-HW-002: read-only preview. No mutation transport. */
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
    async function readPreview({ profileContext, read, guard, onProgress = () => {}, today = getMoscowScheduleTime(Date.now()).date }) {
        const teacher = id(profileContext?.profileId), year = id(profileContext?.academicYearId);
        if (!teacher || !year) fail("PROFILE_CONTEXT_MISSING");
        date(today);
        // Calendar horizon of the current academic year, not a publication-date assumption.
        const end = `${Number(today.slice(0,4)) + (Number(today.slice(5,7)) >= 9 ? 1 : 0)}-08-31`;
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
        const intervalTotal = Math.ceil((Date.parse(end + "T00:00:00Z") - Date.parse(today + "T00:00:00Z") + DAY) / (21 * DAY));
        let intervalDone = 0;
        const progress = (phase, done, total) => onProgress({ phase, done, total });
        for (let from = today; from <= end; from = step(from,21)) {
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
        let through = today;
        const result = [];
        for (const [gid, group] of groups) {
            progress("homework", result.length, groups.size);
            const short = await readArray(PLAN + "/short", { group_id: gid, from: today, per_page: 400 });
            if (short.length >= 400) fail("INCOMPLETE");
            const seen = new Set(), slots = new Map();
            for (const row of short) {
                const rid = id(row.schedule_item_id), d = lessonDate(row), lesson = group.lessons.get(rid);
                if (!rid || seen.has(rid) || !lesson || lesson.date !== d) fail("INCOMPLETE");
                seen.add(rid);
                if (d > through) through = d;
                const k = key(d,gid,lesson.subject), has = homeworkRefs(row.homeworks_to_verify);
                const slot = slots.get(k) || { date: d, subjectName: lesson.subjectName, homework: false, marked: false, eligible: true };
                slot.homework ||= has || lesson.occupied;
                slot.eligible &&= lesson.eligible;
                slots.set(k, slot);
            }
            if (seen.size !== group.lessons.size) fail("INCOMPLETE");
            progress("absences", result.length, groups.size);
            const abs = await pages(ABS, { group_id_list: gid, begin_date: ru(today), end_date: ru(end) },100);
            for (const row of abs) {
                const d = absenceDate(row.date), sid = id(row.subject_id);
                if (id(row.group_id) !== gid || !sid || d < today || d > end ||
                    typeof row.lesson_is_deleted !== "boolean" ||
                    !(row.deleted_at === null || typeof row.deleted_at === "string")) fail("INVALID_RECORD");
                if (row.lesson_is_deleted || row.deleted_at !== null) continue;
                const slot = slots.get(key(d,gid,sid));
                if (slot) slot.marked = true;
            }
            const counts = { candidates: 0, homework: 0, marked: 0, blocked: 0 };
            const gaps = [];
            for (const slot of slots.values()) {
                if (slot.homework) counts.homework++;
                else if (slot.marked) counts.marked++;
                else if (!slot.eligible) counts.blocked++;
                else { counts.candidates++; gaps.push({ date: slot.date, subjectName: slot.subjectName }); }
            }
            result.push({ id: gid, title: group.title, ...counts, gaps });
            progress("groupDone", result.length, groups.size);
        }
        await guard();
        progress("summary", 1, 1);
        return { from: today, through: groups.size ? through : null, groups: result };
    }
    globalThis.MeshNoHomeworkRead = Object.freeze({ readPreview });
})();
