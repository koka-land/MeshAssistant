const mode = chrome.extension?.inIncognitoContext ? "private" : "normal";
const out = document.getElementById("out");

async function call(action) {
    out.textContent = "loading…";
    try {
        const result = await chrome.runtime.sendMessage({ target: "lab", action });
        if (!result) throw new Error("Worker returned no response");
        out.textContent = JSON.stringify({ page: mode, ...result }, null, 2);
    } catch (error) {
        out.textContent = JSON.stringify({
            page: mode,
            error: error?.message || String(error)
        }, null, 2);
    }
}

document.getElementById("write").addEventListener("click", () => call("write"));
document.getElementById("read").addEventListener("click", () => call("read"));
document.getElementById("pause").addEventListener("click", () => call("pause"));
call("read").catch(error => {
    // Keep an explicit fallback even if rendering the normal error response fails.
    out.textContent = "Probe initialization failed: " + (error?.message || String(error));
});
