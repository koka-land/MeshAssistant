const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../app/js/report.js"), "utf8");

test("NUI-REPORT-001 uses the shared theme for any stored report style and restores print groups", async () => {
    for (const reportStyle of ["editorial", "swiss", "bw", "calm", undefined]) {
        await verifyReport(reportStyle);
    }
});

async function verifyReport(reportStyle) {
    const attributes = new Map(), callbacks = new Map(), elements = new Map();
    const groups = [{ open: true }, { open: false }];
    function element(id) {
        if (!elements.has(id)) elements.set(id, {
            checked: false, value: "", innerHTML: "",
            addEventListener() {},
            closest() { return { hidden: false }; },
            classList: { toggle() {}, remove() {} }
        });
        return elements.get(id);
    }
    const context = vm.createContext({
        URLSearchParams,
        window: {
            location: { search: "" },
            addEventListener(event, callback) { callbacks.set(event, callback); }
        },
        document: {
            getElementById: element,
            documentElement: { setAttribute(key, value) { attributes.set(key, value); } },
            querySelectorAll(selector) {
                assert.equal(selector, "#reportContent details:not([open])");
                return groups.filter(group => !group.open);
            }
        },
        chrome: {
            storage: { local: {
                async get(key) {
                    assert.equal(key, "settings");
                    return { settings: { themeMode: "dark" }, reportStyle };
                },
                async set() { assert.fail("Obsolete style preferences must not be rewritten."); }
            } },
            runtime: {
                onMessage: { addListener() {} },
                sendMessage(message, callback) { callback({ ok: true, reports: [] }); }
            }
        }
    });
    vm.runInContext(fs.readFileSync(path.join(__dirname, "../app/js/settings.js"), "utf8"), context);
    vm.runInContext(source, context);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(attributes.get("data-theme"), "dark");
    assert.equal(attributes.has("data-style"), false);
    assert.equal(elements.has("styleSelect"), false);
    callbacks.get("beforeprint")();
    callbacks.get("beforeprint")();
    assert.deepEqual(groups.map(group => group.open), [true, true]);
    callbacks.get("afterprint")();
    assert.deepEqual(groups.map(group => group.open), [true, false]);
}
