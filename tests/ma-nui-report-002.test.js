const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../app/js/report.js"), "utf8");

async function createReportHarness() {
    const elements = new Map();
    function element(id) {
        if (!elements.has(id)) elements.set(id, {
            checked: false, value: "", innerHTML: "", textContent: "",
            addEventListener() {},
            closest() { return { hidden: false }; },
            classList: { toggle() {}, remove() {} }
        });
        return elements.get(id);
    }
    const context = vm.createContext({
        URLSearchParams,
        window: { location: { search: "" }, addEventListener() {} },
        document: { getElementById: element, documentElement: { setAttribute() {} } },
        chrome: {
            storage: { local: { async get() { return {}; } } },
            runtime: {
                onMessage: { addListener() {} },
                sendMessage(message, callback) { callback({ ok: true, reports: [] }); }
            }
        }
    });
    vm.runInContext(fs.readFileSync(path.join(__dirname, "../app/js/settings.js"), "utf8"), context);
    vm.runInContext(source, context);
    await new Promise(resolve => setImmediate(resolve));
    return {
        load(items) {
            context.fixture = { assistantId: "skills", createdAt: "2026-12-08", items,
                summary: { classes: new Set(items.map(item => item.className)).size, success: 2, disputed: 1 } };
            vm.runInContext("currentReport = fixture; renderClassFilter();", context);
        },
        render({ className = "", disputed = false } = {}) {
            element("classFilter").value = className;
            element("onlyDisputedToggle").checked = disputed;
            vm.runInContext("renderReport();", context);
            return {
                meta: element("reportMeta").textContent,
                statistics: element("reportSummary").innerHTML,
                content: element("reportContent").innerHTML,
                classOptions: element("classFilter").innerHTML
            };
        }
    };
}

const row = (className, subjectId, subjectName, groupId, student, studentRef, disputed = false) => ({
    className, subjectId, subjectName, groupId, student, studentRef, disputed, status: "success"
});

test("NUI-REPORT-002 renders one class, one subject and one roster", async () => {
    const h = await createReportHarness();
    h.load([row("Класс А", 31, "Предмет А", 91, "Образец 1", 1)]);
    const result = h.render();
    assert.match(result.content, /Класс А[\s\S]*Предмет А[\s\S]*Образец 1/);
    assert.equal(result.content.match(/<table/g).length, 1);
    assert.doesNotMatch(result.content, /Группа 1/);
    assert.match(result.content, /skills-report-class" >/);
    assert.match(result.content, /skills-report-subject" >/);
    assert.match(result.meta, /1 запись · Уникальных учеников: 1/);
});

test("NUI-REPORT-002 separates groups and classes, counts unique references and keeps both filters", async () => {
    const h = await createReportHarness();
    h.load([
        row("Класс А", 31, "Предмет А", 91, "Образец 1", 1),
        row("Класс А", 31, "Предмет А", 91, "Совпадающее имя", 2),
        row("Класс А", 31, "Предмет А", 92, "Образец 1", 1, true),
        row("Класс А", 31, "Предмет А", 92, "Другой состав", 3),
        row("Класс А", 32, "Предмет Б", 93, "Образец 1", 1),
        row("Класс Б", 31, "Предмет А", 94, "Совпадающее имя", 4)
    ]);
    const result = h.render();
    assert.equal(result.content.match(/<table/g).length, 4);
    assert.equal(result.content.match(/>Предмет А</g).length, 2);
    assert.match(result.content, /Предмет А[\s\S]*Группа 1[\s\S]*Группа 2[\s\S]*Другой состав[\s\S]*Предмет Б/);
    assert.match(result.meta, /6 записей · Уникальных учеников: 4/);
    assert.match(result.statistics, /Записей выставлено/);
    assert.match(result.classOptions, /Класс А[\s\S]*Класс Б/);
    assert.doesNotMatch(result.content, /[0-9]+ уч[.]/);

    const classB = h.render({ className: "Класс Б" });
    assert.match(classB.content, /Класс Б/);
    assert.doesNotMatch(classB.content, /Класс А|Предмет Б/);
    const disputed = h.render({ className: "Класс А", disputed: true });
    assert.equal(disputed.content.match(/<tr class=/g).length, 1);
    assert.match(disputed.content, /Группа 2 · 1 запись/);
    assert.match(disputed.content, /skills-report-class" open>/);
    assert.match(disputed.content, /skills-report-subject" open>/);
    assert.doesNotMatch(disputed.content, /Группа 1|Другой состав|Предмет Б/);
});

test("NUI-REPORT-002 uses no guessed name or unique count for historical records", async () => {
    const h = await createReportHarness();
    h.load([
        { className: "Архивный класс", student: "Повторяющееся имя", status: "success" },
        { className: "Архивный класс", student: "Повторяющееся имя", status: "skipped" },
        row("Архивный класс", 41, "<Синтетический предмет>", 61, "Образец 1", 1)
    ]);
    const result = h.render();
    assert.match(result.content, /Предмет не указан/);
    assert.match(result.content, /&lt;Синтетический предмет&gt;/);
    assert.match(result.meta, /3 записи/);
    assert.doesNotMatch(result.meta, /Уникальных/);
    assert.equal(result.content.match(/Повторяющееся имя/g).length, 2);
    assert.equal(result.content.match(/<table/g).length, 2);
});
