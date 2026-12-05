"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const checksums = require("./control-sha256.json");

const embedded = path.resolve(__dirname, "../../app");
const app = fs.existsSync(path.join(embedded, "manifest.json"))
    ? embedded
    : path.resolve(__dirname, "../MeshAssistant-acceptance-cdcdd30/app");

function readControl(file) {
    const data = fs.readFileSync(path.join(app, file));
    const digest = value => createHash("sha256").update(value).digest("hex");
    if (digest(data) === checksums[file]) return data;
    // A Windows Git checkout may represent the pinned text blobs with CRLF.
    const lf = Buffer.from(data.toString("utf8").replace(/\r\n/g, "\n"), "utf8");
    if (digest(lf) === checksums[file]) return lf;
    throw new Error("Стенд требует исходный снимок cdcdd30: " + file);
}

for (const file of Object.keys(checksums)) readControl(file);
module.exports = { app, readControl };
