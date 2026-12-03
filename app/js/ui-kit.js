"use strict";

const root = document.documentElement;
const themeButtons = document.querySelectorAll("[data-set-theme]");
const allowedThemes = new Set(["light", "mesh", "dark"]);

function setTheme(theme) {
    if (!allowedThemes.has(theme)) return;
    root.dataset.theme = theme;
    themeButtons.forEach((button) => {
        button.setAttribute("aria-pressed", String(button.dataset.setTheme === theme));
    });
}
themeButtons.forEach((button) => {
    button.addEventListener("click", () => setTheme(button.dataset.setTheme));
});
setTheme(allowedThemes.has(root.dataset.theme) ? root.dataset.theme : "mesh");

const feedback = document.getElementById("demo-feedback");
let clickCount = 0;
document.querySelectorAll("[data-demo]").forEach((button) => {
    button.addEventListener("click", () => {
        clickCount += 1;
        feedback.textContent = `Нажата кнопка: ${button.getAttribute("aria-label") || button.textContent.trim()} (${clickCount})`;
    });
});
