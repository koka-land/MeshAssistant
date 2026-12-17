/** NSC-001B3.3: synthetic split-cookie and live-tab authorization checks. */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const app = path.resolve(__dirname, "..", "app");
function load(env, file) {
    vm.runInContext(fs.readFileSync(path.join(app, file), "utf8"), env, { filename: file });
}

function harness({ incognito = true, split = true, stores, url = "https://school.mos.ru/teacher/journal" } = {}) {
    const calls = [];
    const modeStore = incognito ? "1" : "0";
    const state = {
        tab: { id: 11, windowId: 7, incognito, active: true, url },
        stores: stores ?? [{ id: "0", tabIds: incognito ? [21] : [11] }],
        secondTab: null,
        values: { aupd_token: "synthetic-token", profile_id: "901", aid: "82", subsystem_id: "9", aupd_current_role: "9:9" },
        cookieOverride: null,
        afterFetch: null,
        afterRead: null
    };
    const event = { addListener() {} };
    let messageListener;
    let cookieListener;
    const local = {};
    const privateData = {};
    const area = { get: async () => ({}), set: async () => {}, remove: async () => {} };
    const workingArea = backing => ({
        async get(key) { return Object.hasOwn(backing, key) ? { [key]: structuredClone(backing[key]) } : {}; },
        async set(patch) { Object.assign(backing, structuredClone(patch)); },
        async remove(keys) { for (const key of [keys].flat()) delete backing[key]; }
    });
    const tabs = () => [state.tab, state.secondTab].filter(Boolean);
    const chrome = {
        extension: { inIncognitoContext: incognito },
        runtime: {
            getManifest: () => ({ incognito: split ? "split" : "spanning" }),
            onMessage: { addListener(fn) { messageListener = fn; } }, onInstalled: { addListener(fn) { state.install = fn; } }, onStartup: { addListener(fn) { state.start = fn; } },
            getURL: f => "chrome-extension://synthetic/" + f,
            sendMessage: async () => ({ ok: true })
        },
        scripting: { executeScript: async () => { state.injected = true; } },
        storage: { local: workingArea(local), session: area },
        alarms: { create() {}, clear() {}, onAlarm: event },
        tabs: {
            async query(query, callback) {
                const matches = tabs().filter(tab => query.windowId === undefined || query.windowId === tab.windowId)
                    .filter(tab => !query.url || tab.url.startsWith("https://school.mos.ru/"))
                    .map(tab => ({ ...tab }));
                callback?.(matches);
                return matches;
            },
            get(id, cb) { const tab = tabs().find(value => value.id === id); cb(tab ? { ...tab } : undefined); },
            onActivated: event, onUpdated: { addListener(fn) { state.update = fn; } }, onRemoved: { addListener(fn) { state.remove = fn; } }, onAttached: event, onDetached: event
        },
        cookies: {
            onChanged: { addListener(fn) { cookieListener = fn; } },
            getAllCookieStores: async () => state.stores,
            get(details, cb) {
                calls.push({ type: "cookie", ...details });
                const value = state.values[details.name];
                let cookie = value ? { value, storeId: details.storeId ?? modeStore } : null;
                if (state.cookieOverride) cookie = state.cookieOverride(details, cookie);
                cb(cookie);
                state.afterRead?.(details);
            }
        }
    };
    const env = vm.createContext({
        chrome, URL, console, crypto: require("node:crypto"),
        setTimeout, clearTimeout, setInterval, clearInterval,
        async fetch(url, options) {
            calls.push({ type: "fetch", url, options });
            assert.equal(new URL(url).pathname, "/api/ej/core/teacher/v1/teacher_profiles/" + options.headers["profile-id"]);
            assert.equal(options.credentials, "include");
            assert.equal(options.headers.Authorization, "Bearer synthetic-token");
            state.afterFetch?.();
            if (state.response) return state.response;
            return { ok: true, status: 200, json: async () => ({ school_integration_id: 711 }) };
        }
    });
    env.importScripts = name => load(env, name);
    load(env, "background.js");
    env.MeshPrivateStorage = workingArea(privateData);
    return {
        env, state, calls, local, privateData,
        context: () => env.readLessonTabContext({ ...state.tab }),
        send: (msg, sender = {}) => new Promise(resolve => messageListener(msg, sender, resolve)),
        change(name, value) {
            state.values[name] = value;
            cookieListener({ cookie: { name, domain: "school.mos.ru", storeId: modeStore } });
        }
    };
}
const code = expected => error => error?.code === expected;

