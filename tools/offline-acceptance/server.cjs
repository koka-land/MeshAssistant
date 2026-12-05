"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { cases, createScenario } = require("./functional.cjs");

const files = {
    "/": ["functions.html", "text/html"],
    "/functions.js": ["functions.js", "text/javascript"],
    "/stand.css": ["stand.css", "text/css"]
};
let scenario;
let busy = false;
let origin;

const server = http.createServer(async (req, res) => {
    res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    function json(status, data) {
        res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(data));
    }

    if ("http://" + req.headers.host !== origin) return json(403, { status: "LOCAL_HOST_REQUIRED" });
    if (req.method === "GET" && Object.hasOwn(files, req.url)) {
        const [file, type] = files[req.url];
        res.writeHead(200, { "Content-Type": type + "; charset=utf-8" });
        fs.createReadStream(path.join(__dirname, file)).pipe(res);
        return;
    }
    if (req.method === "GET" && req.url === "/cases") return json(200, cases);
    if (req.method !== "POST" || req.url !== "/action") return json(404, { status: "NOT_FOUND" });
    if (req.headers.origin !== origin || req.headers["x-ma-test"] !== "1" ||
        req.headers["content-type"] !== "application/json") return json(403, { status: "LOCAL_ORIGIN_REQUIRED" });
    if (busy) return json(409, { status: "ACTION_IN_PROGRESS" });
    busy = true;
    try {
        let body = "";
        for await (const chunk of req) {
            body += chunk;
            if (body.length > 512) {
                json(413, { status: "INVALID_INPUT" });
                return;
            }
        }
        let input;
        try { input = JSON.parse(body); } catch { return json(400, { status: "INVALID_INPUT" }); }
        if (input?.action === "reset" && Object.hasOwn(cases, input.case)) {
            scenario = { name: input.case, run: createScenario(input.case) };
            return json(200, { ok: true, status: "RESET" });
        }
        if (!scenario || input?.case !== scenario.name || !cases[scenario.name].actions.includes(input.action)) {
            return json(400, { status: "INVALID_ACTION" });
        }
        json(200, await scenario.run(input.action));
    } catch (error) {
        console.error("[MA-TEST] Сбой локального сценария:", error.name);
        json(500, { status: "STAND_ERROR" });
    } finally {
        busy = false;
    }
});

server.listen(0, "127.0.0.1", () => {
    origin = "http://127.0.0.1:" + server.address().port;
    console.log("MA-TEST-002–006 · " + origin + "/");
});
