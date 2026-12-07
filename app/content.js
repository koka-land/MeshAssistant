(() => {
    if (window.meshRobotControllerLoaded) return;
    window.meshRobotControllerLoaded = true;

    const {
        getSettings,
        captureApiContext,
        assertApiContext,
        requireApiProfile,
        safeApiMessage,
        saveReportToHistory,
        sendPanelUpdate,
        detectJournalContext,
        reportJournalContext,
        closeOpenModalsOnStop
    } = window.MeshCore;

    async function loadSchoolRules() {
        if (!window.MeshJournalStatic) return null;
        return (
            (await window.MeshJournalStatic.syncSchoolMarkRules(false)) ||
            (await window.MeshJournalStatic.getSchoolMarkRules()) ||
            null
        );
    }

    async function runRobot(assistantId, options = {}) {
        if (window.isMeshRobotRunning) return;

        const assistant = window.MeshAssistants?.[assistantId];
        if (!assistant) {
            console.error(`[МЭШ Ассистент] Неизвестный ассистент: ${assistantId}`);
            return;
        }

        const { forceRecalc = false, selectedClasses = [] } = options;
        window.isMeshRobotRunning = true;
        window.meshRobotStopRequested = false;
        window.meshRobotPaused = false;

        const globalStats = { processed: 0, alreadySet: 0, skipped: 0, classes: 0 };
        const allReportItems = [];

        try {
            const context = captureApiContext();
            requireApiProfile(options.profileContext, context);
            const settings = await getSettings();
            const schoolRules = await loadSchoolRules();
            assertApiContext(context);

            const classesQueue = Array.isArray(selectedClasses) && selectedClasses.length > 0
                ? selectedClasses
                : null;

            if (classesQueue) {
                for (const cls of classesQueue) {
                    if (window.meshRobotStopRequested) break;

                    const className = cls.className || "Класс";
                    const groupIds = Array.isArray(cls.groupIds) ? cls.groupIds : [];
                    let classAborted = false;

                    for (const groupId of groupIds) {
                        if (window.meshRobotStopRequested) {
                            classAborted = true;
                            break;
                        }

                        const stats = await assistant.processAPI(
                            forceRecalc,
                            className,
                            settings,
                            schoolRules,
                            groupId,
                            context
                        );

                        globalStats.processed += stats.processed;
                        globalStats.alreadySet += stats.alreadySet;
                        globalStats.skipped += stats.skipped;

                        if (Array.isArray(stats.items)) {
                            allReportItems.push(...stats.items);
                        }

                        if (stats.aborted || window.meshRobotStopRequested) {
                            classAborted = true;
                            break;
                        }
                    }

                    if (!classAborted) {
                        globalStats.classes++;
                        sendPanelUpdate({
                            type: "skills_class_done",
                            profileContext: context.profileContext,
                            assistantId,
                            className
                        });
                    } else {
                        break;
                    }
                }
            } else {
                const dropdownWrapper = document.querySelector('[data-test-component="leftControlHeadSelectGroup-selectSingleWrapper"]');
                const currentClass = dropdownWrapper ? dropdownWrapper.textContent.trim() : "Текущий класс";

                const stats = await assistant.processAPI(forceRecalc, currentClass, settings, schoolRules, null, context);

                globalStats.processed += stats.processed;
                globalStats.alreadySet += stats.alreadySet;
                globalStats.skipped += stats.skipped;
                globalStats.classes++;

                if (Array.isArray(stats.items)) {
                    allReportItems.push(...stats.items);
                }

                if (!stats.aborted && !window.meshRobotStopRequested) {
                    sendPanelUpdate({
                        type: "skills_class_done",
                        profileContext: context.profileContext,
                        assistantId,
                        className: currentClass
                    });
                }
            }

            let reportStorageError = false;
            if (allReportItems.length > 0) {
                const disputedCount = allReportItems.filter(i => i.disputed).length;
                const result = await saveReportToHistory({
                    assistantId: assistantId || "skills",
                    createdAt: new Date().toISOString(),
                    assistant: assistant.title || assistantId,
                    mode: "background",
                    stopped: Boolean(window.meshRobotStopRequested),
                    summary: {
                        classes: globalStats.classes,
                        success: globalStats.processed,
                        skipped: globalStats.alreadySet,
                        noData: globalStats.skipped,
                        errors: 0,
                        disputed: disputedCount
                    },
                    items: allReportItems
                }, context);
                reportStorageError = !result?.ok;
            }

            const summaryText =
                `Классов пройдено: ${globalStats.classes}\n` +
                `Успешно обработано: ${globalStats.processed}\n` +
                `Пропущено (уже стоят): ${globalStats.alreadySet}\n` +
                `Нет данных: ${globalStats.skipped}` +
                (reportStorageError ? "\nНе удалось сохранить отчёт в локальном хранилище." : "");

            if (window.meshRobotStopRequested) {
                sendPanelUpdate({
                    type: "finish",
                    assistantId,
                    title: "Остановлено пользователем",
                    summary: summaryText,
                    isError: false,
                    isStopped: true,
                    ...(reportStorageError && { reportErrorCode: "REPORT_STORAGE_ERROR" }),
                    showReload: globalStats.processed > 0
                });
            } else {
                sendPanelUpdate({
                    type: "finish",
                    assistantId,
                    title: reportStorageError ? "Обработка завершена, отчёт не сохранён" : "Готово!",
                    summary: summaryText,
                    isError: reportStorageError,
                    ...(reportStorageError && { reportErrorCode: "REPORT_STORAGE_ERROR" }),
                    showReload: true
                });
            }
        } catch (err) {
            const summary = safeApiMessage(err);
            console.error("[МЭШ Ассистент]", summary);
            sendPanelUpdate({
                type: "error",
                assistantId,
                title: "Произошла ошибка",
                summary,
                isError: true,
                showReload: false
            });
        } finally {
            window.isMeshRobotRunning = false;
            window.meshRobotStopRequested = false;
            window.meshRobotPaused = false;
        }
    }

    chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
        const action = request?.action || request?.payload?.action;
        const data = request?.payload || request || {};

        if (action === "sync_school_mark_rules") {
            Promise.resolve(window.MeshJournalStatic?.syncSchoolMarkRules(Boolean(data.force)))
                .then(rules => sendResponse?.({ ok: true, rules }))
                .catch(err => sendResponse?.({ ok: false, error: safeApiMessage(err) }));
            return true;
        }

        if (action === "preview_no_homework") {
            if (window.meshNoHomeworkReadPending) {
                sendResponse?.({ ok: false, code: "BUSY" });
                return false;
            }
            window.meshNoHomeworkReadPending = true;
            (async () => {
                const context = captureApiContext();
                requireApiProfile(data.profileContext, context);
                const today = globalThis.MeshSubjectContext.getMoscowScheduleTime(Date.now()).date;
                const guard = () => {
                    assertApiContext(context);
                    if (globalThis.MeshSubjectContext.getMoscowScheduleTime(Date.now()).date !== today) {
                        throw Object.assign(new Error("CONTEXT_CHANGED"), { code: "CONTEXT_CHANGED" });
                    }
                };
                const preview = await window.MeshNoHomeworkRead.readPreview({
                    profileContext: context.profileContext, today, guard,
                    read: url => window.MeshCore.apiFetch(url, { method: "GET" }, context),
                    onProgress: progress => {
                        guard();
                        if (typeof data.readId !== "string" || !/^[0-9a-f-]{36}$/i.test(data.readId)) return;
                        try {
                            chrome.runtime.sendMessage({ target: "no_homework_progress", readId: data.readId, progress }).catch(() => {});
                        } catch { /* Closing the panel does not change the read result. */ }
                    }
                });
                guard();
                sendResponse?.({ ok: true, profileContext: context.profileContext, preview });
            })().catch(err => sendResponse?.({
                ok: false, code: err?.code || "READ_FAILED",
                ...(err?.code === "API_HTTP_ERROR" && Number.isInteger(err.status) && { status: err.status })
            })).finally(() => { window.meshNoHomeworkReadPending = false; });
            return true;
        }

        if (action === "fetch_skills_classes") {
            if (!window.MeshAssistants?.skills?.fetchTeacherClasses) {
                sendResponse?.({ ok: false, error: "Модуль умений не загружен. Обновите страницу МЭШ." });
                return false;
            }
            (async () => {
                const context = captureApiContext();
                requireApiProfile(data.profileContext, context);
                const classes = await window.MeshAssistants.skills.fetchTeacherClasses(context);
                assertApiContext(context);
                sendResponse?.({ ok: true, classes, profileContext: context.profileContext });
            })().catch(err => sendResponse?.({ ok: false, error: safeApiMessage(err) }));
            return true;
        }

        if (action === "start") {
            runRobot(data.assistantId || "skills", {
                forceRecalc: data.forceRecalc,
                processAll: data.processAll,
                selectedClasses: data.selectedClasses,
                profileContext: data.profileContext
            });
            sendResponse?.({ ok: true });
        } else if (action === "pause") {
            if (window.isMeshRobotRunning) {
                window.meshRobotPaused = true;
                sendPanelUpdate({ type: "paused", isPaused: true });
            }
        } else if (action === "resume") {
            window.meshRobotPaused = false;
            sendPanelUpdate({ type: "paused", isPaused: false });
        } else if (action === "stop") {
            window.meshRobotStopRequested = true;
            window.meshRobotPaused = false;
            closeOpenModalsOnStop();
        } else if (action === "check_context") {
            const ctx = detectJournalContext();
            sendResponse?.({
                ...ctx,
                url: window.location.href
            });
            return true;
        } else if (action === "sync_teacher_metrics") {
            window.MeshTeacherMetrics?.syncTeacherMetrics?.(Boolean(data.force));
        } else if (action === "fetch_today_schedule") {
            if (!window.MeshLessons?.syncTodaySchedule) {
                sendResponse?.({ ok: false, error: "Модуль расписания не загружен. Обновите страницу МЭШ." });
                return false;
            }
            window.MeshLessons.syncTodaySchedule(data.profileContext ?? null).then(res => sendResponse?.(res));
            return true;
        } else if (action === "start_lessons") {
            if (!window.MeshLessons?.prepareAndStartLessons) {
                sendResponse?.({ ok: false, error: "Модуль запуска уроков не загружен. Обновите страницу МЭШ." });
                return false;
            }
            window.MeshLessons.prepareAndStartLessons({ ...data, scheduleDate: data.scheduleDate ?? "" }).then(res => sendResponse?.(res));
            return true;
        } else if (action === "pause_lessons") {
            window.MeshLessons?.pauseRun?.();
        } else if (action === "resume_lessons") {
            window.MeshLessons?.resumeRun?.();
        } else if (action === "stop_lessons") {
            window.MeshLessons?.stopRun?.();
        }
    });

    reportJournalContext(true);
    window.MeshTeacherMetrics?.syncTeacherMetrics?.(false);
})();
