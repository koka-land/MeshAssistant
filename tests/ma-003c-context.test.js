/** MA-003C3: read-only schedule identity checks. No real API. */
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const vm=require("node:vm");
const root=path.resolve(__dirname,"..", "app");
const events=[],calls=[];
const initial="aupd_token=synthetic; profile_id=901; aid=15";
let profiles=[{id:901,type:"teacher"}],mutateAt=null,changed=initial;
const env=vm.createContext({
    document:{cookie:initial},window:{MeshCore:{sendPanelUpdate:e=>events.push(e)}},
    console:{log(){},warn(){},error(){}},URL,
    fetch:async(url)=>{
        const session=String(url).includes("/acl/v1/sessions");
        calls.push(session?"session":"schedule");
        return {ok:true,json:async()=>{
            if(mutateAt===(session?"session":"schedule"))env.document.cookie=changed;
            return session?{profiles}:[];
        }};
    }
});
for(const name of ["js/subject-context.js","js/assistants/lessons.js"]){
    vm.runInContext(fs.readFileSync(path.join(root,name),"utf8"),env,{filename:name});
}
const sync=()=>env.window.MeshLessons.syncTodaySchedule();
async function failure(code){
    const r=await sync();
    assert.equal(r.ok,false);assert.equal(r.code,code);
    assert.equal(events.length,0);
}
async function main(){
    env.document.cookie="profile_id=901; aid=15";
    await failure("PROFILE_CONTEXT_MISSING");assert.equal(calls.length,0);
    env.document.cookie=initial;
    console.log("PASS: missing authentication stops reads");
    for(const p of [[{id:901,type:"student"}],[{id:901,type:"admin"}],[{id:902,type:"teacher"}],[{id:901,type:"teacher"},{id:901,type:"teacher"}],[{id:"bad",type:"teacher"}],"not-an-array"]){
        profiles=p;const n=calls.length;await failure("PROFILE_CONTEXT_MISSING");
        assert.deepEqual(calls.slice(n),["session"]);
    }
    profiles=[{id:902,type:"teacher"},{id:901,type:"teacher"}];
    const second=await sync();assert.equal(second.ok,true);
    console.log("PASS: missing, non-teacher, duplicate or invalid active teacher identity stops schedule read");
    console.log("PASS: active teacher is selected by profile_id, not by array position");
    profiles=[{id:901,type:"teacher"}];
    for(const phase of ["session","schedule"]){
        for(const cookie of ["aupd_token=synthetic; profile_id=902; aid=15","aupd_token=synthetic; profile_id=901; aid=16","aupd_token=other; profile_id=901; aid=15"]){
            env.document.cookie=initial;mutateAt=phase;changed=cookie;
            const n=calls.length;await failure("PROFILE_CONTEXT_CHANGED");
            assert.deepEqual(calls.slice(n),phase==="session"?["session"]:["session","schedule"]);
        }
    }
    console.log("PASS: profile, year or token change rejects session and schedule responses");
    mutateAt=null;env.document.cookie=initial;
    const r=await sync();assert.equal(r.ok,true);assert.equal(r.lessons.length,0);
    console.log("PASS: fresh stable context permits ordinary read-only schedule");
    console.log("ALL 4 MA-003C3 IDENTITY TESTS PASSED");
}
main().catch(e=>{console.error(e);process.exitCode=1;});
