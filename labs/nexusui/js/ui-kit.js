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

// Keep both screens and each assistant mounted so native form state survives navigation.
const navigation = document.getElementById("kit-navigation");
const assistantMenu = document.getElementById("kit-assistant-menu");
const assistantWorkspace = document.getElementById("kit-assistant-workspace");
const assistantTitle = document.getElementById("kit-assistant-title");
const assistantPanels = [...assistantWorkspace.querySelectorAll("[data-kit-workspace]")];
let activeAssistantButton = null;
assistantMenu.addEventListener("click", event => {
    const button = event.target.closest("[data-kit-assistant]");
    if (!button) return;
    const panel = assistantPanels.find(item => item.dataset.kitWorkspace === button.dataset.kitAssistant);
    if (!panel) return;

    activeAssistantButton = button;
    assistantPanels.forEach(item => { item.inert = item !== panel; });
    assistantTitle.textContent = button.textContent.trim();
    assistantWorkspace.inert = false;
    navigation.dataset.view = "workspace";
    assistantTitle.focus({ preventScroll: true });
    assistantMenu.inert = true;
});
document.getElementById("kit-assistant-back").addEventListener("click", () => {
    assistantMenu.inert = false;
    navigation.dataset.view = "menu";
    activeAssistantButton?.focus({ preventScroll: true });
    assistantWorkspace.inert = true;
});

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

/* Native modal behavior; no production data or storage. */
const dialogFeedback = document.getElementById("kit-dialog-feedback");
document.querySelectorAll("[data-kit-open-dialog]").forEach((button) => {
    button.addEventListener("click", () => {
        const dialog = document.getElementById(button.dataset.kitOpenDialog);
        if (!dialog || dialog.open) return;
        if (typeof dialog.showModal !== "function") {
            dialogFeedback.textContent = "Этот браузер не поддерживает модальные окна.";
            return;
        }
        // Reset the previous result and unsaved sample form values.
        dialog.returnValue = "";
        dialog.querySelector("form")?.reset();
        dialog.showModal();
    });
});
document.querySelectorAll("[data-kit-dialog]").forEach((dialog) => {
    dialog.addEventListener("close", () => {
        const messages = {
            acknowledge: "Окно закрыто.",
            cancel: "Действие отменено. Данные не изменены.",
            confirm: "Подтверждение получено. Реальные данные не удалены.",
            apply: "Пример настроек применён. Данные приложения не изменены."
        };
        dialogFeedback.textContent = messages[dialog.returnValue] || messages.cancel;
    });
});

/* Manual demonstration, not an actual operation. */
const progressSlider = document.getElementById("kit-progress-slider");
const progressExample = document.getElementById("kit-progress");
const progressOutput = document.getElementById("kit-progress-value");
function syncProgressExample() {
    const value = progressSlider.valueAsNumber;
    progressExample.value = value;
    progressExample.textContent = `${value}%`;
    progressOutput.value = `${value}%`;
}
progressSlider.addEventListener("input", syncProgressExample);
syncProgressExample();

/* Replay an optional one-shot visual reveal. The numerical data never changes. */
const gaugeSamples = document.getElementById("kit-gauge-samples");
const sampleGauges = gaugeSamples.querySelectorAll("[data-kit-gauge]");
function playGaugeSamples() {
    sampleGauges.forEach(gauge => gauge.classList.remove("kgc-gauge--animate"));
    // Flush removal before reapplying the animation class, including rapid replay.
    void gaugeSamples.offsetWidth;
    sampleGauges.forEach(gauge => gauge.classList.add("kgc-gauge--animate"));
}
let gaugeObserver = null;
if ("IntersectionObserver" in window) {
    gaugeObserver = new IntersectionObserver(entries => {
        if (!entries.some(entry => entry.isIntersecting)) return;
        gaugeObserver.disconnect();
        playGaugeSamples();
    }, { threshold: .1 });
    gaugeObserver.observe(gaugeSamples);
}
document.getElementById("kit-gauge-replay").addEventListener("click", () => {
    gaugeObserver?.disconnect();
    playGaugeSamples();
});