const panelState = h => h.send({ action: "teacher_session:state", windowId: 7 },
    { url: h.env.chrome.runtime.getURL("sidepanel.html") });
for(const incognito of [true,false]) test('panel greeting private='+incognito,async()=>{
 const h=harness({incognito});
 h.state.response={ok:true,status:200,json:async()=>({school_integration_id:711,first_name:'Александр',last_name:'Тестов'})};
 const panel=await panelState(h);assert.equal(panel.firstName,'Александр');assert(!JSON.stringify(panel).includes('Тестов'));
 assert.equal((await h.env.readPanelTeacherSession(7,false)).firstName,undefined);
 h.change('aupd_token','');assert.equal((await panelState(h)).firstName,undefined);
});
test('date and transitions',()=>{
 const js=fs.readFileSync(path.join(app,'sidepanel.js'),'utf8'),nodes={homeGreeting:{},homeDate:{}};
 let now,delay,run;
 const env={document:{getElementById:k=>nodes[k],addEventListener(){}},window:{addEventListener(){}},clearTimeout(){},setTimeout(fn,ms){run=fn;delay=ms},Date:{now:()=>now},MeshSubjectContext:harness().env.MeshSubjectContext,welcomeName:'Александр'};
 now=Date.parse('2026-12-17T04:59:59+03:00');
 vm.runInNewContext(js.slice(js.indexOf('const homeDate ='),js.indexOf('const dashScreenRole =')),env);
 assert.equal(nodes.homeDate.textContent,'Четверг, 17 декабря');
 assert.equal(nodes.homeGreeting.textContent,'Доброй ночи, Александр!');
 for(const label of ['Доброго утра','Доброго дня','Доброго вечера','Доброй ночи','Доброй ночи']){
 now+=delay;run();assert.equal(nodes.homeGreeting.textContent,label+', Александр!');
 }
 assert.equal(nodes.homeDate.textContent,'Пятница, 18 декабря');
 env.welcomeName='';run();assert.equal(nodes.homeGreeting.textContent,'Доброй ночи!');
});

for (const incognito of [false, true]) test('teacher_name supplies only the given name, private=' + incognito, async () => {
    const h = harness({incognito});
    h.state.response = {ok:true, status:200, json:async () => ({
        school_integration_id:711, teacher_name:'  Тестов\u00a0  Александр   Примерович '
    })};
    const result = await panelState(h);
    assert.equal(result.firstName, 'Александр');
    assert.doesNotMatch(JSON.stringify([result,h.local,h.privateData]), /Тестов|Примерович|teacher_name/);
    assert.equal(h.calls.filter(c=>c.type==='fetch').length,1);
    h.change('aupd_token','');
    assert.equal((await panelState(h)).firstName, undefined);
});

test('greeting prefers explicit name and skips ambiguous or unsafe full names', () => {
    const name = harness().env.teacherGreetingName;
    assert.equal(name({first_name:'Анна', teacher_name:'Тестова Мария Примеровна'}),'Анна');
    assert.equal(name({teacher_name:'Тестова Анна-Мария Примеровна'}),'Анна-Мария');
    for (const teacher_name of [null, {}, 'Тестов Александр', 'Тестов А. П.', 'Тестов <b> Примерович'])
        assert.equal(name({teacher_name}), '');
});
