const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../js/report.js"), "utf8");

test("NUI-REPORT-001 migrates editorial and restores closed groups after printing", async () => {
    const attributes = new Map(), writes = [], callbacks = new Map(), elements = new Map();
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
        MeshSettings: { normalize: () => ({ themeMode: "light" }) },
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
                async get() { return { reportStyle: "editorial" }; },
                async set(value) { writes.push(value.reportStyle); }
            } },
            runtime: {
                onMessage: { addListener() {} },
                sendMessage(message, callback) { callback({ ok: true, reports: [] }); }
            }
        }
    });
    vm.runInContext(source, context);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(writes, ["calm"]);
    assert.equal(attributes.get("data-style"), "calm");
    assert.equal(element("styleSelect").value, "calm");
    callbacks.get("beforeprint")();
    callbacks.get("beforeprint")();
    assert.deepEqual(groups.map(group => group.open), [true, true]);
    callbacks.get("afterprint")();
    assert.deepEqual(groups.map(group => group.open), [true, false]);
});
