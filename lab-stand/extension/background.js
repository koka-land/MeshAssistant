// NSC-LAB-001 probe worker. Synthetic data only. Each process (normal / incognito) runs its own copy.
const INSTANCE = crypto.randomUUID();
const STARTED_AT = Date.now();
const ORIGIN = "http://127.0.0.1:8765";
const memory = { alarmFires: {}, mode: null };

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

chrome.windows.onRemoved.addListener(async () => {
    // Lab-only probe of a mitigation: when this process has no incognito window left,
    // remove its own private session keys. The stand records whether Chrome already did it.
    if (memory.mode === "private" && !(await hasIncognitoWindow())) {
        const session = await chrome.storage.session.get(null);
        const own = Object.keys(session).filter(key => key.endsWith(".private"));
        if (own.length) await chrome.storage.session.remove(own);
    }
});

async function handle({ action, mode }) {
    if (mode !== "normal" && mode !== "private") return { error: "bad mode" };
    memory.mode = mode;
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

        return {
            mode,
            instance: INSTANCE,
            uptimeMs: Date.now() - STARTED_AT,
            restartedSinceLastRead: before !== undefined && before !== INSTANCE,
            localLabKeys: labKeys(local),
            sessionLabKeys: labKeys(session),
            queue: session["lab.queue." + mode] || null,
            otherModeQueueSeen: session["lab.queue." + (mode === "normal" ? "private" : "normal")] || null,
            cookieStores: stores.map(store => ({ id: store.id, tabCount: store.tabIds.length })),
            workerFetchCookie: workerCookie.cookie ?? null,
            workerFetchError: workerCookie.error ?? null,
            alarmNames: alarms.map(alarm => alarm.name),
            alarmFires: { ...memory.alarmFires }
        };
    }

    return { error: "unknown action" };
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (msg?.target !== "lab") return;
    handle(msg).then(reply, error => reply({ error: String(error) }));
    return true;
});
