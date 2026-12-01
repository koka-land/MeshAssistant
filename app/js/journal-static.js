(() => {
    if (window.MeshJournalStatic) return;

    const STORAGE_KEY = "schoolMarkRules";
    const CACHE_TTL_MS = 15 * 60 * 1000;
    const FORBIDDEN_TTL_MS = 12 * 60 * 60 * 1000;

    // Технический резерв исключительно для расчётов в роботах (не показывается в UI как реальные данные)
    const DEFAULT_SCHOOL_MARK_RULES = {
        mark2: 2.0,
        mark3: 2.5,
        mark4: 3.5,
        mark5: 4.5,
        creditThreshold: 3.0,
        includeInterim: false,
        currentMarkDays: null,
        testMarkDays: null,
        interimMarkDays: null,
        homeworkBlockedAt: null,
        academicYearId: 14,
        organizationId: 573,
        updatedAt: null
    };

    let loggedForbiddenKey = "";

    function isAccountOverviewPage() {
        const p = window.location.pathname || "";
        return p.includes("/teacher/account/schedule") || p.includes("/teacher/account/desktop");
    }

    function parseThreshold(val) {
        if (val === undefined || val === null || val === "") return null;
        const num = Number(String(val).replace(",", "."));
        return Number.isFinite(num) ? num : null;
    }

    function resolveJournalContextParams() {
        let academicYearId = null;
        let organizationId = null;

        try {
            const resources = performance.getEntriesByType("resource") || [];
            for (let i = resources.length - 1; i >= 0; i--) {
                const urlStr = resources[i].name || "";
                if (!urlStr.includes("school.mos.ru")) continue;

                const u = new URL(urlStr);
                if (!academicYearId) {
                    const ay = u.searchParams.get("academic_year_id") || u.searchParams.get("id");
                    if (ay && /^\d+$/.test(ay)) academicYearId = Number(ay);
                }
                if (!organizationId) {
                    const org = u.searchParams.get("organization_id") || u.searchParams.get("school_id");
                    if (org && /^\d+$/.test(org)) organizationId = Number(org);
                }
                if (academicYearId && organizationId) break;
            }
        } catch {}

        try {
            const pageUrl = new URL(window.location.href);
            if (!academicYearId) {
                const ay = pageUrl.searchParams.get("academic_year_id");
                if (ay && /^\d+$/.test(ay)) academicYearId = Number(ay);
            }
            if (!organizationId) {
                const org = pageUrl.searchParams.get("organization_id") || pageUrl.searchParams.get("school_id");
                if (org && /^\d+$/.test(org)) organizationId = Number(org);
            }
        } catch {}

        return {
            academicYearId: academicYearId || DEFAULT_SCHOOL_MARK_RULES.academicYearId,
            organizationId: organizationId || DEFAULT_SCHOOL_MARK_RULES.organizationId
        };
    }

    function pickFieldFromSources(sources, keys) {
        for (const obj of sources) {
            if (!obj || typeof obj !== "object") continue;
            for (const key of keys) {
                if (obj[key] !== undefined && obj[key] !== null && obj[key] !== "") {
                    return obj[key];
                }
            }
        }
        return null;
    }

    function normalizeSchoolMarkRules(rawPayload, params = {}) {
        const rootItem = Array.isArray(rawPayload)
            ? (rawPayload[0] || {})
            : (Array.isArray(rawPayload?.data)
                ? (rawPayload.data[0] || {})
                : (Array.isArray(rawPayload?.payload) ? (rawPayload.payload[0] || {}) : (rawPayload || {})));

        const src =
            rootItem?.rounding_limits_for_final_marks_response ||
            rawPayload?.rounding_limits_for_final_marks_response ||
            rawPayload?.payload?.rounding_limits_for_final_marks_response ||
            rawPayload?.data?.rounding_limits_for_final_marks_response ||
            rootItem ||
            {};

        const sources = [
            rootItem,
            src,
            rawPayload,
            rawPayload?.data,
            rawPayload?.payload,
            rootItem?.settings,
            rootItem?.data
        ];

        const toDaysOrNull = (val) => {
            if (val === undefined || val === null || val === "") return null;
            const n = Number(val);
            return Number.isFinite(n) ? n : null;
        };

        const currentMarkDays = toDaysOrNull(
            pickFieldFromSources(sources, ["disable_mark_update_after_days", "disableMarkUpdateAfterDays"])
        );
        const testMarkDays = toDaysOrNull(
            pickFieldFromSources(sources, [
                "disable_test_mark_update_days_from_the_day_of",
                "disableTestMarkUpdateDaysFromTheDayOf"
            ])
        );
        const interimMarkDays = toDaysOrNull(
            pickFieldFromSources(sources, [
                "disable_final_mark_update_after_days",
                "disableFinalMarkUpdateAfterDays"
            ])
        );

        const rawHwTime = pickFieldFromSources(sources, ["homework_moment_blocked", "homeworkMomentBlocked"]);
        const homeworkBlockedAt = (typeof rawHwTime === "string" && rawHwTime.trim()) ? rawHwTime.trim() : null;

        const rawInterimFlag = pickFieldFromSources(
            [src, ...sources],
            ["sign_of_the_use_mark_for_intermediate_attestation", "signOfTheUseMarkForIntermediateAttestation"]
        );

        return {
            mark2: parseThreshold(pickFieldFromSources([src, ...sources], ["rounding_limits_for_estimates_for_2"])),
            mark3: parseThreshold(pickFieldFromSources([src, ...sources], ["rounding_limits_for_estimates_for_3"])),
            mark4: parseThreshold(pickFieldFromSources([src, ...sources], ["rounding_limits_for_estimates_for_4"])),
            mark5: parseThreshold(pickFieldFromSources([src, ...sources], ["rounding_limits_for_estimates_for_5"])),
            creditThreshold: parseThreshold(
                pickFieldFromSources([src, ...sources], ["rounding_limits_for_estimates_for_approve"])
            ),
            includeInterim: typeof rawInterimFlag === "boolean"
                ? rawInterimFlag
                : Boolean(rawInterimFlag),
            currentMarkDays,
            testMarkDays,
            interimMarkDays,
            homeworkBlockedAt,
            academicYearId: params.academicYearId ?? DEFAULT_SCHOOL_MARK_RULES.academicYearId,
            organizationId: params.organizationId ?? DEFAULT_SCHOOL_MARK_RULES.organizationId,
            updatedAt: new Date().toISOString(),
            lastError: null
        };
    }

    async function getSchoolMarkRules() {
        try {
            if (!chrome?.storage?.local) return null;
            const data = await chrome.storage.local.get(STORAGE_KEY);
            return data?.[STORAGE_KEY] || null;
        } catch {
            return null;
        }
    }

    // Гарантирует числовые значения только там, где они нужны для расчётов в ассистентах
    async function getSchoolMarkRulesForCalc() {
        const stored = await getSchoolMarkRules();
        if (!stored) return { ...DEFAULT_SCHOOL_MARK_RULES };

        return {
            ...DEFAULT_SCHOOL_MARK_RULES,
            ...Object.fromEntries(
                Object.entries(stored).filter(([, v]) => v !== null && v !== undefined)
            )
        };
    }

    async function fetchSchoolMarkRulesByParams(params) {
        const url =
            `https://school.mos.ru/api/ej/core/teacher/v1/school_settings/get_setting` +
            `?academic_year_id=${encodeURIComponent(params.academicYearId)}` +
            `&organization_id=${encodeURIComponent(params.organizationId)}`;

        const response = await window.MeshCore.apiFetch(url);
        const normalized = normalizeSchoolMarkRules(response, params);
        if (chrome?.storage?.local) {
            await chrome.storage.local.set({ [STORAGE_KEY]: normalized });
        }
        return normalized;
    }

    async function syncSchoolMarkRules(force = false) {
        const params = resolveJournalContextParams();
        const existing = await getSchoolMarkRules();

        try {
            if (!chrome?.storage?.local || !window.MeshCore?.apiFetch) {
                return existing;
            }

            const sameContext =
                existing?.academicYearId === params.academicYearId &&
                existing?.organizationId === params.organizationId;

            if (!force && existing?.forbiddenAt && sameContext) {
                const forbiddenAgeMs = Date.now() - new Date(existing.forbiddenAt).getTime();
                if (forbiddenAgeMs < FORBIDDEN_TTL_MS) {
                    return existing;
                }
            }

            if (!force && existing?.updatedAt && !existing?.lastError) {
                const ageMs = Date.now() - new Date(existing.updatedAt).getTime();
                const hasNewSchemaFields =
                    "currentMarkDays" in existing &&
                    "testMarkDays" in existing &&
                    "interimMarkDays" in existing &&
                    "homeworkBlockedAt" in existing;
                if (sameContext && hasNewSchemaFields && ageMs < CACHE_TTL_MS) {
                    return existing;
                }
            }

            const normalized = await fetchSchoolMarkRulesByParams(params);
            loggedForbiddenKey = "";
            return normalized;
        } catch (err) {
            const msg = String(err?.message || "");
            const isForbidden = /\b403\b/.test(msg);

            if (isForbidden) {
                const key = `${params.academicYearId}:${params.organizationId}`;
                if (loggedForbiddenKey !== key) {
                    loggedForbiddenKey = key;
                    console.info("[МЭШ Ассистент] Правила школы недоступны для этой страницы/роли (403) — пропускаем повторные запросы");
                }
                const forbiddenState = {
                    ...(existing || {}),
                    academicYearId: params.academicYearId,
                    organizationId: params.organizationId,
                    updatedAt: existing?.updatedAt || null,
                    forbiddenAt: new Date().toISOString(),
                    lastError: existing?.updatedAt
                        ? "Обновление недоступно на этой странице (403)"
                        : "Недоступно для текущего пользователя в этом разделе (403)"
                };
                if (chrome?.storage?.local) {
                    await chrome.storage.local.set({ [STORAGE_KEY]: forbiddenState }).catch(() => {});
                }
                return forbiddenState;
            }

            console.warn("[МЭШ Ассистент] Не удалось синхронизировать правила школы:", err);

            const errorState = {
                ...(existing || {}),
                updatedAt: existing?.updatedAt || null,
                lastError: "Что-то пошло не так при загрузке правил школы. Обновите страницу school.mos.ru и попробуйте ещё раз."
            };

            if (chrome?.storage?.local) {
                await chrome.storage.local.set({ [STORAGE_KEY]: errorState }).catch(() => {});
            }
            return errorState;
        }
    }

    function formatThreshold(val) {
        if (val === null || val === undefined || val === "") return "—";
        const n = Number(val);
        return Number.isFinite(n) ? n.toFixed(2) : "—";
    }

    function renderSchoolMarkRulesToDom(rules, elements = {}) {
        const hasLoadedData = Boolean(rules && rules.updatedAt);

        const setText = (el, text) => {
            if (el) el.textContent = text;
        };

        const formatDays = (val) =>
            (val !== null && val !== undefined && val !== "" && Number.isFinite(Number(val)))
                ? `${Number(val)} дн.`
                : "—";

        if (!hasLoadedData) {
            setText(elements.mark5El, "—");
            setText(elements.mark4El, "—");
            setText(elements.mark3El, "—");
            setText(elements.mark2El, "—");
            setText(elements.creditEl, "—");
            setText(elements.interimEl, "—");
            setText(elements.currentDaysEl, "—");
            setText(elements.testDaysEl, "—");
            setText(elements.interimDaysEl, "—");
            setText(elements.homeworkTimeEl, "—");

            const emptyMsg =
                rules?.lastError ||
                "Данные ещё не загружены";
            setText(elements.updatedLabelEl || elements.metaEl, emptyMsg);
            return;
        }

        setText(elements.mark5El, formatThreshold(rules.mark5));
        setText(elements.mark4El, formatThreshold(rules.mark4));
        setText(elements.mark3El, formatThreshold(rules.mark3));
        setText(elements.mark2El, formatThreshold(rules.mark2));
        setText(elements.creditEl, formatThreshold(rules.creditThreshold));
        setText(elements.interimEl, rules.includeInterim ? "Учитывается" : "Не учитывается");
        setText(elements.currentDaysEl, formatDays(rules.currentMarkDays));
        setText(elements.testDaysEl, formatDays(rules.testMarkDays));
        setText(elements.interimDaysEl, formatDays(rules.interimMarkDays));
        setText(elements.homeworkTimeEl, rules.homeworkBlockedAt || "—");

        const targetStatusEl = elements.updatedLabelEl || elements.metaEl;
        if (targetStatusEl) {
            const stamp = new Date(rules.updatedAt).toLocaleString("ru-RU", {
                day: "2-digit",
                month: "2-digit",
                hour: "2-digit",
                minute: "2-digit"
            });

            if (rules.lastError) {
                targetStatusEl.textContent = `Обновлено ${stamp} (ошибка обновления)`;
            } else {
                targetStatusEl.textContent = `Обновлено ${stamp}`;
            }
        }
    }

    window.MeshJournalStatic = {
        STORAGE_KEY,
        DEFAULT_SCHOOL_MARK_RULES,
        isAccountOverviewPage,
        resolveJournalContextParams,
        normalizeSchoolMarkRules,
        getSchoolMarkRules,
        getSchoolMarkRulesForCalc,
        syncSchoolMarkRules,
        formatThreshold,
        renderSchoolMarkRulesToDom
    };
})();