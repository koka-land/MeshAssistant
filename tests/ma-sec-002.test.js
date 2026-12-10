const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const app = path.join(__dirname, "..", "app");
const sidepanel = fs.readFileSync(path.join(app, "sidepanel.js"), "utf8");
const metrics = fs.readFileSync(path.join(app, "js", "metrics-ui.js"), "utf8");
const literal = "<b>Синтетический текст</b> & данные";

function sourceBetween(source, start, end) {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from + start.length);
    assert.ok(from >= 0 && to > from);
    return source.slice(from, to);
}

function element(tag = "div") {
    const node = {
        tag, children: [], events: {}, dataset: {}, style: {}, className: "",
        classList: {
            add(name) { node.className += ` ${name}`; },
            toggle(name, enabled) { if (enabled) this.add(name); }
        },
        append(...nodes) { this.children.push(...nodes); },
        appendChild(child) { this.append(child); },
        replaceChildren(...nodes) { this.children = nodes.flatMap(child => child.tag === "#fragment" ? child.children : [child]); },
        setAttribute(name, value) { this[name] = value; },
        addEventListener(name, callback) { this.events[name] = callback; },
        set innerHTML(markup) {
            assert.ok(!markup.includes(literal), "Synthetic text must not reach an HTML parser");
            this.children = [];
            this.markup = markup;
        }
    };
    return node;
}

function panel(extra) {
    return vm.createContext({ document: { createElement: element }, ...extra });
}

test("class-list errors and names remain text and selection works", () => {
    const grid = element();
    const selected = new Set();
    const context = panel({
        skillsClassesGrid: grid, skillsClassesLoading: false, skillsClassesList: [{ className: literal }],
        selectedSkillsClassNames: selected, completedSkillsClassNames: new Set(),
        processAllCheckbox: { checked: true }, updateSkillsStartButtonState() {}
    });
    vm.runInContext(sourceBetween(sidepanel, "function createPanelText", "async function loadSkillsClasses"), context);
    context.renderSkillsClassesGrid(literal);
    assert.equal(grid.children[0].className, "skills-classes-empty");
    assert.equal(grid.children[0].textContent, literal);
    context.renderSkillsClassesGrid();
    let [tile] = grid.children;
    assert.equal(tile.type, "button");
    assert.equal(tile.children[0].textContent, literal);
    assert.equal(tile.children[1].textContent, "класс");
    tile.events.click();
    [tile] = grid.children;
    assert.match(tile.className, /\bis-selected\b/);
    assert.ok(selected.has(literal));
    assert.equal(context.processAllCheckbox.checked, false);
});

test("status labels stay literal and an error can still be dismissed", () => {
    const list = element();
    const entries = new Map([["skills", { title: literal, detail: literal, state: "error" }]]);
    const context = panel({
        assistantsStatusBlock: element(), assistantsStatusList: list, statusEntriesByAssistant: entries,
        syncShortcutStatusDots() {}, clearStatusRemovalTimer() {}
    });
    vm.runInContext(sourceBetween(sidepanel, "function createPanelText", "function renderSkillsClassesGrid"), context);
    vm.runInContext(sourceBetween(sidepanel, "function getStatusIconSvg", "function upsertAssistantStatus"), context);
    vm.runInContext("renderAssistantsStatusBlock()", context);
    const [button, close] = list.children[0].children;
    assert.match(button.children[0].markup, /<svg/);
    assert.equal(button.children[1].children[0].textContent, literal);
    assert.equal(button.children[1].children[1].textContent, literal);
    close.events.click({ stopPropagation() {} });
    assert.equal(entries.size, 0);
    assert.equal(context.assistantsStatusBlock.hidden, true);
});

test("older report summaries render literally and the original ID is passed to the opener", () => {
    const grid = element();
    let opened;
    const context = panel({
        reportsGrid: grid, reportsEmptyState: element(), reportsFooter: element(),
        getAssistantIconSvg: () => "<svg></svg>", getAssistantDisplayName: () => "Учебные умения",
        openReportPage(id) { opened = id; }
    });
    vm.runInContext(sourceBetween(sidepanel, "function createPanelText", "function renderSkillsClassesGrid"), context);
    vm.runInContext(sourceBetween(sidepanel, "function renderReportsGrid", "function resetClearReportsArm"), context);
    context.renderReportsGrid([{ id: "synthetic-1", summary: { classes: literal } }]);
    const [button] = grid.children[0].children;
    assert.equal(button.children[1].children[1].textContent, `Классов обработано: ${literal}`);
    button.events.click();
    assert.equal(opened, "synthetic-1");
});

test("metrics cards and period options render literally with selection metadata intact", async () => {
    const ids = ["metricsPeriodLabel", "metricsPeriodMenu", "metricsMandatoryGrid", "metricsAdditionalGrid"];
    const nodes = Object.fromEntries(ids.map(id => [id, element()]));
    const document = {
        createElement: element, createDocumentFragment: () => element("#fragment"),
        getElementById: id => nodes[id] ?? null
    };
    const card = { arcPct: 20, dotPct: 40, actualText: literal, thresholdText: literal, title: literal, success: true };
    const model = {
        hasData: true, periods: [{ startAt: literal }, { startAt: "2026-01-01" }], selectedPeriodIndex: 1,
        mandatoryCards: [card], additionalCards: [{ ...card, thresholdText: "" }]
    };
    const context = vm.createContext({ document, window: { MeshMetricsAssistant: { getDashboardModel: async () => model } } });
    vm.runInContext(metrics, context);
    context.window.MeshMetricsUI.setPageContext({ isMesh: true });
    await context.window.MeshMetricsUI.renderDashboard();
    const [first, second] = nodes.metricsPeriodMenu.children;
    assert.ok(first.textContent.startsWith(literal));
    assert.equal(first.dataset.periodIndex, "0");
    assert.equal(first["aria-selected"], "false");
    assert.equal(second["aria-selected"], "true");
    const [gauge, caption] = nodes.metricsMandatoryGrid.children[0].children;
    assert.match(gauge.markup, /<svg/);
    assert.deepEqual(gauge.children[0].children.map(node => node.textContent), [literal, literal]);
    assert.equal(caption.textContent, literal);
    assert.equal(nodes.metricsAdditionalGrid.children[0].children[0].children[0].children.length, 1);
});
