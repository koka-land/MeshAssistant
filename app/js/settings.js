(() => {
    "use strict";

    const defaults = Object.freeze({
        themeMode: "mesh",
        fontScaleStep: 0,
        highThreshold: 4.5,
        midThreshold: 3.5,
        lowThreshold: 2.5,
        absenceRatio: 0.5,
        autoOpenJournalPanel: true
    });
    const panelKeys = Object.freeze(Object.keys(defaults).filter(key => key !== "autoOpenJournalPanel"));

    function record(value) {
        return value && typeof value === "object" && !Array.isArray(value) ? value : {};
    }

    function bounded(value, min, max, fallback) {
        if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return fallback;
        const number = Number(value);
        return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
    }

    function normalize(value) {
        const raw = record(value);
        return {
            ...raw,
            themeMode: ["mesh", "light", "dark"].includes(raw.themeMode) ? raw.themeMode : defaults.themeMode,
            fontScaleStep: Math.trunc(bounded(raw.fontScaleStep, -2, 2, defaults.fontScaleStep)),
            highThreshold: bounded(raw.highThreshold, 1, 5, defaults.highThreshold),
            midThreshold: bounded(raw.midThreshold, 1, 5, defaults.midThreshold),
            lowThreshold: bounded(raw.lowThreshold, 1, 5, defaults.lowThreshold),
            absenceRatio: bounded(raw.absenceRatio, .1, .95, defaults.absenceRatio),
            autoOpenJournalPanel: typeof raw.autoOpenJournalPanel === "boolean"
                ? raw.autoOpenJournalPanel : defaults.autoOpenJournalPanel
        };
    }

    async function read() {
        let settings;
        if (chrome.extension?.inIncognitoContext === true) {
            if (globalThis.MeshPrivateStorage) {
                ({ settings } = await globalThis.MeshPrivateStorage.get("settings"));
            } else {
                const result = await chrome.runtime.sendMessage({ action: "private_settings:read" });
                if (!result?.ok) throw new Error("Private settings unavailable");
                settings = result.settings;
            }
        } else {
            ({ settings } = await chrome.storage.local.get("settings"));
        }
        return normalize(settings);
    }

    function updatePanel(next, previous = null) {
        const checked = normalize(next);
        const patch = Object.fromEntries(panelKeys
            .filter(key => !previous || checked[key] !== previous[key])
            .map(key => [key, checked[key]]));
        if (!Object.keys(patch).length) return Promise.resolve();

        return navigator.locks.request("meshassistant-settings", async () => {
            const area = chrome.extension?.inIncognitoContext === true
                ? globalThis.MeshPrivateStorage : chrome.storage.local;
            const { settings } = await area.get("settings");
            await area.set({ settings: { ...record(settings), ...patch } });
        });
    }

    globalThis.MeshSettings = Object.freeze({ defaults, normalize, read, updatePanel });
})();
