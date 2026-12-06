import assert from "node:assert/strict";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const lab = realpathSync(fileURLToPath(new URL(".", import.meta.url)));

function localResource(reference, parent) {
    assert.match(reference, /^[\w./-]+$/, "Use a relative local URL");
    assert.ok(!reference.startsWith("/"), "Absolute paths are outside the lab");
    const file = realpathSync(resolve(dirname(parent), reference));
    const localPath = relative(lab, file);
    assert.ok(localPath && localPath !== ".." && !localPath.startsWith(`..${sep}`),
        "The resource must stay inside the lab");
    return file;
}

test("all scripts, stylesheets, imports and fonts resolve within the lab", () => {
    const index = resolve(lab, "index.html");
    const visited = new Set([index]);
    function visit(file, pattern) {
        const source = readFileSync(file, "utf8");
        for (const [, reference] of source.matchAll(pattern)) {
            const resource = localResource(reference, file);
            if (visited.has(resource)) continue;
            visited.add(resource);
            if (resource.endsWith(".css")) visit(resource, /url\(\s*["']?([^)"'\s]+)/g);
        }
    }
    visit(index, /\b(?:src|href)=["']([^"']+)["']/g);
    assert.equal(visited.size, 26);
    assert.equal([...visited].filter(file => file.endsWith(".woff2")).length, 3);
    assert.equal([...visited].filter(file => file.endsWith(".js")).length, 1);
});

test("remote, absolute and escaping dependencies are rejected", () => {
    const index = resolve(lab, "index.html");
    for (const reference of ["https://example.invalid/a.css", "//example.invalid/a.css",
        "/a.css", "../"]) {
        assert.throws(() => localResource(reference, index), assert.AssertionError);
    }
});
