/** NSC-001B3: private metrics must not consume the shared normal cache. */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const files = path.resolve(__dirname, "..", "app", "js");
const cached = { profileId: "901", academicYearId: "82", periods: [{ items: [] }] };

function harness(incognito) {
    const calls = [];
    const section = { style: {} };
    const window = {
        MeshCore: {
            getCookie() { calls.push("profile"); return cached.profileId; },
            apiFetch() { calls.push("network"); throw new Error("Synthetic tests only"); }
        },
        MeshMetricsAssistant: { getDashboardModel() { calls.push("model"); } }
    };
    const chrome = {
        extension: { inIncognitoContext: incognito },
        storage: {
            local: {
                async get() { calls.push("read"); return { teacherMetrics: cached }; },
                async set() { calls.push("write"); }
            },
            onChanged: { addListener() { calls.push("subscribe"); } }
        }
    };
    const document = { getElementById: () => section };
    const env = vm.createContext({ window, chrome, document, console });
    for (const file of ["teacher-metrics.js", "metrics-ui.js"]) {
        vm.runInContext(fs.readFileSync(path.join(files, file), "utf8"), env, { filename: file });
    }
    return { window, section, calls };
}

test("private metrics cannot read, fetch or update the normal metrics cache", async () => {
    const privateMode = harness(true);
    const metrics = privateMode.window.MeshTeacherMetrics;
    assert.equal(await metrics.getTeacherMetrics(), null);
    assert.equal(await metrics.syncTeacherMetrics(true), null);
    assert.equal(await metrics.setSelectedPeriodIndex(0), null);
    assert.deepEqual(privateMode.calls, []);

    const normal = harness(false);
    assert.equal(await normal.window.MeshTeacherMetrics.getTeacherMetrics(), cached);
    await normal.window.MeshTeacherMetrics.setSelectedPeriodIndex(0, cached.profileId, cached.academicYearId);
    assert.deepEqual(normal.calls, ["read", "read", "write"]);
});

test("normal metrics period updates reject a matching profile from a different year", async () => {
    const normal = harness(false);
    assert.equal(await normal.window.MeshTeacherMetrics.setSelectedPeriodIndex(0, cached.profileId, "83"), null);
    assert.deepEqual(normal.calls, ["read"]);
});

test("normal metrics reload for a new year and discard a response after the context changes", async () => {
    const h = harness(false);
    const context = { profileContext: { profileId: "901", academicYearId: "83" } };
    let active = context;
    h.window.MeshCore = {
        captureApiContext: () => active,
        assertApiContext(expected) { assert.equal(expected, active); },
        async apiFetch(_url, _options, expected) {
            assert.equal(expected, active);
            return { profileId: "901", periods: [] };
        }
    };
    const metrics = h.window.MeshTeacherMetrics;
    assert.equal((await metrics.syncTeacherMetrics()).academicYearId, "83");
    assert.deepEqual(h.calls, ["read", "write"]);

    h.calls.length = 0;
    h.window.MeshCore.apiFetch = async () => {
        active = { profileContext: { profileId: "902", academicYearId: "83" } };
        return { profileId: "901", periods: [] };
    };
    assert.equal(await metrics.syncTeacherMetrics(true), null);
    assert.deepEqual(h.calls, ["read"]);
});

test("private metrics UI does not subscribe, request refresh, or render an injected normal snapshot", async () => {
    const h = harness(true);
    const ui = h.window.MeshMetricsUI;
    ui.initMetricsUI({ onRefreshRequest: () => h.calls.push("refresh") });
    ui.setPageContext({ isMesh: true, forceSync: true });
    await ui.renderDashboard(cached);
    assert.equal(h.section.style.display, "none");
    assert.deepEqual(h.calls, []);
});
