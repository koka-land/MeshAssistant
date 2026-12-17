(() => {
    const scope = {
        profileId: 7, academicYearId: 12, subjectId: 41, classLevelId: 8,
        groupId: 52, planId: 63, lessonId: 74, sessionId: "fixture-a"
    };
    const units = [{ id: 101, programIds: [201] }, { id: 102, programIds: [202] }];
    const example = { kind: "synthetic-cdz", title: "Условия в алгоритмах", scope, units };
    const unrelated = [
        { subjectId: 42 }, { classLevelId: 9 }, { planId: 64 }, { sessionId: "fixture-b" }
    ].map(fields => ({ ...example, title: "Чужой материал", scope: { ...scope, ...fields } }));
    const messages = {
        MATCHES_FOUND: "Найдены подходящие ЦДЗ.",
        NO_MATCHES: "В заданном контексте подходящих ЦДЗ нет.",
        CONTEXT_MISMATCH: "Каталог относится к другому контексту.",
        DIDACTIC_UNITS_UNVERIFIED: "Нет подтверждённых дидактических единиц."
    };

    const navigation = document.querySelectorAll("[data-mode]");
    for (const button of navigation) {
        button.addEventListener("click", () => {
            for (const item of navigation) item.setAttribute("aria-pressed", String(item === button));
            const issue = button.dataset.mode === "issue";
            document.getElementById("diagnostics").hidden = !issue;
            document.getElementById("pending").hidden = issue;
        });
    }

    document.getElementById("search").addEventListener("click", () => {
        const scenario = document.getElementById("scenario").value;
        const request = { scope, units: scenario === "units" ? [] : units };
        const catalogue = {
            scope: scenario === "session" ? { ...scope, sessionId: "fixture-b" } : scope,
            items: scenario === "none" ? unrelated : [...unrelated, example]
        };

        const { code, matches } = globalThis.MeshCdzDiagnostics.pick(request, catalogue);
        document.getElementById("result").textContent = messages[code] || "Недостаточно данных для поиска.";
        const list = document.getElementById("matches");
        list.replaceChildren();
        for (const match of matches) {
            const row = document.createElement("li");
            row.textContent = match.title + " · ДЕ " + match.didacticIds.join(", ");
            list.append(row);
        }
    });
})();
