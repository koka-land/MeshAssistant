// NSC-LAB-001: synthetic local server. Binds to 127.0.0.1 only. No MESH, no real data.
const http = require("node:http");

const PORT = 8765;
const HOST = "127.0.0.1";

const PAGE = `<!doctype html><meta charset="utf-8"><title>lab page</title>
<pre id="out">loading…</pre>
<script>
fetch("/echo", { credentials: "include" })
  .then(r => r.json())
  .then(j => { document.getElementById("out").textContent = JSON.stringify({ tab: j }, null, 2); })
  .catch(e => { document.getElementById("out").textContent = "error: " + e; });
</script>`;

function cookieValue(header = "") {
    const match = /(?:^|;\s*)lab_sess=([^;]*)/.exec(header);
    return match ? match[1] : null;
}

const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://${HOST}:${PORT}`);

    if (url.pathname === "/set") {
        const value = url.searchParams.get("v") || "";
        if (!/^[a-z0-9-]{1,32}$/.test(value)) {
            res.writeHead(400, { "Content-Type": "text/plain" });
            res.end("bad value");
            return;
        }
        res.writeHead(200, {
            "Content-Type": "text/plain",
            "Set-Cookie": `lab_sess=${value}; Path=/; SameSite=None; Secure`
        });
        res.end("set lab_sess=" + value);
        return;
    }

    if (url.pathname === "/clear") {
        res.writeHead(200, {
            "Content-Type": "text/plain",
            "Set-Cookie": "lab_sess=; Path=/; Max-Age=0; SameSite=None; Secure"
        });
        res.end("cleared");
        return;
    }

    if (url.pathname === "/page") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(PAGE);
        return;
    }

    if (url.pathname === "/echo") {
        const origin = req.headers.origin || "";
        const headers = {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
            "Access-Control-Allow-Credentials": "true",
            "Access-Control-Allow-Origin": origin || `http://${HOST}:${PORT}`,
            "Vary": "Origin"
        };
        res.writeHead(200, headers);
        res.end(JSON.stringify({
            cookie: cookieValue(req.headers.cookie),
            origin,
            userAgent: req.headers["user-agent"] || ""
        }));
        return;
    }

    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("not found");
});

server.listen(PORT, HOST, () => {
    console.log(`NSC-LAB-001 server: http://${HOST}:${PORT}`);
});
