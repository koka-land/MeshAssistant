const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const source = readFileSync(join(__dirname, "../app/js/settings.js"), "utf8");

function harness(initial) {
    let data = initial;
    let tail = Promise.resolve();
    const storage = {
        async get() { return { settings: structuredClone(data) }; },
        async set({ settings }) {
            await new Promise(resolve => setImmediate(resolve));
            data = structuredClone(settings);
        }
    };
    const locks = {
        request(name, write) {
            assert.equal(name, "meshassistant-settings");
            const next = tail.then(write);
            tail = next.catch(() => {});
            return next;
        }
    };
    function open() {
        return vm.runInNewContext(`${source}\nMeshSettings`, { chrome: { storage: { local: storage } }, navigator: { locks } });
    }
    return { open, data: () => data };
}

test("legacy values are read compatibly and unknown fields survive", async () => {
    const h = harness({ themeMode: "auto", highThreshold: "4.2", autoOpenJournalPanel: false, extra: 7 });
    const settings = await h.open().read();
    assert.equal(settings.themeMode, "mesh");
    assert.equal(settings.highThreshold, 4.2);
    assert.equal(settings.lowThreshold, 2.5);
    assert.equal(settings.autoOpenJournalPanel, false);
    assert.equal(settings.extra, 7);
    assert.equal(h.data().themeMode, "auto");
});

test("concurrent saves from two panels keep independent edits and unknown keys", async () => {
    const h = harness({ themeMode: "mesh", absenceRatio: .335, autoOpenJournalPanel: false, extra: { enabled: true } });
    const first = h.open();
    const second = h.open();
    const firstBaseline = await first.read();
    const secondBaseline = await second.read();
    await Promise.all([
        first.updatePanel({ ...firstBaseline, themeMode: "dark" }, firstBaseline),
        second.updatePanel({ ...secondBaseline, lowThreshold: 2.1 }, secondBaseline)
    ]);
    assert.equal(h.data().themeMode, "dark");
    assert.equal(h.data().lowThreshold, 2.1);
    assert.equal(h.data().absenceRatio, .335);
    assert.equal(h.data().autoOpenJournalPanel, false);
    assert.deepEqual(h.data().extra, { enabled: true });
});

test("explicit panel reset resets panel keys and preserves unrelated preferences", async () => {
    const h = harness({ themeMode: "dark", lowThreshold: -7, autoOpenJournalPanel: false, extra: 7 });
    const settings = h.open();
    assert.equal((await settings.read()).lowThreshold, 1);
    await settings.updatePanel(settings.defaults);
    assert.equal(h.data().themeMode, "mesh");
    assert.equal(h.data().lowThreshold, 2.5);
    assert.equal(h.data().autoOpenJournalPanel, false);
    assert.equal(h.data().extra, 7);
});
