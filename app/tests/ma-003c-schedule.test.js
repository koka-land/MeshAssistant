/** Read-only schedule diagnostics: synthetic tests; no launch or live API. */
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const vm=require("node:vm");
const root=path.resolve(__dirname,"..");
const events=[],calls=[];
let response={ok:true,data:[]};
const env=vm.createContext({
    document:{cookie:"aupd_token=synthetic; profile_id=901; aid=15"},
    window:{MeshCore:{sendPanelUpdate:event=>events.push(event)}},
    console:{log(){},warn(){},error(){}},URL,
    fetch:async(url)=>{
        calls.push(String(url));
        if(String(url).includes("/acl/v1/sessions"))return {ok:true,json:async()=>({profiles:[{id:901,type:"teacher"}]})};
        if(response.network)throw Error("private synthetic detail");
        return {ok:response.ok,status:503,json:async()=>{
            if(response.badJson)throw Error("private synthetic body");
            return response.data;
        }};
    }
});
for(const name of ["js/subject-context.js","js/assistants/lessons.js"]){
    vm.runInContext(fs.readFileSync(path.join(root,name),"utf8"),env,{filename:name});
}
const sync=()=>env.window.MeshLessons.syncTodaySchedule();
async function checkFailure(code){
    const result=await sync();
    assert.equal(result.ok,false);
    assert.equal(result.code,code);
    const event=events.at(-1);
    assert.equal(event.type,"today_schedule");
    assert.equal(event.code,code);
    assert.equal(event.error,result.error);
    assert.ok(!result.error.includes("private synthetic"));
}
async function main(){
    env.document.cookie="aupd_token=synthetic; profile_id=901";
    await checkFailure("ACADEMIC_YEAR_MISSING");
    assert.equal(calls.length,0);
    env.document.cookie+="; aid=15";
    console.log("PASS: missing year code reaches schedule caller and panel");
    for(const result of [{network:true},{ok:false}]){
        response=result;
        await checkFailure("SCHEDULE_READ_FAILED");
    }
    console.log("PASS: schedule network and HTTP errors reach caller");
    for(const result of [{ok:true,badJson:true},{ok:true,data:null},{ok:true,data:{}},{ok:true,data:{items:"bad"}},{ok:true,data:[null]},{ok:true,data:[42]}]){
        response=result;
        await checkFailure("INVALID_SCHEDULE_RESPONSE");
    }
    console.log("PASS: malformed schedule response is not a successful empty schedule");
    for(const data of [[],{items:[]},{data:[]}]){
        response={ok:true,data};
        const result=await sync();
        assert.equal(result.ok,true);
        assert.equal(result.lessons.length,0);
        const event=events.at(-1);
        assert.equal(event.error,undefined);
        assert.equal(event.code,undefined);
    }
    console.log("PASS: confirmed empty schedule stays distinct from a failed read");
    console.log("ALL 4 MA-003C SCHEDULE DIAGNOSTIC TESTS PASSED");
}
main().catch(e=>{console.error(e);process.exitCode=1;});
