const mode = chrome.extension?.inIncognitoContext ? "private" : "normal";
const out = document.getElementById("out");

async function call(action) {
    const result = await chrome.runtime.sendMessage({ target: "lab", action, mode });
    out.textContent = JSON.stringify({ page: mode, ...result }, null, 2);
}

document.getElementById("write").addEventListener("click", () => call("write"));
document.getElementById("read").addEventListener("click", () => call("read"));
document.getElementById("pause").addEventListener("click", () => call("pause"));
call("read");
