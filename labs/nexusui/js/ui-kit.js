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

/* Observe each sample separately so a stacked offscreen chart waits for its own reveal. */
const dataMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const dataSamples = document.querySelectorAll("[data-kit-reveal]");
const dataObserver = "IntersectionObserver" in window
    ? new IntersectionObserver(entries => {
        entries.forEach(entry => {
            if (!entry.isIntersecting || entry.intersectionRatio < .1) return;
            dataObserver.unobserve(entry.target);
            if (!dataMotion.matches) entry.target.classList.add("kgc-data--animate");
        });
    }, { threshold: .1 })
    : null;

dataSamples.forEach(sample => dataObserver?.observe(sample));
dataMotion.addEventListener("change", () => {
    if (!dataMotion.matches) return;
    dataSamples.forEach(sample => sample.classList.remove("kgc-data--animate"));
});

document.querySelectorAll("[data-kit-replay]").forEach(button => {
    button.addEventListener("click", () => {
        if (dataMotion.matches) return;
        const samples = button.closest("section").querySelectorAll("[data-kit-reveal]");
        samples.forEach(sample => {
            dataObserver?.unobserve(sample);
            sample.classList.remove("kgc-data--animate");
        });
        void button.offsetWidth; // Commit removal before restarting an active reveal.
        samples.forEach(sample => {
            if (dataObserver) dataObserver.observe(sample);
            else sample.classList.add("kgc-data--animate");
        });
    });
});

/* Slider changes commit the real value immediately, even during a staged reveal. */
const progressSlider = document.getElementById("kit-progress-slider");
const progressExample = document.getElementById("kit-progress");
const progressScale = progressExample.closest(".kgc-progress-scale");
const progressOutput = document.getElementById("kit-progress-value");
progressSlider.addEventListener("input", () => {
    dataObserver?.unobserve(progressScale);
    progressScale.classList.remove("kgc-data--animate");
    const value = progressSlider.valueAsNumber;
    progressExample.value = value;
    progressExample.textContent = `${value}%`;
    progressOutput.value = `${value}%`;
    progressScale.style.setProperty("--kgc-progress-value", `${value}%`);
    if (!dataMotion.matches) progressOutput.classList.add("kgc-progress-value--updated");
});
progressOutput.addEventListener("animationend", () => {
    progressOutput.classList.remove("kgc-progress-value--updated");
});
progressOutput.addEventListener("animationcancel", () => {
    progressOutput.classList.remove("kgc-progress-value--updated");
});
