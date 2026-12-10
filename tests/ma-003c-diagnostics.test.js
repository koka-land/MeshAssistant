/** MA-003C4: diagnostics only; synthetic inputs and messages. */
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const vm=require("node:vm");
const root=path.resolve(__dirname,"..", "app");
const read=name=>fs.readFileSync(path.join(root,name),"utf8");
const env=vm.createContext({window:{}});
const source=read("js/assistants/lessons.js");
const start=source.indexOf("    function smartPickDiagnostic(");
const end=source.indexOf("    async function resolveSmartPickUrl",start);
assert.ok(start>=0&&end>start);
vm.runInContext(source.slice(start,end),env);
const diag=env.smartPickDiagnostic;
assert.equal(diag({ok:true,result:{ok:false,reason:"SUBJECT_PLAN_UNVERIFIED"}}).code,"SUBJECT_PLAN_UNVERIFIED");
assert.equal(diag({ok:false,code:"LIBRARY_READ_FAILED"}).code,"LIBRARY_READ_FAILED");
console.log("PASS: outer and inner refusal codes remain distinct and visible");
for(const response of [null,{ok:false,code:"private synthetic detail",error:"private synthetic body"},{ok:true,result:{reason:"__proto__"}}]){
    const result=diag(response);
    assert.equal(result.code,"SMART_PICK_READ_FAILED");
    assert.ok(!JSON.stringify(result).includes("private synthetic"));
}
console.log("PASS: unknown errors do not expose raw details");
const nodes={};
const makeNode=()=>({children:[],textContent:"",className:"",style:{},_html:"",
    get innerHTML(){return this._html},set innerHTML(value){this._html=value;this.children=[]},
    appendChild(n){this.children.push(n)},classList:{toggle(){},add(){},remove(){}},
    addEventListener(){},closest(){return null}});
let schedule={ok:true,lessons:[{displayTitle:"Synthetic A"},{displayTitle:"Synthetic B"}],scheduleIssues:[{code:"SCHEDULE_SLOT_CONFLICT",recordIndexes:[0,1]}]};
const ui=vm.createContext({
    window:{addEventListener(){}},
    document:{getElementById(id){return nodes[id]??(nodes[id]=makeNode())},createElement:makeNode,addEventListener(){}},
    chrome:{runtime:{sendMessage(msg,cb){cb({ok:false})}}},
    setInterval(){return 1},console
});
vm.runInContext(read("js/subject-context.js"),ui);
vm.runInContext(read("js/lessons-ui.js"),ui);
const api=ui.window.MeshLessonsUI;
api.init({onFetchSchedule:async()=>({ ...schedule, scheduleDate: ui.MeshSubjectContext.getMoscowScheduleTime().date })});
async function main(){
    await api.requestTodaySchedule(true);
    const list=nodes.lessonsList;
    assert.equal(list.children.length,2);
    assert.equal(list.children[0].children[0].textContent,"Пересечение записей: требуется проверка.");
    assert.equal(list.children[1].children[0].textContent,"Пересечение записей: требуется проверка.");
    console.log("PASS: read-only schedule rows retain their conflict messages");
    schedule={ok:false,error:"Контекст изменился.",code:"PROFILE_CONTEXT_CHANGED"};
    await api.requestTodaySchedule(true);
    assert.equal(list.children.length,0);
    assert.match(list.innerHTML,/PROFILE_CONTEXT_CHANGED/);
    schedule={ok:true,lessons:[{displayTitle:"Fresh"}],scheduleIssues:[]};
    await api.requestTodaySchedule(true);
    assert.equal(list.children.length,1);
    assert.equal(list.children[0].children.length,0);
    console.log("PASS: stale rows and stale diagnostics are cleared on error and refresh");
    api.handleMessage({type:"today_schedule",lessons:[{displayTitle:"Event"}],scheduleIssues:[{code:"SCHEDULE_INTERVAL_UNVERIFIED",recordIndexes:[0]}]});
    assert.equal(list.children[0].children.length,0);
    assert.match(list.children[0].innerHTML,/Fresh/);
    console.log("PASS: unsolicited schedule event cannot replace current rows or diagnostics");
    api.handleMessage({assistantId:"lessons",type:"material_diagnostics",materialIssues:[{code:"LIBRARY_READ_FAILED"},{code:"invalid raw detail"}]});
    assert.match(list.children.at(-1).textContent,/LIBRARY_READ_FAILED/);
    assert.ok(!list.children.at(-1).textContent.includes("raw detail"));
    console.log("PASS: material refusals appear separately without raw details");
    console.log("ALL 6 MA-003C4 DIAGNOSTIC TESTS PASSED");
}
main().catch(e=>{console.error(e);process.exitCode=1;});
