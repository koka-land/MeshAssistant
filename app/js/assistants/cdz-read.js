// Read-only CDZ preview. No journal writes, persistent storage or raw API data in panel messages.
(() => {
    const id = value => MeshSubjectContext.normalizeMa003Id(value);
    const text = value => typeof value === "string" ? value.trim().slice(0, 500) : "";
    const uuid = value => typeof value === "string" &&
        /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value) ? value.toLowerCase() : "";
    const unique = values => [...new Set(values.filter(Boolean))];
    const fail = code => { throw Object.assign(new Error(code), { code }); };
    const today = () => MeshSubjectContext.getMoscowScheduleTime().date;

    function homeIds(item) {
        let materials = item.scripts_new;
        if (materials != null && !Array.isArray(materials)) fail("CDZ_PLAN_FORMAT");
        if (!materials?.length && item.scripts) {
            try { materials = typeof item.scripts === "string" ? JSON.parse(item.scripts) : item.scripts; }
            catch { fail("CDZ_PLAN_FORMAT"); }
        }
        if (materials == null) return null;
        if (!Array.isArray(materials)) fail("CDZ_PLAN_FORMAT");
        const home = materials.filter(m => m?.learningTargets?.forHome === true && m.isHiddenFromStudents !== true);
        return unique(home.map(m => {
            const key = uuid(m.original_uuid ?? m.uuid);
            if (!key) fail("CDZ_PLAN_FORMAT");
            return key;
        }));
    }

    function schedule(json, teacher, day) {
        const items = Array.isArray(json) ? json : json?.items ?? json?.data;
        if (!Array.isArray(items) || items.length >= 100) fail("CDZ_SCHEDULE_FORMAT");
        const seen = new Set();
        return items.filter(item => !item?.cancelled).map(item => {
            const slot = id(item?.id);
            if (!slot || seen.has(slot) || (item.teacher_id != null && id(item.teacher_id) !== id(teacher))) {
                fail("CDZ_SCHEDULE_FORMAT");
            }
            seen.add(slot);
            const raw = text(item.iso_date_time ?? item.begin_at ?? item.start_at ?? item.starts_at);
            let time;
            if (raw) {
                const stamp = Date.parse(raw + (/(?:Z|[+-]\d\d:?\d\d)$/.test(raw) ? "" : "+03:00"));
                if (!Number.isFinite(stamp)) fail("CDZ_SCHEDULE_FORMAT");
                const clock = MeshSubjectContext.getMoscowScheduleTime(stamp);
                if (clock.date !== day) fail("CDZ_DAY");
                time = clock.time;
            } else {
                const parts = v => v.map(n => String(n).padStart(2, "0"));
                const date = Array.isArray(item.date) ? parts(item.date).join("-") : item.date;
                time = Array.isArray(item.time) ? parts(item.time.slice(0, 2)).join(":") : "";
                if (date !== day || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) fail("CDZ_SCHEDULE_FORMAT");
            }
            const group = id(item.group_id), subject = id(item.subject_id);
            const grade = id(item.class_level) || id(item.class_level_id);
            const plan = id(item.lesson_plan_id), lesson = id(item.lesson_id);
            const topic = text(item.lesson_name);
            const groupName = text(item.group_name), klass = text(item.class_unit_name);
            const label = unique([klass, groupName, text(item.subject_name)]).join(" · ") || "Урок";
            const frames = unique(Array.isArray(item.didactic_units)
                ? item.didactic_units.map(d => id(d?.integration_id)) : []);
            const key = JSON.stringify([day, slot, group, subject, grade, plan, lesson, topic, time, label, frames]);
            return { key, item, group, subject, grade, plan, lesson, topic, label, time, frames };
        }).sort((a,b) => a.time.localeCompare(b.time));
    }

    const norm = s => s.toLowerCase().replace(/ё/g, "е").replace(/\u00ad/g, "")
        .replace(/^дз\s*№?\s*\d+[\s.:-]*/i, "").replace(/[^а-яa-z0-9]+/g, " ").trim();
    const words = s => new Set(norm(s).split(" ").filter(w => w.length > 2).map(w => w.slice(0, 5)));
    const ids = list => Array.isArray(list) ? unique(list.map(id)) : [];

    function rank(rows, scope, home = []) {
        const seen = new Map(), tokens = words(scope.topic);
        for (const row of rows) {
            const key = uuid(row?.uuid), title = text(row?.name);
            if (!key || !title || seen.has(key) || (home.length && !home.includes(key))) continue;
            if (!["short_test", "test_specification"].includes(row.business_type) ||
                !Array.isArray(row.tags) || !row.tags.some(tag => text(tag?.name).toLowerCase() === "цдз") ||
                !ids(row.class_level_ids).includes(scope.grade) || !ids(row.subject_ids).includes(scope.subject)) continue;
            const frames = ids(row.theme_frame_ids);
            const overlap = scope.frames.filter(f => frames.includes(f)).length;
            if (!home.length && !overlap) continue;
            const other = words(title);
            const shared = [...tokens].filter(w => other.has(w)).length;
            const exact = !!norm(scope.topic) && norm(scope.topic) === norm(title);
            const votes = id(row.user_votes_count);
            const rating = votes && Number.isFinite(row.rating) && row.rating >= 0 && row.rating <= 5 ? row.rating : null;
            // Do not open launch links, LRS parameters or arbitrary redirects from metadata.
            const card = "https://uchebnik.mos.ru/material/" + key;
            seen.set(key, {
                key, title, exact, overlap, similarity: shared / (tokens.size + other.size - shared || 1),
                auto: typeof row.auto_check === "boolean" ? row.auto_check : null,
                rating, votes, author: text(row.author || row.publishing_house?.name),
                card: row.card_url === card ? card : null
            });
        }
        return [...seen.values()].sort((a,b) => Number(b.exact)-Number(a.exact) ||
            b.similarity-a.similarity || b.overlap-a.overlap || Number(b.auto===true)-Number(a.auto===true) ||
            (b.rating ?? -1)-(a.rating ?? -1) || (b.votes || 0)-(a.votes || 0) || a.key.localeCompare(b.key));
    }

    async function select(slot, library, read) {
        const scope = { ...slot };
        if (!scope.group) fail("CDZ_CONTEXT");
        let home = library ? [] : homeIds(slot.item);
        if (!scope.subject || !scope.grade || (home === null && scope.plan && scope.lesson)) {
            if (!scope.plan || !scope.lesson) fail("CDZ_CONTEXT");
            const plan = await read("plan", scope.plan);
            if (!Array.isArray(plan?.modules) || plan.modules.some(m => !Array.isArray(m?.topics) ||
                m.topics.some(t => !Array.isArray(t?.lessons)))) fail("CDZ_PLAN_FORMAT");
            const links = plan.modules.flatMap(m => m.topics.flatMap(t => t.lessons))
                .filter(l => id(l?.id) === scope.lesson);
            if (id(plan?.id) !== scope.plan || links?.length !== 1 ||
                (scope.subject && scope.subject !== id(plan.subject_id)) ||
                (scope.grade && scope.grade !== id(plan.class_level_id))) fail("CDZ_CONTEXT");
            scope.subject = id(plan.subject_id);
            scope.grade = id(plan.class_level_id);
            if (home === null) home = homeIds(links[0]);
        }
        if (!scope.grade || !scope.subject) fail("CDZ_CONTEXT");
        if (home?.length) {
            if (home.length > 20) fail("CDZ_PLAN_FORMAT");
            const rows = await read("home", home);
            const picks = rank(rows, scope, home);
            if (picks.length) return { source: "home", picks, incomplete: picks.length < home.length };
            // A missing binding cannot be interpreted as a deliberate choice of another test.
            if (home.some(k => !rows.some(r => uuid(r?.uuid) === k))) fail("CDZ_BINDING");
        }
        if (!scope.frames.length || !scope.topic) fail("CDZ_TOPIC");
        const rows = await read("library", { class_level_ids: [scope.grade], tags: ["цдз"], theme_frame_ids: scope.frames });
        return { source: "library", picks: rank(rows, scope), incomplete: rows.length === 30 };
    }

    function connect(port) {
        if (port.name !== "cdz-preview" || port.sender?.tab ||
            port.sender?.url !== chrome.runtime.getURL("sidepanel.html")) return;
        const controller = new AbortController();
        const signal = controller.signal;
        let started = false;
        port.onDisconnect.addListener(() => controller.abort());
        const send = data => { if (!signal.aborted) port.postMessage(data); };
        port.onMessage.addListener(async msg => {
            if (started) return;
            started = true;
            const day = today();
            try {
                if (!Number.isInteger(msg.windowId) || !["schedule", "pick", "library"].includes(msg.mode)) fail("CDZ_CONTEXT");
                send({ stage: "profile" });
                const context = await readAvailableTeacherContext(msg.windowId);
                const { owner, headers } = context;
                requireInitiatingProfile(msg.profile, owner);
                smartPickContexts.set(headers, context);
                const verify = async () => {
                    if (signal.aborted) fail("CDZ_STOP");
                    await assertSmartPickContext(headers);
                    if (today() !== day) fail("CDZ_DAY");
                    if (signal.aborted) fail("CDZ_STOP");
                };
                const cache = new Map();
                let index = 0;
                async function read(stage, value) {
                    const cacheKey = JSON.stringify([stage,value]);
                    if (cache.has(cacheKey)) return cache.get(cacheKey);
                    if (signal.aborted) fail("CDZ_STOP");
                    send({ stage, index });
                    const planBase = MOS_SCHOOL_ORIGIN + "/api/ej/plan/teacher/v1/";
                    const opts = { credentials: "include", redirect: "error", headers };
                    let url;
                    if (stage === "schedule") {
                        url = planBase + "schedule_items?" + new URLSearchParams({
                            academic_year_id: owner.academicYearId, teacher_id: owner.profileId, from: day, to: day,
                            with_group_class_subject_info: true, with_lesson_info: true, with_course_calendar_info: true,
                            with_rooms_info: true, original: true, page: 1, per_page: 100
                        });
                    } else if (stage === "plan") {
                        url = planBase + "lesson_plans/" + value + "?with_lessons=true&academic_year_id=" + owner.academicYearId;
                    } else {
                        url = MOS_SCHOOL_ORIGIN + "/api/lib/search/v3/materials";
                        const home = stage === "home";
                        opts.method = "POST";
                        opts.headers = { Accept: "application/json", "Content-Type": "application/json",
                            Authorization: headers.Authorization, "x-mes-subsystem": headers["x-mes-subsystem"],
                            ...(headers["x-mes-globalroleid"] && { "x-mes-globalroleid": headers["x-mes-globalroleid"] }) };
                        opts.body = JSON.stringify({ scope: "vvm", query: { filter: home ? { uuids: value } : value },
                            ...(!home && { page: 1, per_page: 30, sort: {field: "updated_at", order: "desc"} }) });
                    }
                    const limit = AbortSignal.timeout(20000);
                    opts.signal = AbortSignal.any([signal, limit]);
                    let json;
                    try {
                        json = await readSmartPickJson(url, opts, headers, "CDZ_READ");
                    } catch (e) {
                        if (limit.aborted) fail("CDZ_TIMEOUT");
                        throw e;
                    }
                    if (stage === "home" || stage === "library") {
                        if (!Array.isArray(json?.data) || json.data.length > 30 ||
                            json.data.some(m => !uuid(m?.uuid))) fail("CDZ_CATALOG_FORMAT");
                        json = json.data;
                    }
                    cache.set(cacheKey, json);
                    return json;
                }
                const slots = schedule(await read("schedule"), owner.profileId, day);
                // Disambiguate coincident slots without inferring an official group number.
                const labels = slots.map(s => s.time + "|" + s.label);
                slots.forEach((s,i) => {
                    if (labels.indexOf(labels[i]) !== labels.lastIndexOf(labels[i])) {
                        s.label += s.group ? " · ID группы " + s.group : " · Группа не определена";
                    }
                });
                await verify();
                if (msg.mode === "schedule") {
                    send({ done: true, day, slots: slots.map(({key, label, topic, time}) => ({key,label,topic,time})) });
                    return;
                }
                if (!Array.isArray(msg.keys)) fail("CDZ_CHANGED");
                const selected = slots.filter(s => msg.keys.includes(s.key));
                if (!selected.length || selected.length !== msg.keys.length) fail("CDZ_CHANGED");
                for (const slot of selected) {
                    index++;
                    let result;
                    try { result = await select(slot, msg.mode === "library", read); }
                    catch (e) {
                        if (!/^CDZ_(READ|TIMEOUT|TOPIC|CONTEXT|PLAN_FORMAT|CATALOG_FORMAT|BINDING)$/.test(e.code)) throw e;
                        result = { code: e.code };
                    }
                    await verify();
                    send({ key: slot.key, result });
                }
                send({ done: true });
            } catch (e) {
                send({ error: /^CDZ_[A-Z_]+$/.test(e?.code) ? e.code : "CDZ_SESSION" });
            }
        });
    }
    chrome.runtime.onConnect?.addListener(connect);
})();
