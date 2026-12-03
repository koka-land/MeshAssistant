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

/* Laboratory-only behavior. Core components use native HTML. */
document.getElementById("kit-indeterminate").indeterminate = true;

const emailExample = document.getElementById("kit-invalid");
const emailHint = document.getElementById("kit-invalid-hint");
function syncEmailExample() {
    const invalid = !emailExample.validity.valid;
    emailExample.setAttribute("aria-invalid", String(invalid));
    emailHint.textContent = invalid ? "Нужен корректный email." : "Формат корректен.";
    emailHint.className = invalid ? "kgc-field__error" : "kgc-field__hint";
}
emailExample.addEventListener("input", syncEmailExample);
syncEmailExample();

const range = document.getElementById("kit-range");
const rangeValue = document.getElementById("kit-range-value");
function syncRange() {
    rangeValue.value = `${range.value}%`;
}
range.addEventListener("input", syncRange);
syncRange();

document.querySelectorAll("[data-kit-stepper]").forEach((group) => {
    const field = group.querySelector("input[type=number]");
    const buttons = group.querySelectorAll("[data-step]");
    const hint = document.getElementById(field.getAttribute("aria-describedby"));
    function syncStepper() {
        const value = field.valueAsNumber;
        const invalid = !Number.isFinite(value) || !field.validity.valid;
        field.setAttribute("aria-invalid", String(invalid));
        hint.textContent = invalid ? "Введите целое число от 0 до 10." :
            "Можно вводить число, использовать стрелки или кнопки.";
        hint.className = invalid ? "kgc-field__error" : "kgc-field__hint";
        buttons.forEach((button) => {
            const direction = Number(button.dataset.step);
            button.disabled = field.disabled || field.readOnly || invalid ||
                (direction < 0 ? value <= Number(field.min) : value >= Number(field.max));
        });
    }
    buttons.forEach((button) => {
        button.addEventListener("click", () => {
            if (button.disabled) return;
            if (Number(button.dataset.step) < 0) field.stepDown();
            else field.stepUp();
            field.dispatchEvent(new Event("input", { bubbles: true }));
            field.dispatchEvent(new Event("change", { bubbles: true }));
        });
    });
    field.addEventListener("input", syncStepper);
    field.addEventListener("change", syncStepper);
    syncStepper();
});
