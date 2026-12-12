/** NSC-001B3: private metrics must not consume the shared normal cache. */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const files = path.resolve(__dirname, "..", "app", "js");
const cached = { profileId: "901", periods: [{ items: [] }] };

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
    await normal.window.MeshTeacherMetrics.setSelectedPeriodIndex(0);
    assert.deepEqual(normal.calls, ["read", "read", "write"]);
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
