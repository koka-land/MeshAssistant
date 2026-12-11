const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const app = path.resolve(__dirname, "..", "app");
const sidepanelSource = fs.readFileSync(path.join(app, "sidepanel.js"), "utf8");
const journalSource = fs.readFileSync(path.join(app, "js", "journal-static.js"), "utf8");

// Activation gate: no-homework duplicate-write protection has not been validated in incognito.
// Keep its incognito write operations restricted until a dedicated synthetic review confirms isolation.

function sourceBetween(source, start, end) {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from + start.length);
    assert.ok(from >= 0 && to > from, `Missing source range: ${start}`);
    return source.slice(from, to);
}

function completedMarkerContext({ incognito, initial = [], storage = {} }) {
    const calls = [];
    const profile = { profileId: "901", academicYearId: "82" };
    const context = vm.createContext({
        chrome: {
            extension: { inIncognitoContext: incognito },
            storage: { local: { async set(values) { calls.push(structuredClone(values)); } } }
        },
        SKILLS_COMPLETED_STORAGE_KEY: "skillsCompletedClasses",
        profile,
        skillsProfileContext: profile,
        completedSkillsClassNames: new Set(initial),
        sameProfileContext: (left, right) => left?.profileId === right?.profileId &&
            left?.academicYearId === right?.academicYearId,
        renderSkillsClassesGrid() {}
    });
    vm.runInContext(
        sourceBetween(sidepanelSource, "function completedSkillsKey", "function invalidateSkillsClasses") +
            "globalThis.markCompleted = markSkillsClassCompleted;",
        context
    );
    return { context, calls, profile, storage };
}

test("normal skill completion markers retain the existing local key", async () => {
    const h = completedMarkerContext({ incognito: false });
    await h.context.markCompleted("8A", h.profile);
    assert.equal(h.calls.length, 1);
    assert.deepEqual(h.calls[0], { "skillsCompletedClasses:901:82": ["8A"] });
});

test("incognito skill completion markers stay in memory and never touch local storage", async () => {
    const h = completedMarkerContext({ incognito: true });
    await h.context.markCompleted("8A", h.profile);
    assert.equal(h.calls.length, 0);
    assert.equal(h.context.completedSkillsClassNames.has("8A"), true);
    assert.doesNotMatch(sidepanelSource, /chrome\.storage\.session/);
});

test("sidepanel loads compatible normal marks but keeps private marks ephemeral", async () => {
    const profile = { profileId: "901", academicYearId: "82" };
    const loadFunction = sourceBetween(
        sidepanelSource,
        "async function loadSkillsClasses",
        "skillsClassesRefreshBtn?.addEventListener"
    );
    async function runLoad(incognito, {
        responseProfile = profile,
        storedProfile = profile,
        initialCompleted = ["8B"]
    } = {}) {
        const key = "skillsCompletedClasses:901:82";
        const storageCalls = [];
        const context = vm.createContext({
            chrome: {
                extension: { inIncognitoContext: incognito },
                storage: { local: { async get(query) {
                    storageCalls.push(query);
                    return { [key]: ["8A"] };
                } } }
            },
            globalThis: { MeshSubjectContext: { normalizeProfileContext: value => value } },
            sendMessageToBackground: async () => ({
                ok: true, profileContext: responseProfile, classes: [{ className: "8A" }, { className: "8B" }]
            }),
            sameProfileContext: (left, right) => left?.profileId === right?.profileId &&
                left?.academicYearId === right?.academicYearId,
            renderSkillsClassesGrid() {},
            skillsClassesLoading: false,
            skillsClassesLoaded: false,
            skillsClassesRequest: 0,
            skillsClassesRefreshBtn: { disabled: false },
            skillsProfileContext: storedProfile,
            skillsClassesList: [],
            selectedSkillsClassNames: new Set(),
            completedSkillsClassNames: new Set(initialCompleted),
            processAllCheckbox: { checked: false }
        });
        vm.runInContext(
            `const SKILLS_COMPLETED_STORAGE_KEY = "skillsCompletedClasses";
             function completedSkillsKey(p) { return SKILLS_COMPLETED_STORAGE_KEY + ":" + p.profileId + ":" + p.academicYearId; }
             function isIncognitoPanelContext() { return chrome.extension?.inIncognitoContext !== false; }
             ${loadFunction}
             globalThis.runLoadSkillsClasses = loadSkillsClasses;`,
            context
        );
        await context.globalThis.runLoadSkillsClasses();
        return { context, storageCalls };
    }

    const normal = await runLoad(false);
    assert.equal(normal.storageCalls.length, 1);
    assert.deepEqual(Array.from(normal.context.completedSkillsClassNames), ["8A"]);

    const privatePanel = await runLoad(true);
    assert.equal(privatePanel.storageCalls.length, 0);
    assert.deepEqual(Array.from(privatePanel.context.completedSkillsClassNames), ["8B"]);

    const switchedPrivatePanel = await runLoad(true, {
        responseProfile: { profileId: "902", academicYearId: "82" },
        storedProfile: profile,
        initialCompleted: ["8A"]
    });
    assert.equal(switchedPrivatePanel.storageCalls.length, 0);
    assert.equal(switchedPrivatePanel.context.completedSkillsClassNames.size, 0);
});

test("report history refreshes from normal local and private session changes only in its mode", () => {
    const listenerSource = sourceBetween(
        sidepanelSource,
        "chrome.storage.onChanged.addListener((changes, area) => {",
        "document.querySelectorAll(\".tab-btn\")"
    );
    for (const incognito of [false, true]) {
        let listener;
        let refreshes = 0;
        const context = vm.createContext({
            chrome: {
                extension: { inIncognitoContext: incognito },
                storage: { onChanged: { addListener(fn) { listener = fn; } } }
            },
            refreshLastReportLink() { refreshes++; }
        });
        vm.runInContext(listenerSource, context);

        listener({ reportHistory: { newValue: [] } }, "local");
        assert.equal(refreshes, incognito ? 0 : 1);
        listener({ "meshAssistant:incognito:reportHistory": { newValue: [] } }, "session");
        assert.equal(refreshes, incognito ? 1 : 1);
    }
});

test("journal rules content cache uses memory in private context without content storage.session access", () => {
    assert.match(journalSource, /ephemeralSchoolRulesCache = new Map\(\)/);
    assert.match(journalSource, /chrome\.extension\?\.\s*inIncognitoContext/);
    assert.doesNotMatch(journalSource, /chrome\.storage\.session/);
});
