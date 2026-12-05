"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { readControl } = require("./control.cjs");

const vendor = path.join(__dirname, "vendor");
fs.mkdirSync(vendor, { recursive: true });
for (const file of ["js/subject-context.js", "js/assistants/lessons.js", "js/lessons-ui.js", "content.js", "css/lessons.css"]) {
    fs.writeFileSync(path.join(vendor, path.basename(file)), readControl(file));
}
console.log("MA-TEST-001: пять локальных ресурсов cdcdd30 готовы.");
