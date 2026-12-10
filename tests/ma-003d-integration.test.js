/** MA-003D: integration of real read-only modules through mocked browser transport.
 * Synthetic records only. No material requests, launches, or real network.
 */
const assert=require("node:assert/strict");
const testTime = Date.parse("2026-12-05T07:00:00Z");
class TestDate extends Date {
    constructor(...args) { super(...(args.length ? args : [testTime])); }
    static now() { return testTime; }
}
const fs=require("node:fs");
const path=require("node:path");
const vm=require("node:vm");
const root=path.resolve(__dirname,"..", "app");
const read=name=>fs.readFileSync(path.join(root,name),"utf8");
const manifest=JSON.parse(read("manifest.json"));
const scripts=manifest.content_scripts.flatMap(entry=>entry.js||[]);
assert.ok(scripts.includes("js/subject-context.js"));
assert.ok(scripts.includes("js/content-core.js"));
assert.ok(scripts.includes("js/settings.js") && scripts.indexOf("js/settings.js") < scripts.indexOf("js/content-core.js"));
const injected = read("background.js").match(/const CONTENT_SCRIPT_FILES = \[([\s\S]*?)\];/)[1];
assert.deepEqual([...injected.matchAll(/"([^"]+)"/g)].map(match => match[1]), scripts);
assert.ok(scripts.indexOf("js/subject-context.js")<scripts.indexOf("js/content-core.js"));
assert.ok(scripts.indexOf("js/subject-context.js")<scripts.indexOf("js/assistants/lessons.js"));
assert.match(read("background.js"),/^importScripts\("js\/subject-context\.js"\);/);
console.log("PASS: common context contract is loaded before its consumers");
const nodes={};
const node=()=>({children:[],textContent:"",className:"",style:{},_html:"",
    get innerHTML(){return this._html},set innerHTML(value){this._html=value;this.children=[]},
    appendChild(n){this.children.push(n)},classList:{toggle(){},add(){},remove(){}},
    addEventListener(){},closest(){return null}});
const ui=vm.createContext({
    Date: TestDate,
    window:{addEventListener(){}},
    document:{getElementById(id){return nodes[id]??(nodes[id]=node())},createElement:node,addEventListener(){}},
    chrome:{runtime:{sendMessage(msg,cb){assert.equal(msg.action,"lessons_run:state");cb({ok:false})}}},
    setInterval(){return 1},console
});
vm.runInContext(read("js/subject-context.js"),ui);
vm.runInContext(read("js/lessons-ui.js"),ui);
const panel=ui.window.MeshLessonsUI;
const cookie="aupd_token=synthetic; profile_id=901; aid=15";
const calls=[],events=[];
let rows=[],mode="ok";
const content=vm.createContext({
    Date: TestDate,
    window:{},document:{cookie},URL,console:{log(){},warn(){},error(){}},
    chrome:{runtime:{sendMessage(msg){
        assert.equal(msg.target,"sidepanel");
        assert.notEqual(msg.type,"today_schedule");
        const copy=JSON.parse(JSON.stringify(msg));
        events.push(copy);
        panel.handleMessage(copy);
        return Promise.resolve();
    }}},
    fetch:async(url)=>{
        const u=new URL(String(url));
        assert.equal(u.hostname,"school.mos.ru");
        calls.push(u.toString());
        if(u.pathname.endsWith("/sessions")){
            return {ok:true,json:async()=>({profiles:[{id:901,type:"teacher"}]})};
        }
        assert.ok(u.pathname.endsWith("/schedule_items"),"Unexpected API call");
        assert.equal(u.searchParams.get("academic_year_id"),"15");
        if(mode==="http")return {ok:false,status:503};
        return {ok:true,json:async()=>{
            if(mode==="profile-change")content.document.cookie="aupd_token=synthetic; profile_id=902; aid=15";
            return mode==="malformed"?{}:rows;
        }};
    }
});
for(const name of ["js/subject-context.js","js/settings.js","js/content-core.js","js/assistants/lessons.js"]){
    vm.runInContext(read(name),content,{filename:name});
}
const api=content.window.MeshLessons;
let latest;
panel.init({onFetchSchedule:async()=>{
    latest=JSON.parse(JSON.stringify(await api.syncTodaySchedule()));
    return latest;
}});
const list=nodes.lessonsList;
const t=Date.parse("2026-12-05T10:00:00+03:00");
const fixture=(id,subject,from,extra={})=>({
    id,subject_id:subject,group_id:801,class_unit_name:"7-A",
    subject_name:"Synthetic subject "+subject,begin_at:from,end_at:from+45*60000,
    replaced:false,...extra
});
async function main(){
    rows=[fixture(1,701,t),fixture(2,702,t+60*60000)];
    await panel.requestTodaySchedule(true);
    assert.equal(latest.ok,true);
    assert.deepEqual(latest.lessons.map(l=>l.subjectId),[701,702]);
    assert.equal(latest.scheduleIssues.length,0);
    assert.equal(events.length,0);
    assert.match(list.children[0].innerHTML,/Synthetic subject 701/);
    assert.match(list.children[1].innerHTML,/Synthetic subject 702/);
    console.log("PASS: separate subjects travel from schedule response to panel without merging");
    rows=[fixture(1,701,t),fixture(2,702,t,{replaced:true})];
    await panel.requestTodaySchedule(true);
    assert.equal(latest.lessons.length,2);
    assert.equal(latest.scheduleIssues[0].code,"SCHEDULE_SLOT_CONFLICT");
    assert.equal(list.children.length,2);
    assert.equal(list.children[0].children[0].textContent,"Пересечение записей: требуется проверка.");
    assert.equal(list.children[1].children[0].textContent,"Пересечение записей: требуется проверка.");
    console.log("PASS: conflicting records remain separate across the direct response boundary");
    for(const [failure,code] of [["http","SCHEDULE_READ_FAILED"],["malformed","INVALID_SCHEDULE_RESPONSE"]]){
        mode=failure;await panel.requestTodaySchedule(true);
        assert.equal(latest.ok,false);assert.equal(latest.code,code);
        assert.equal(events.length,0);
        assert.equal(list.children.length,0);assert.match(list.innerHTML,new RegExp(code));
    }
    console.log("PASS: schedule failures clear previous data in actual content-to-panel integration");
    mode="profile-change";
    await panel.requestTodaySchedule(true);
    assert.equal(latest.code,"PROFILE_CONTEXT_CHANGED");
    assert.equal(events.length,0);
    assert.equal(list.children.length,0);
    assert.match(list.innerHTML,/PROFILE_CONTEXT_CHANGED/);
    mode="ok";content.document.cookie=cookie;rows=[];
    await panel.requestTodaySchedule(true);
    assert.equal(latest.ok,true);
    assert.equal(latest.lessons.length,0);
    assert.match(list.innerHTML,/На сегодня уроков не найдено/);
    assert.ok(!list.innerHTML.includes("PROFILE_CONTEXT_CHANGED"));
    console.log("PASS: switched identity rejects stale response; fresh empty schedule recovers");
    console.log("ALL 5 MA-003D READ-ONLY INTEGRATION TESTS PASSED");
}
main().catch(e=>{console.error(e);process.exitCode=1;});
