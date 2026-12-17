const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const app = path.join(__dirname, '../app');
const read = file => fs.readFileSync(path.join(app, file), 'utf8');

test('Store build keeps CDZ statistics but has no CDZ assistant or preview', () => {
    assert.doesNotMatch(read('sidepanel.html') + read('sidepanel.js') + read('background.js'), /cdz|ЦДЗ/i);
    assert.match(read('js/assistants/metrics.js'), /title: "ЦДЗ"/);
    assert.deepEqual(fs.readdirSync(app, {recursive:true}).filter(file => /cdz/i.test(file)), []);
});

test('Panel, worker and extension entry points resolve inside app', () => {
    const m = JSON.parse(read('manifest.json'));
    const entries = [
        ...Object.values(m.icons), m.side_panel.default_path, m.background.service_worker,
        ...m.content_scripts.flatMap(entry => entry.js),
        ...[...read('background.js').matchAll(/importScripts\("([^"]+)"/g)].map(match => match[1])
    ];
    for (const page of ['sidepanel.html','report.html']) {
        for (const [, file] of read(page).matchAll(/<(?:script|link)\b[^>]*(?:src|href)="([^"]+)"/g)) {
            entries.push(file);
        }
    }
    for (const file of entries) assert.ok(fs.existsSync(path.join(app, file)), file);
});
