(() => {
    if (window.MeshLessons) return;

    function getCookieValue(name) {
        const prefix = `${name}=`;
        for (const part of document.cookie.split(";")) {
            const trimmed = part.trim();
            if (trimmed.startsWith(prefix)) {
                return trimmed.slice(prefix.length);
            }
        }
        return "";
    }

    function assertScheduleContext(snapshot) {
        const year = globalThis.MeshSubjectContext.normalizeAcademicYearId(getCookieValue("aid"));
        if (year !== snapshot.academicYearId ||
            getCookieValue("aupd_token") !== snapshot.token ||
            getCookieValue("profile_id") !== snapshot.profileId ||
            getCookieValue("subsystem_id") !== snapshot.subsystemId) {
            throw scheduleReadError("PROFILE_CONTEXT_CHANGED", "Контекст авторизации или учебного года изменился. Обновите расписание.");
        }
    }

    function getInitiatingProfile(snapshot) {
        assertScheduleContext(snapshot);
        const profile = globalThis.MeshSubjectContext.normalizeProfileContext(snapshot);
        if (!profile) throw scheduleReadError("PROFILE_CONTEXT_MISSING", "Не подтверждён профиль.");
        return profile;
    }

    async function resolveTeacherContext() {
        // Resolve fresh identity and year; never retain an old profile or year across calls.
        const academicYearId = globalThis.MeshSubjectContext.requireAcademicYearId({
            cookieAid: getCookieValue("aid")
        });
        const token = getCookieValue("aupd_token");
        const snapshot = {
            academicYearId, token, profileId: getCookieValue("profile_id"),
            subsystemId: getCookieValue("subsystem_id")
        };
        if (!token) throw scheduleReadError("PROFILE_CONTEXT_MISSING", "Не подтверждена авторизация. Обновите страницу МЭШ.");
        const headers = {
            "accept": "application/json",
            "x-mes-subsystem": "teacherweb"
        };
        if (token) {
            headers["auth-token"] = token;
        }

        let teacherId = null;
        try {
            const res = await fetch("https://school.mos.ru/api/ej/acl/v1/sessions", {
                method: "POST",
                credentials: "include",
                headers: {
                    ...headers,
                    "content-type": "application/json"
                },
                body: JSON.stringify(token ? { auth_token: token } : {})
            });
            if (res.ok) {
                const session = await res.json();
                const teacherProfiles = Array.isArray(session?.profiles)
                    ? session.profiles.filter(p => p?.type === "teacher" || p?.role === "teacher")
                    : [];
                if (teacherProfiles.length === 1) {
                    teacherId = globalThis.MeshSubjectContext.normalizeMa003Id(teacherProfiles[0].id);
                }
            }
        } catch {
            // Do not log raw exceptions or session contents.
            console.warn("[МЭШ Ассистент] Не удалось получить сессию");
        }

        assertScheduleContext(snapshot);
        if (!teacherId) {
            throw scheduleReadError("PROFILE_CONTEXT_MISSING", "Не удалось однозначно определить профиль учителя. Обновите страницу МЭШ.");
        }
        headers["profile-id"] = String(teacherId);
        return { teacherId, academicYearId, headers, snapshot };
    }

    function pad2(n) {
        return String(n).padStart(2, "0");
    }

    const MOSCOW_TZ_OFFSET_MS = 3 * 60 * 60 * 1000;

    function getMoscowDateParts(nowMs = Date.now()) {
        const msk = new Date(Number(nowMs) + MOSCOW_TZ_OFFSET_MS);
        const year = msk.getUTCFullYear();
        const month = msk.getUTCMonth() + 1;
        const day = msk.getUTCDate();
        const hours = msk.getUTCHours();
        const minutes = msk.getUTCMinutes();
        return {
            dateStr: `${year}-${pad2(month)}-${pad2(day)}`,
            minutesOfDay: hours * 60 + minutes
        };
    }

    function parseStartMinutes(item) {
        if (Array.isArray(item.time) && item.time.length >= 2) {
            const h = Number(item.time[0]);
            const m = Number(item.time[1]);
            if (Number.isFinite(h) && Number.isFinite(m)) {
                return h * 60 + m;
            }
        }
        if (item.iso_date_time) {
            const match = String(item.iso_date_time).match(/T(\d{2}):(\d{2})/);
            if (match) {
                return Number(match[1]) * 60 + Number(match[2]);
            }
        }
        return null;
    }

    function minutesToHHMM(totalMinutes) {
        if (!Number.isFinite(totalMinutes)) return "";
        const h = Math.floor(totalMinutes / 60) % 24;
        const m = totalMinutes % 60;
        return `${pad2(h)}:${pad2(m)}`;
    }

    function extractScripts(item) {
        if (Array.isArray(item.scripts_new) && item.scripts_new.length > 0) {
            return item.scripts_new;
        }
        if (typeof item.scripts === "string" && item.scripts.trim().startsWith("[")) {
            try {
                const parsed = JSON.parse(item.scripts);
                return Array.isArray(parsed) ? parsed : [];
            } catch {
                return [];
            }
        }
        return [];
    }

    function normalizeLessonItem(item, scheduleDate = null) {
        if (!item || item.cancelled) return null;

        const startMin = parseStartMinutes(item);
        const duration = Number(item.duration) || 45;
        const endMin = startMin !== null ? startMin + duration : null;

        const startTime = minutesToHHMM(startMin);
        const endTime = minutesToHHMM(endMin);

        const parseIsoMs = (val) => {
            if (typeof val === "number" && Number.isFinite(val) && val > 0) return val;
            if (typeof val === "string" && val.trim()) {
                const ms = Date.parse(val);
                if (Number.isFinite(ms)) return ms;
            }
            return null;
        };

        const dateStr = (typeof item.date === "string" && /^\d{4}-\d{2}-\d{2}/.test(item.date))
            ? item.date.slice(0, 10)
            : scheduleDate;

        const minutesOnDate = (yyyyMmDd, mins) => {
            if (!yyyyMmDd || mins === null) return null;
            const hh = pad2(Math.floor(mins / 60));
            const mm = pad2(mins % 60);
            const ms = Date.parse(`${yyyyMmDd}T${hh}:${mm}:00+03:00`);
            return Number.isFinite(ms) ? ms : null;
        };

        const scheduledStartAt =
            parseIsoMs(item.begin_at ?? item.start_at ?? item.starts_at ?? item.scheduledStartAt) ??
            minutesOnDate(dateStr, startMin);

    const scheduledEndAt =
            parseIsoMs(item.end_at ?? item.ends_at ?? item.scheduledEndAt) ??
            (scheduledStartAt !== null ? scheduledStartAt + duration * 60 * 1000 : minutesOnDate(dateStr, endMin));

        const lessonNumber = item.study_ordinal ?? item.lesson_number ?? null;

        const className = item.class_unit_name || item.group_name || "Класс";
        const subjectName = item.subject_name || "Урок";
        const displayTitle = `${className} · ${subjectName}`;

        const classMatch = String(className || "").match(/(\d{1,2})/);
        const normalizeId = globalThis.MeshSubjectContext.normalizeMa003Id;
        const classLevelId = normalizeId(item.class_level_id);
        const classNumber = normalizeId(classMatch?.[1]);

        const rawDidactic = Array.isArray(item.didactic_units)
            ? item.didactic_units
            : (item.theme_frame_ids || []);
        const didacticIds = [...new Set(
            rawDidactic
                .map(d => (typeof d === "object" ? (d?.integration_id ?? d?.id ?? d?.theme_frame_id) : d))
                .map(Number)
                .filter(n => Number.isFinite(n) && n > 0)
        )];

        const scripts = extractScripts(item);
        const lessonScripts = scripts.filter(s => s?.learningTargets?.forLesson !== false);
        const hasScenario = lessonScripts.length > 0;
        const scriptItems = lessonScripts
            .map(s => ({
                uuid: s?.uuid || "",
                originalUuid: s?.original_uuid || ""
            }))
            .filter(s => s.originalUuid || s.uuid);

        return {
            id: item.id,
            groupId: item.group_id || null,
            subjectId: item.subject_id || null,
            classLevelId,
            classNumber,
            didacticIds,
            lessonNumber,
            startTime,
            endTime,
            ...(scheduledStartAt !== null ? { scheduledStartAt } : {}),
            ...(scheduledEndAt !== null ? { scheduledEndAt } : {}),
            startMin,
            endMin,
            displayTitle,
            className,
            subjectName,
            lessonName: item.lesson_name || "",
            isReplaced: Boolean(item.replaced),
            replacementStatus: typeof item.replaced === "boolean" ? item.replaced : null,
            hasScenario,
            pickedBySmartPick: false,
            pickedSource: null,
            scriptItems,
            scriptUuids: scriptItems.map(s => s.originalUuid || s.uuid)
        };
    }

    // Read-only diagnostics: retain both records, never merge material or subject data.
    function diagnoseScheduleSlots(lessons) {
        const normalizeId = globalThis.MeshSubjectContext.normalizeMa003Id;
        const issues = [];
        const valid = [];
        for (const [index, lesson] of lessons.entries()) {
            const start = lesson.scheduledStartAt;
            const end = lesson.scheduledEndAt;
            if (!Number.isFinite(start) || !Number.isFinite(end) || start <= 0 || end <= start) {
                issues.push({ code: "SCHEDULE_INTERVAL_UNVERIFIED", recordIndexes: [index] });
                continue;
            }
            valid.push({ index, lesson, start, end });
        }
        // Connected overlap components; adjacent intervals do not overlap.
        valid.sort((a,b) => a.start-b.start || a.end-b.end || a.index-b.index);
        let component = [], maxEnd = -Infinity;
        function flush() {
            if (component.length > 1) {
                const [a,b] = component;
                const subject = normalizeId(a.lesson.subjectId);
                const group = normalizeId(a.lesson.groupId);
                const exactPair = component.length === 2 && a.start === b.start && a.end === b.end &&
                    subject !== null && group !== null &&
                    subject === normalizeId(b.lesson.subjectId) && group === normalizeId(b.lesson.groupId) &&
                    normalizeId(a.lesson.id) !== null && normalizeId(b.lesson.id) !== null &&
                    normalizeId(a.lesson.id) !== normalizeId(b.lesson.id) &&
                    ((a.lesson.replacementStatus === false && b.lesson.replacementStatus === true) ||
                     (a.lesson.replacementStatus === true && b.lesson.replacementStatus === false));
                issues.push({
                    code: exactPair ? "REGULAR_REPLACEMENT_REVIEW" : "SCHEDULE_SLOT_CONFLICT",
                    recordIndexes: component.map(item => item.index),
                    ...(exactPair ? { preferredRecordIndex: a.lesson.replacementStatus === false ? a.index : b.index } : {})
                });
            }
            component = [];
            maxEnd = -Infinity;
        }
        for (const item of valid) {
            if (item.start >= maxEnd) flush();
            component.push(item);
            maxEnd = Math.max(maxEnd, item.end);
        }
        flush();
        return issues;
    }

    function scheduleReadError(code, message) {
        const error = new Error(message);
        error.code = code;
        return error;
    }

    async function fetchTodaySchedule({ teacherId, academicYearId, headers = {}, snapshot }) {
        const year = globalThis.MeshSubjectContext.requireAcademicYearId({ explicit: academicYearId });
        assertScheduleContext(snapshot);
        const { dateStr: today } = getMoscowDateParts(Date.now());

        const url = new URL("https://school.mos.ru/api/ej/plan/teacher/v1/schedule_items");
        url.searchParams.set("academic_year_id", year);
        url.searchParams.set("teacher_id", String(teacherId));
        url.searchParams.set("from", today);
        url.searchParams.set("to", today);
        url.searchParams.set("with_group_class_subject_info", "true");
        url.searchParams.set("with_lesson_info", "true");
        url.searchParams.set("with_course_calendar_info", "true");
        url.searchParams.set("with_rooms_info", "true");
        url.searchParams.set("original", "true");
        url.searchParams.set("page", "1");
        url.searchParams.set("per_page", "100");

        let res;
        try {
            res = await fetch(url.toString(), {
                credentials: "include",
                headers: {
                    "accept": "application/json",
                    "x-mes-subsystem": "teacherweb",
                    ...headers
                }
            });
        } catch {
            throw scheduleReadError("SCHEDULE_READ_FAILED", "Не удалось загрузить расписание. Проверьте соединение.");
        }
        if (!res.ok) {
            throw scheduleReadError("SCHEDULE_READ_FAILED", `Ошибка расписания: HTTP ${res.status}`);
        }

        let data;
        try {
            data = await res.json();
        } catch {
            throw scheduleReadError("INVALID_SCHEDULE_RESPONSE", "Не удалось прочитать ответ расписания.");
        }
        assertScheduleContext(snapshot);
        const items = Array.isArray(data) ? data : (data?.items ?? data?.data);
        if (!Array.isArray(items) || items.some(item => !item || typeof item !== "object" || Array.isArray(item))) {
            throw scheduleReadError("INVALID_SCHEDULE_RESPONSE", "Получен некорректный ответ расписания.");
        }

        return items
            .map((item) => normalizeLessonItem(item, today))
            .filter(Boolean)
            .sort((a, b) => {
                if (a.startMin !== null && b.startMin !== null) {
                    return a.startMin - b.startMin;
                }
                if (a.lessonNumber != null && b.lessonNumber != null) {
                    return a.lessonNumber - b.lessonNumber;
                }
                return 0;
            });
    }

    async function resolveLessonTemplateUuid(lesson, ctx) {
        const candidates = lesson.scriptItems.filter(item => typeof item.uuid === "string" && item.uuid);
        if (!candidates.length) return { code: "ATTACHED_MATERIAL_UNVERIFIED" };
        const uuids = [...new Set(candidates.map(item => item.uuid))];

        let raw;
        try {
            const response = await fetch("https://school.mos.ru/api/materials/v3/materials/bulk/uuids", {
                method: "POST",
                credentials: "include",
                headers: { ...ctx.headers, "content-type": "application/json" },
                body: JSON.stringify(uuids)
            });
            if (!response.ok) return { code: "MATERIALS_READ_FAILED" };
            raw = await response.json();
        } catch {
            return { code: "MATERIALS_READ_FAILED" };
        }
        assertScheduleContext(ctx.snapshot);

        const { code, byUuid } = globalThis.MeshSubjectContext.indexMaterialBatch(raw, uuids);
        if (code) return { code };
        for (const item of candidates) {
            const material = byUuid.get(item.uuid);
            const id = typeof material.original_uuid === "string" ? material.original_uuid : "";
            if (material.type === "LessonTemplate" && /^[\w-]+$/.test(id) &&
                (!item.originalUuid || String(item.originalUuid) === id)) {
                return { materialId: id };
            }
        }
        return { code: "ATTACHED_MATERIAL_UNVERIFIED" };
    }

    function buildLessonManagementUrl(lesson, materialId, teacherId) {
        if (!/^[\w-]+$/.test(String(materialId ?? ""))) return "";
        const url = new URL(`https://uchebnik.mos.ru/composer3/lesson/${materialId}/management`);
        if (lesson.groupId) url.searchParams.set("group_id", String(lesson.groupId));
        if (lesson.subjectId) url.searchParams.set("subject_id", String(lesson.subjectId));
        if (teacherId) url.searchParams.set("teacher_id", String(teacherId));
        return url.toString();
    }

    function pickLessonsToLaunch(lessons = [], { allRemaining = false, autoAttach = false, nowMs = Date.now() } = {}) {
        const now = Number(nowMs) || Date.now();
        const { minutesOfDay: nowMskMin } = getMoscowDateParts(now);

        const upcoming = lessons.filter(item => {
            const endAt = Number(item?.scheduledEndAt ?? item?.endsAt);
            if (Number.isFinite(endAt) && endAt > 0) {
                return endAt >= now;
            }
            if (item?.endMin !== null && item?.endMin !== undefined) {
                return item.endMin >= nowMskMin;
            }
            return true;
        });

        const launchable = upcoming.filter(item => item.hasScenario || autoAttach);
        if (!launchable.length) return [];

        return allRemaining ? launchable : [launchable[0]];
    }

    function safeScheduleDiagnostic(err, fallbackCode = "SCHEDULE_READ_FAILED") {
        const messages = {
            ACADEMIC_YEAR_MISSING: "Не удалось определить ID учебного года. Обновите страницу МЭШ.",
            PROFILE_CONTEXT_MISSING: "Не удалось подтвердить профиль учителя. Обновите страницу МЭШ.",
            PROFILE_CONTEXT_CHANGED: "Контекст авторизации или учебного года изменился. Обновите расписание.",
            SCHEDULE_READ_FAILED: "Не удалось загрузить расписание. Проверьте соединение.",
            INVALID_SCHEDULE_RESPONSE: "Получен некорректный ответ расписания.",
            NO_ELIGIBLE_LESSONS: "Нет актуальных уроков со сценарием для запуска.",
            PREPARATION_FAILED: "Не удалось подготовить уроки."
        };
        const code = typeof err?.code === "string" && Object.hasOwn(messages, err.code)
            ? err.code : fallbackCode;
        return { code, error: messages[code] };
    }

    async function syncTodaySchedule(expectedProfile) {
        try {
            if (expectedProfile !== undefined) {
                const expected = globalThis.MeshSubjectContext.normalizeProfileContext(expectedProfile);
                const actual = globalThis.MeshSubjectContext.normalizeProfileContext({
                    profileId: getCookieValue("profile_id"), academicYearId: getCookieValue("aid")
                });
                if (!expected || !actual) throw scheduleReadError("PROFILE_CONTEXT_MISSING", "Не подтверждён профиль.");
                if (expected.profileId !== actual.profileId || expected.academicYearId !== actual.academicYearId) {
                    throw scheduleReadError("PROFILE_CONTEXT_CHANGED", "Контекст расписания изменился.");
                }
            }
            const ctx = await resolveTeacherContext();
            const lessons = await fetchTodaySchedule(ctx);
            const scheduleIssues = diagnoseScheduleSlots(lessons);
            return { ok: true, lessons, scheduleIssues };
        } catch (err) {
            const { code, error } = safeScheduleDiagnostic(err);
            console.error("[МЭШ Ассистент] Ошибка расписания:", code);
            return { ok: false, error, code };
        }
    }

    function sendBg(message) {
        return new Promise((resolve) => {
            try {
                chrome.runtime.sendMessage(message, (res) => {
                    if (chrome.runtime.lastError) {
                        resolve({ ok: false, error: chrome.runtime.lastError.message });
                        return;
                    }
                    resolve(res || { ok: false });
                });
            } catch (err) {
                resolve({ ok: false, error: String(err?.message || err) });
            }
        });
    }

    function smartPickDiagnostic(response) {
        const messages = {
            ACADEMIC_YEAR_MISSING: "Не подтверждён учебный год.",
            ACADEMIC_YEAR_SOURCE_MISMATCH: "Не совпадают источники учебного года.",
            PROFILE_CONTEXT_MISSING: "Не подтверждён профиль.",
            PROFILE_CONTEXT_CHANGED: "Контекст авторизации изменился.",
            SUBJECT_CONTEXT_MISSING: "Не подтверждён предметный контекст.",
            SUBJECT_PLAN_UNVERIFIED: "Принадлежность плана КТП не подтверждена.",
            SUBJECT_PLAN_AMBIGUOUS: "Обнаружено несколько неоднозначных планов КТП.",
            SUBJECT_PROGRAMS_MISSING: "Подтверждено отсутствие предметных программ.",
            SUBJECT_PROGRAMS_UNAVAILABLE: "Не подтверждены предметные программы.",
            CLASS_LEVEL_ID_UNVERIFIED: "Не подтверждён словарный ID уровня класса.",
            CLASS_LEVEL_ID_CONFLICT: "Идентификаторы уровня класса не совпадают.",
            KTP_READ_FAILED: "Ошибка чтения КТП.",
            INVALID_KTP_RESPONSE: "Некорректный ответ КТП.",
            MATERIALS_READ_FAILED: "Ошибка чтения материалов.",
            ATTACHED_MATERIAL_UNVERIFIED: "Прикреплённый сценарий не подтверждён.",
            INVALID_MATERIALS_RESPONSE: "Некорректный ответ материалов.",
            MATERIALS_RESPONSE_INCOMPLETE: "Неполный ответ материалов.",
            LIBRARY_READ_FAILED: "Ошибка чтения каталога.",
            INVALID_LIBRARY_RESPONSE: "Некорректный ответ каталога.",
            NO_SCENARIO_FOUND: "Подходящий сценарий не найден.",
            SMART_PICK_READ_FAILED: "Не удалось подтвердить результат чтения материалов."
        };
        const rawCode = response?.ok === true ? response.result?.reason : response?.code;
        const code = typeof rawCode === "string" && Object.hasOwn(messages, rawCode)
            ? rawCode : "SMART_PICK_READ_FAILED";
        return { code, error: messages[code] };
    }

    function readLessonSubject(lesson, ctx) {
        return globalThis.MeshSubjectContext.normalizeSubjectContext({
            groupId: lesson.groupId,
            subjectId: lesson.subjectId,
            teacherId: ctx.teacherId,
            academicYearId: ctx.academicYearId,
            classLevelId: lesson.classLevelId,
            classNumber: lesson.classNumber,
            source: "api_schedule"
            // The schedule contract does not establish a source for program IDs.
        });
    }

    async function resolveSmartPickUrl(lesson, ctx, subject) {
        const picked = await sendBg({
            action: "smart_pick:lesson",
            profileContext: getInitiatingProfile(ctx.snapshot),
            payload: {
                ...subject,
                lessonId: lesson.id,
                lessonName: lesson.lessonName || lesson.subjectName || "",
                didacticIds: lesson.didacticIds || []
            }
        });

        assertScheduleContext(ctx.snapshot);
        if (["PROFILE_CONTEXT_CHANGED", "PROFILE_CONTEXT_MISSING", "ACADEMIC_YEAR_SOURCE_MISMATCH"].includes(
            picked?.code
        )) {
            throw scheduleReadError(picked.code, "Контекст подбора не подтверждён.");
        }
        const scenario = picked?.result?.scenario;
        if (!picked?.ok || !picked?.result?.ok || !scenario) {
            return { diagnostic: smartPickDiagnostic(picked) };
        }

        const url = buildLessonManagementUrl(subject, scenario.id, subject.teacherId);
        if (!url) return { diagnostic: smartPickDiagnostic(null) };

        return {
            launchUrl: url,
            materialId: scenario.id || scenario.uuid || "",
            source: picked.result.source || "library",
            scenarioName: scenario.name || ""
        };
    }

    async function prepareAndStartLessons(options = {}) {
        try {
            const ctx = await resolveTeacherContext();
            getInitiatingProfile(ctx.snapshot);
            const allLessons = await fetchTodaySchedule(ctx);
            const scheduleIssues = diagnoseScheduleSlots(allLessons);
            // Do not automatically act on ambiguous or overlapping records.
            if (scheduleIssues.length) {
                const code = "SCHEDULE_REVIEW_REQUIRED";
                const error = "В расписании есть пересечения или неподтверждённое время. Проверьте записи вручную.";
                window.MeshCore?.sendPanelUpdate?.({
                    assistantId: "lessons", type: "error", title: "Требуется проверка расписания",
                    summary: error, isError: true, code, scheduleIssues
                });
                return { ok: false, code, error, scheduleIssues };
            }
            const selected = pickLessonsToLaunch(allLessons, {
                allRemaining: Boolean(options.allRemaining),
                autoAttach: Boolean(options.autoAttach)
            });

            if (!selected.length) {
                throw scheduleReadError("NO_ELIGIBLE_LESSONS", "Нет актуальных уроков со сценарием для запуска.");
            }

            const queue = [];
            const materialIssues = [];
            for (const lesson of selected) {
                const subject = readLessonSubject(lesson, ctx);
                if (!subject.ok || !subject.context.groupId) {
                    materialIssues.push(smartPickDiagnostic({ code: subject.code || "SUBJECT_CONTEXT_MISSING" }));
                    continue;
                }
                let launchUrl = "";
                let materialId = "";
                let pickedBySmartPick = false;
                let pickedSource = null;
                let scenarioTitle = "";

                if (lesson.hasScenario) {
                    const attached = await resolveLessonTemplateUuid(lesson, ctx);
                    assertScheduleContext(ctx.snapshot);
                    if (attached.code) materialIssues.push(smartPickDiagnostic(attached));
                    materialId = attached.materialId || "";
                    launchUrl = buildLessonManagementUrl(subject.context, materialId, subject.context.teacherId);
                }

                if (!launchUrl && options.autoAttach) {
                    const smart = await resolveSmartPickUrl(lesson, ctx, subject.context);
                    assertScheduleContext(ctx.snapshot);
                    if (smart?.diagnostic) {
                        materialIssues.push(smart.diagnostic);
                    }
                    if (smart?.launchUrl) {
                        launchUrl = smart.launchUrl;
                        materialId = smart.materialId;
                        pickedBySmartPick = true;
                        pickedSource = smart.source;
                        scenarioTitle = smart.scenarioName || "";
                    }
                }

                if (launchUrl) {
                    queue.push({
                        ...lesson,
                        materialId,
                        launchUrl,
                        hasScenario: true,
                        pickedBySmartPick,
                        pickedSource,
                        scenarioTitle
                    });
                }
            }

            if (materialIssues.length) {
                // Report actual refusals without exposing raw API responses or changing selection.
                window.MeshCore?.sendPanelUpdate?.({
                    assistantId: "lessons", type: "material_diagnostics", materialIssues
                });
            }
            if (!queue.length) {
                const code = materialIssues[0]?.code || "NO_SCENARIO_FOUND";
                const error = materialIssues[0]?.error || "Не удалось сформировать ссылки запуска сценариев.";
                window.MeshCore?.sendPanelUpdate?.({
                    assistantId: "lessons", type: "error", title: "Ошибка подготовки уроков",
                    summary: error, isError: true, code, materialIssues
                });
                return { ok: false, code, error, materialIssues };
            }

            return await sendBg({
                action: "lessons_run:start",
                profileContext: getInitiatingProfile(ctx.snapshot),
                queue,
                allRemaining: Boolean(options.allRemaining),
                autoAttach: Boolean(options.autoAttach)
            });
        } catch (err) {
            const { code, error } = safeScheduleDiagnostic(err, "PREPARATION_FAILED");
            console.error("[МЭШ Ассистент] Ошибка подготовки запуска:", code);
            window.MeshCore?.sendPanelUpdate?.({
                assistantId: "lessons",
                type: "error",
                title: "Ошибка запуска урока",
                summary: error,
                isError: true,
                code
            });
            return { ok: false, error, code };
        }
    }

    window.MeshLessons = {
        normalizeLessonItem,
        diagnoseScheduleSlots,
        syncTodaySchedule,
        prepareAndStartLessons,
        getRunState: () => sendBg({ action: "lessons_run:state" }),
        pauseRun: () => sendBg({ action: "lessons_run:pause" }),
        resumeRun: () => sendBg({ action: "lessons_run:resume" }),
        stopRun: () => sendBg({ action: "lessons_run:stop" }),
        openCurrentOnScreen: () => sendBg({ action: "lessons_run:open_screen" })
    };
})();