/** MA-003C2: read-only overlap diagnostics; no live requests. */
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
const events=[],messages=[],calls=[];
let records=[];
const env=vm.createContext({
    Date: TestDate,
    document:{cookie:"aupd_token=synthetic; profile_id=901; aid=15"},
    window:{MeshCore:{sendPanelUpdate:e=>events.push(e)}},
    console:{log(){},warn(){},error(){}},URL,
    chrome:{runtime:{sendMessage:(msg,cb)=>{messages.push(msg);cb({ok:true});}}},
    fetch:async(url)=>{
        calls.push(String(url));
        return {ok:true,json:async()=>String(url).includes("/acl/v1/sessions")
            ? {profiles:[{id:901,type:"teacher"}]} : records};
    }
});
for(const name of ["js/subject-context.js","js/assistants/lessons.js"]){
    vm.runInContext(fs.readFileSync(path.join(root,name),"utf8"),env,{filename:name});
}
const api=env.window.MeshLessons;
const start=Date.parse("2026-12-05T10:00:00+03:00");
const end=start+45*60000;
const rec=(id,extra={})=>({id,subjectId:701,groupId:801,scheduledStartAt:start,scheduledEndAt:end,replacementStatus:false,...extra});
const check=(items,expected)=>assert.equal(JSON.stringify(api.diagnoseScheduleSlots(items)),JSON.stringify(expected));
async function main(){
    const a=rec(1),b=rec(2,{replacementStatus:true});
    const pair=[a,b],before=JSON.stringify(pair);
    check(pair,[{code:"REGULAR_REPLACEMENT_REVIEW",recordIndexes:[0,1],preferredRecordIndex:0}]);
    check([b,a],[{code:"REGULAR_REPLACEMENT_REVIEW",recordIndexes:[0,1],preferredRecordIndex:1}]);
    assert.equal(JSON.stringify(pair),before);
    console.log("PASS: exact ordinary/replacement pair is a manual review hint without mutation");
    check([b],[]);
    check([a,rec(3,{scheduledStartAt:end,scheduledEndAt:end+60000})],[]);
    console.log("PASS: lone replacement and adjacent intervals are not overlaps");
    for(const other of [rec(2),rec(2,{replacementStatus:null}),rec(2,{replacementStatus:true,subjectId:702}),rec(2,{replacementStatus:true,groupId:802}),rec(2,{replacementStatus:true,groupId:null}),rec(2,{replacementStatus:true,scheduledStartAt:start+60000}),rec(1,{replacementStatus:true})]){
        check([a,other],[{code:"SCHEDULE_SLOT_CONFLICT",recordIndexes:[0,1]}]);
    }
    console.log("PASS: unknown flags, mismatched identities and partial overlaps remain conflicts");
    check([a,b,rec(3,{scheduledStartAt:end-60000,scheduledEndAt:end+60000})],[{code:"SCHEDULE_SLOT_CONFLICT",recordIndexes:[0,1,2]}]);
    check([rec(1,{scheduledEndAt:null})],[{code:"SCHEDULE_INTERVAL_UNVERIFIED",recordIndexes:[0]}]);
    console.log("PASS: chained overlaps and invalid intervals cannot be silently ignored");
    records=[{id:1,subject_id:701,group_id:801,begin_at:start,end_at:end,replaced:false},{id:2,subject_id:701,group_id:801,begin_at:start,end_at:end,replaced:true}];
    const result=await api.syncTodaySchedule();
    assert.equal(result.ok,true);assert.equal(result.lessons.length,2);
    assert.equal(result.scheduleIssues[0].code,"REGULAR_REPLACEMENT_REVIEW");
    assert.equal(events.length,0);
    const blocked=await api.prepareAndStartLessons({allRemaining:true,autoAttach:true});
    assert.equal(blocked.code,"SCHEDULE_REVIEW_REQUIRED");assert.equal(messages.length,0);
    assert.ok(calls.every(url=>url.includes("/acl/v1/sessions")||url.includes("schedule_items")));
    console.log("PASS: original schedule rows retained and preparation stops before any material request");
    console.log("ALL 5 MA-003C2 SLOT DIAGNOSTIC TESTS PASSED");
}
main().catch(e=>{console.error(e);process.exitCode=1;});
