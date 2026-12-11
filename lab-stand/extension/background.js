// NSC-LAB-001 probe worker. Synthetic data only. Each process (normal / incognito) runs its own copy.
const INSTANCE = crypto.randomUUID();
const STARTED_AT = Date.now();
const ORIGIN = "http://127.0.0.1:8765";
const memory = { alarmFires: {} };

function isIncognitoWorker() {
    return chrome.extension.inIncognitoContext === true;
}

function currentMode() {
    return isIncognitoWorker() ? "private" : "normal";
}

chrome.alarms.onAlarm.addListener(alarm => {
    memory.alarmFires[alarm.name] = (memory.alarmFires[alarm.name] || 0) + 1;
});

function labKeys(all) {
    return Object.keys(all || {}).filter(key => key.startsWith("lab."));
}

async function hasIncognitoWindow() {
    const wins = await chrome.windows.getAll({ populate: false });
    return wins.some(win => win.incognito);
}

chrome.windows.onRemoved.addListener(() => {
    // Do not rely on globals: this event can start a fresh service-worker instance.
    // onSuspend is intentionally not used; it also fires on ordinary worker unload.
    if (!isIncognitoWorker()) return;
    (async () => {
        if (await hasIncognitoWindow()) return;
        const session = await chrome.storage.session.get(null);
        const own = Object.keys(session).filter(key => key.endsWith(".private"));
        if (own.length) await chrome.storage.session.remove(own);
        await chrome.alarms.clear("lab.alarm.private");
    })().catch(error => console.error("Private-session cleanup failed:", error));
});

function readCookie(details) {
    return new Promise((resolve, reject) => {
        chrome.cookies.get(details, cookie => {
            const error = chrome.runtime.lastError;
            if (error) {
                reject(new Error(error.message));
                return;
            }
            resolve(cookie || null);
        });
    });
}

function cookieSummary(cookie, error = null) {
    if (error) return { error: String(error) };
    if (!cookie) return null;
    return { value: cookie.value, storeId: cookie.storeId };
}

async function handle({ action }, sender) {
    const mode = currentMode();
    const instanceKey = "lab.instance." + mode;

    if (action === "write") {
        // Synthetic visibility marker for storage.local. Private-mode queue and state go to session only.
        await chrome.storage.local.set({ ["lab.local.probe." + mode]: { mode, token: "synthetic-" + mode } });
        await chrome.storage.session.set({
            ["lab.session.probe." + mode]: { mode, token: "synthetic-" + mode },
            ["lab.queue." + mode]: { items: ["item-" + mode], paused: false }
        });
        await chrome.alarms.create("lab.alarm." + mode, { periodInMinutes: 1 });
        return { written: true, mode, instance: INSTANCE };
    }

    if (action === "pause") {
        const key = "lab.queue." + mode;
        const data = (await chrome.storage.session.get(key))[key] || { items: [], paused: false };
        await chrome.storage.session.set({ [key]: { ...data, paused: true } });
        return { paused: true, mode };
    }

    if (action === "read") {
        const local = await chrome.storage.local.get(null);
        const session = await chrome.storage.session.get(null);
        const before = session[instanceKey];
        await chrome.storage.session.set({ [instanceKey]: INSTANCE });

        const stores = await chrome.cookies.getAllCookieStores();
        const alarms = await chrome.alarms.getAll();

        let workerCookie = { error: null };
        try {
            const res = await fetch(ORIGIN + "/echo", { credentials: "include" });
            workerCookie = await res.json();
        } catch (error) {
            workerCookie = { error: String(error) };
        }

        const probeTabId = sender?.tab?.id;
        const probeModeMatchesWorker = sender?.tab?.incognito === isIncognitoWorker();
        const selectedStore = probeModeMatchesWorker && Number.isInteger(probeTabId)
            ? stores.find(store => store.tabIds.includes(probeTabId)) || null
            : null;
        const cookieDetails = { url: ORIGIN + "/echo", name: "lab_sess" };
        let cookieDefault = null;
        let cookieDefaultError = null;
        let cookieExplicit = null;
        let cookieExplicitError = null;

        try {
            cookieDefault = await readCookie(cookieDetails);
        } catch (error) {
            cookieDefaultError = error;
        }
        if (selectedStore) {
            try {
                cookieExplicit = await readCookie({ ...cookieDetails, storeId: selectedStore.id });
            } catch (error) {
                cookieExplicitError = error;
            }
        } else {
            cookieExplicitError = new Error("No cookie store contains the probe tab");
        }

        const defaultValue = cookieDefault?.value ?? null;
        const explicitValue = cookieExplicit?.value ?? null;
        const workerFetchCookie = workerCookie.cookie ?? null;
        const cookieValuesMatch = !workerCookie.error && !cookieDefaultError && !cookieExplicitError &&
            defaultValue === workerFetchCookie && explicitValue === workerFetchCookie;

        return {
            mode,
            workerIncognito: isIncognitoWorker(),
            instance: INSTANCE,
            uptimeMs: Date.now() - STARTED_AT,
            restartedSinceLastRead: before !== undefined && before !== INSTANCE,
            localLabKeys: labKeys(local),
            sessionLabKeys: labKeys(session),
            queue: session["lab.queue." + mode] || null,
            otherModeQueueSeen: session["lab.queue." + (mode === "normal" ? "private" : "normal")] || null,
            cookieStores: stores.map(store => ({ id: store.id, tabCount: store.tabIds.length })),
            cookieStoreMatches: Boolean(
                probeModeMatchesWorker && selectedStore?.tabIds.includes(probeTabId)
            ),
            cookieDefault: cookieSummary(cookieDefault, cookieDefaultError),
            cookieExplicit: cookieSummary(cookieExplicit, cookieExplicitError),
            cookieValuesMatch,
            workerFetchCookie,
            workerFetchError: workerCookie.error ?? null,
            alarmNames: alarms.map(alarm => alarm.name),
            alarmFires: { ...memory.alarmFires }
        };
    }

    return { error: "unknown action" };
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (msg?.target !== "lab") return;
    handle(msg, sender).then(reply, error => reply({ error: String(error) }));
    return true;
});
