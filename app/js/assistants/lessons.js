(() => {
    if (window.MeshLessons) return;

    let cachedTeacherContext = null;

    function getCookieValue(name) {
        const prefix = `${name}=`;
        for (const part of document.cookie.split(";")) {
            const trimmed = part.trim();
            if (trimmed.startsWith(prefix)) {
                const raw = trimmed.slice(prefix.length);
                try {
                    return decodeURIComponent(raw);
                } catch {
                    return raw;
                }
            }
        }
        return "";
    }

    function getBearerToken() {
        const fromCookie = getCookieValue("aupd_token");
        if (fromCookie) return fromCookie;
        try {
            const fromLocal = localStorage.getItem("saved_token");
            if (fromLocal) return fromLocal;
        } catch {}
        try {
            const fromSession = sessionStorage.getItem("saved_token");
            if (fromSession) return fromSession;
        } catch {}
        return "";
    }

    function buildMaterialsHeaders(ctx) {
        const token = getBearerToken() || ctx?.token || "";
        const headers = {
            "accept": "application/json",
            "content-type": "application/json",
            "x-mes-subsystem": "teacherweb"
        };
        if (ctx?.teacherId) {
            headers["profile-id"] = String(ctx.teacherId);
        }
        if (token) {
            headers["authorization"] = `Bearer ${token}`;
        }
        return headers;
    }

    async function resolveTeacherContext() {
        if (cachedTeacherContext?.teacherId) {
            return cachedTeacherContext;
        }

        const token = getBearerToken();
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
                const teacherProfile =
                    session?.profiles?.find(p => p.type === "teacher" || p.role === "teacher") ||
                    session?.profiles?.[0];
                teacherId = teacherProfile?.id || session?.profile_id || session?.id || null;
            }
        } catch (err) {
            console.warn("[МЭШ Ассистент] Не удалось получить сессию:", err);
        }

        if (!teacherId) {
            throw new Error("Не удалось определить ID учителя. Обновите страницу МЭШ.");
        }

        headers["profile-id"] = String(teacherId);
        cachedTeacherContext = { teacherId, token, academicYearId: 14, headers };
        return cachedTeacherContext;
    }

    function pad2(n) {
        return String(n).padStart(2, "0");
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

    function normalizeLessonItem(item) {
        if (!item || item.cancelled) return null;

        const startMin = parseStartMinutes(item);
        const duration = Number(item.duration) || 45;
        const endMin = startMin !== null ? startMin + duration : null;

        const startTime = minutesToHHMM(startMin);
        const endTime = minutesToHHMM(endMin);
        const lessonNumber = item.study_ordinal ?? item.lesson_number ?? null;

        const className = item.class_unit_name || item.group_name || "Класс";
        const subjectName = item.subject_name || "Урок";
        const displayTitle = `${className} · ${subjectName}`;

        const scripts = extractScripts(item);
        const lessonScripts = scripts.filter(s => s?.learningTargets?.forLesson !== false);
        const hasScenario = lessonScripts.length > 0;
        const scriptItems = lessonScripts
            .map(s => ({
                id: s?.id ?? s?.material_id ?? s?.template_id ?? null,
                uuid: s?.uuid || "",
                originalUuid: s?.original_uuid || s?.uuid || ""
            }))
            .filter(s => s.id || s.originalUuid || s.uuid);

        const parallelMatch = String(className).match(/^(\d{1,2})/);
        const parallelNumber = parallelMatch ? Number(parallelMatch[1]) : null;

        return {
            id: item.id,
            lessonId: item.lesson_id ?? item.course_lesson_id ?? null,
            courseCalendarId: item.course_calendar_id ?? null,
            groupId: item.group_id || null,
            subjectId: item.subject_id || null,
            classLevelId: item.class_level_id ?? item.parallel_id ?? null,
            parallelNumber,
            lessonNumber,
            startTime,
            endTime,
            startMin,
            endMin,
            displayTitle,
            className,
            subjectName,
            lessonName: item.lesson_name || "",
            isReplaced: Boolean(item.replaced),
            hasScenario,
            scriptItems,
            scriptUuids: scriptItems.map(s => s.originalUuid || s.uuid)
        };
    }

    async function fetchTodaySchedule({ teacherId, academicYearId = 14, headers = {} }) {
        const now = new Date();
        const today = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;

        const url = new URL("https://school.mos.ru/api/ej/plan/teacher/v1/schedule_items");
        url.searchParams.set("academic_year_id", String(academicYearId));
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

        const res = await fetch(url.toString(), {
            credentials: "include",
            headers: {
                "accept": "application/json",
                "x-mes-subsystem": "teacherweb",
                ...headers
            }
        });

        if (!res.ok) {
            throw new Error(`Ошибка расписания: HTTP ${res.status}`);
        }

        const data = await res.json();
        const items = Array.isArray(data) ? data : (data.items || data.data || []);

        return items
            .map(normalizeLessonItem)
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

    function extractNumericId(obj) {
        if (!obj || typeof obj !== "object") return "";
        const fields = [
            obj.id,
            obj.material_id,
            obj.template_id,
            obj.original_id,
            obj.lesson_template_id,
            obj.entity_id
        ];
        for (const val of fields) {
            if (val !== null && val !== undefined && /^\d+$/.test(String(val))) {
                return String(val);
            }
        }

        const urlCandidates = [
            obj.url,
            obj.urls?.launch_url,
            obj.urls?.details_url,
            obj.launch_url,
            obj.details_url
        ];
        for (const u of urlCandidates) {
            if (typeof u !== "string" || !u) continue;
            const match = u.match(/\/(?:lesson_templates|materials|lesson)\/(\d+)(?:[/?#]|$)/i);
            if (match && match[1]) {
                return match[1];
            }
        }

        return "";
    }

    function isUuidLike(val) {
        return typeof val === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val.trim());
    }

    async function resolveLessonTemplateInfo(lesson, ctx) {
        let directNumericId = "";
        for (const s of (lesson.scriptItems || [])) {
            const num = extractNumericId(s);
            if (num) {
                directNumericId = num;
                break;
            }
        }

        const candidates = (lesson.scriptItems || [])
            .map(s => s.originalUuid || s.uuid)
            .filter(Boolean);

        const uuidCandidates = [...new Set(candidates.filter(isUuidLike))];
        if (!uuidCandidates.length) {
            return directNumericId ? { materialId: directNumericId, originalUuid: "" } : null;
        }

        try {
            const res = await fetch("https://school.mos.ru/api/materials/v3/materials/bulk/uuids", {
                method: "POST",
                credentials: "include",
                headers: buildMaterialsHeaders(ctx),
                body: JSON.stringify(uuidCandidates)
            });
            if (res.ok) {
                const raw = await res.json();
                const list = Array.isArray(raw)
                    ? raw
                    : (Array.isArray(raw?.items)
                        ? raw.items
                        : (Array.isArray(raw?.data) ? raw.data : Object.values(raw || {})));

                const isLessonTemplate = (m) =>
                    !m.type || m.type === "LessonTemplate" || m.business_types === "lesson_template";

                const templateItem = list.find(
                    m => m && typeof m === "object" && isLessonTemplate(m) && (m.original_uuid || m.uuid || extractNumericId(m))
                ) || list.find(m => m && typeof m === "object" && (m.original_uuid || m.uuid || extractNumericId(m)));

                if (templateItem) {
                    const originalUuid = String(templateItem.original_uuid || templateItem.uuid || uuidCandidates[0] || "");
                    const materialId = extractNumericId(templateItem) || directNumericId;
                    if (originalUuid || materialId) {
                        return { originalUuid, materialId };
                    }
                }

                console.warn("[МЭШ Ассистент] Подходящий шаблон урока не найден в bulk/uuids:", raw);
            } else {
                const errText = await res.text().catch(() => "");
                console.warn(`[МЭШ Ассистент] bulk/uuids вернул HTTP ${res.status}:`, errText.slice(0, 300));
            }
        } catch (err) {
            console.warn("[МЭШ Ассистент] Проверка материалов по UUID не удалась:", err);
        }

        if (directNumericId) {
            return { materialId: directNumericId, originalUuid: uuidCandidates[0] || "" };
        }
        return null;
    }

    function buildLessonLaunchUrl(lesson, templateInfo, teacherId) {
        const originalUuid = templateInfo?.originalUuid || "";
        const materialId = templateInfo?.materialId || "";
        if (!originalUuid && !materialId) return "";

        let innerUrl;
        if (originalUuid) {
            innerUrl = new URL(`https://uchebnik.mos.ru/cms/materials/${encodeURIComponent(originalUuid)}/launch`);
            if (teacherId) innerUrl.searchParams.set("teacher_id", String(teacherId));
            if (lesson.subjectId) innerUrl.searchParams.set("subject_id", String(lesson.subjectId));
            if (lesson.groupId) innerUrl.searchParams.set("group_id", String(lesson.groupId));
            innerUrl.searchParams.set("mode", "management");
        } else {
            innerUrl = new URL(`https://uchebnik.mos.ru/composer3/lesson/${materialId}/management`);
            if (lesson.groupId) innerUrl.searchParams.set("group_id", String(lesson.groupId));
            if (lesson.subjectId) innerUrl.searchParams.set("subject_id", String(lesson.subjectId));
            if (teacherId) innerUrl.searchParams.set("teacher_id", String(teacherId));
        }

        return `https://school.mos.ru/api/launcher/v1/launch?activity_url=${encodeURIComponent(innerUrl.toString())}`;
    }

    async function attachScenarioToScheduleItem(lesson, templateItem, ctx) {
        if (!lesson?.id || !templateItem) return false;
        const uuid = templateItem.original_uuid || templateItem.uuid || "";
        const numericId = extractNumericId(templateItem);
        const payloads = [
            uuid ? { uuid, original_uuid: uuid, id: numericId ? Number(numericId) : undefined } : null,
            numericId ? { material_id: Number(numericId), type: "LessonTemplate" } : null
        ].filter(Boolean);

        for (const body of payloads) {
            try {
                const res = await fetch(`https://school.mos.ru/api/ej/plan/teacher/v1/schedule_items/${lesson.id}/scripts`, {
                    method: "POST",
                    credentials: "include",
                    headers: {
                        ...ctx.headers,
                        "content-type": "application/json"
                    },
                    body: JSON.stringify(body)
                });
                if (res.ok) return true;
            } catch {}
        }
        return false;
    }

    async function findAndAttachScenarioForLesson(lesson, ctx) {
        const searchQueries = [
            lesson.lessonName,
            lesson.subjectName
        ].map(s => String(s || "").trim()).filter(Boolean);

        const queryText = searchQueries[0] || "";
        let foundItem = null;

        // 1. Поиск в библиотеке материалов МЭШ (v3/materials/search)
        try {
            const searchBody = {
                types: ["LessonTemplate"],
                page: 1,
                per_page: 20,
                ...(queryText ? { search: queryText } : {}),
                ...(lesson.subjectId ? { subject_ids: [Number(lesson.subjectId)] } : {}),
                ...(lesson.classLevelId ? { class_level_ids: [Number(lesson.classLevelId)] } : {})
            };

            const res = await fetch("https://school.mos.ru/api/materials/v3/materials/search", {
                method: "POST",
                credentials: "include",
                headers: buildMaterialsHeaders(ctx),
                body: JSON.stringify(searchBody)
            });

            if (res.ok) {
                const raw = await res.json();
                const list = Array.isArray(raw)
                    ? raw
                    : (Array.isArray(raw?.items)
                        ? raw.items
                        : (Array.isArray(raw?.data) ? raw.data : []));

                foundItem = list.find(m => m && (m.original_uuid || m.uuid || extractNumericId(m))) || null;
                if (!foundItem) {
                    console.warn("[МЭШ Ассистент] Подбор сценария (v3 search) не вернул подходящих элементов:", raw);
                }
            } else {
                console.warn("[МЭШ Ассистент] Ошибка поиска сценария v3:", res.status);
            }
        } catch (err) {
            console.warn("[МЭШ Ассистент] Сбой запроса подбора сценария v3:", err);
        }

        // 2. Резервный поиск через uchebnik.mos.ru API
        if (!foundItem) {
            try {
                const fallbackUrl = new URL("https://uchebnik.mos.ru/api/materials/v1/materials");
                fallbackUrl.searchParams.set("types", "LessonTemplate");
                fallbackUrl.searchParams.set("page", "1");
                fallbackUrl.searchParams.set("per_page", "20");
                if (queryText) fallbackUrl.searchParams.set("search", queryText);
                if (lesson.subjectId) fallbackUrl.searchParams.set("subject_id", String(lesson.subjectId));
                if (lesson.parallelNumber) fallbackUrl.searchParams.set("parallel_id", String(lesson.parallelNumber));

                const res = await fetch(fallbackUrl.toString(), {
                    credentials: "include",
                    headers: {
                        "accept": "application/json"
                    }
                });
                if (res.ok) {
                    const raw = await res.json();
                    const list = Array.isArray(raw)
                        ? raw
                        : (Array.isArray(raw?.items)
                            ? raw.items
                            : (Array.isArray(raw?.data) ? raw.data : []));
                    foundItem = list.find(m => m && (m.original_uuid || m.uuid || extractNumericId(m))) || null;
                }
            } catch (err) {
                console.warn("[МЭШ Ассистент] Резервный подбор сценария не удался:", err);
            }
        }

        if (!foundItem) {
            return null;
        }

        const originalUuid = String(foundItem.original_uuid || foundItem.uuid || "");
        const materialId = extractNumericId(foundItem);
        if (!originalUuid && !materialId) {
            return null;
        }

        await attachScenarioToScheduleItem(lesson, foundItem, ctx);

        return {
            originalUuid,
            materialId,
            scenarioTitle: foundItem?.name || foundItem?.title || "",
            autoAttached: true,
            scenarioAdded: true
        };
    }

    function pickLessonsToLaunch(lessons = [], { allRemaining = false, autoAttach = false } = {}) {
        const now = new Date();
        const nowMin = now.getHours() * 60 + now.getMinutes();

        const upcoming = lessons.filter(item => {
            if (item.endMin !== null) {
                return item.endMin >= nowMin;
            }
            return true;
        });

        const eligible = upcoming.filter(item => item.hasScenario || autoAttach);
        if (!eligible.length) return [];

        return allRemaining ? eligible : [eligible[0]];
    }

    async function syncTodaySchedule() {
        const sendPanelUpdate = window.MeshCore?.sendPanelUpdate;
        try {
            const ctx = await resolveTeacherContext();
            const lessons = await fetchTodaySchedule(ctx);
            sendPanelUpdate?.({ type: "today_schedule", lessons });
            return { ok: true, lessons };
        } catch (err) {
            console.error("[МЭШ Ассистент] Ошибка расписания:", err);
            const error = err.message || "Ошибка загрузки расписания";
            sendPanelUpdate?.({ type: "today_schedule", lessons: [], error });
            return { ok: false, error };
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

    async function prepareAndStartLessons(options = {}) {
        try {
            const allRemaining = Boolean(options.allRemaining);
            const autoAttach = Boolean(options.autoAttach);

            const ctx = await resolveTeacherContext();
            const allLessons = await fetchTodaySchedule(ctx);
            const selected = pickLessonsToLaunch(allLessons, {
                allRemaining,
                autoAttach
            });

            if (!selected.length) {
                throw new Error(
                    autoAttach
                        ? "Нет актуальных уроков для запуска."
                        : "Нет актуальных уроков со сценарием. Включите подбор сценария или выберите другой урок."
                );
            }

            const queue = [];
            for (const lesson of selected) {
                let templateInfo = null;
                let extra = {};

                if (lesson.hasScenario) {
                    templateInfo = await resolveLessonTemplateInfo(lesson, ctx);
                } else if (autoAttach) {
                    const picked = await findAndAttachScenarioForLesson(lesson, ctx);
                    if (picked) {
                        templateInfo = {
                            originalUuid: picked.originalUuid,
                            materialId: picked.materialId
                        };
                        extra = {
                            hasScenario: true,
                            autoAttached: true,
                            scenarioAdded: true,
                            scenarioTitle: picked.scenarioTitle
                        };
                    }
                }

                const launchUrl = buildLessonLaunchUrl(lesson, templateInfo, ctx.teacherId);
                if (launchUrl) {
                    queue.push({
                        ...lesson,
                        ...extra,
                        originalUuid: templateInfo?.originalUuid || "",
                        materialId: templateInfo?.materialId || "",
                        launchUrl
                    });
                }
            }

            if (!queue.length) {
                throw new Error(
                    autoAttach
                        ? `Не удалось автоматически подобрать сценарий для «${selected[0].displayTitle}».`
                        : "Не удалось сформировать ссылки запуска сценариев."
                );
            }

            return await sendBg({
                action: "lessons_run:start",
                queue,
                allRemaining,
                autoAttach
            });
        } catch (err) {
            console.error("[МЭШ Ассистент] Ошибка подготовки запуска:", err);
            const error = err.message || "Не удалось подготовить запуск уроков";
            window.MeshCore?.sendPanelUpdate?.({
                assistantId: "lessons",
                type: "error",
                title: "Ошибка запуска урока",
                summary: error,
                isError: true
            });
            return { ok: false, error };
        }
    }

    window.MeshLessons = {
        syncTodaySchedule,
        prepareAndStartLessons,
        getRunState: () => sendBg({ action: "lessons_run:state" }),
        pauseRun: () => sendBg({ action: "lessons_run:pause" }),
        resumeRun: () => sendBg({ action: "lessons_run:resume" }),
        stopRun: () => sendBg({ action: "lessons_run:stop" }),
        openCurrentOnScreen: () => sendBg({ action: "lessons_run:open_screen" })
    };
})();