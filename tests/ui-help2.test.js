const fs=require('fs'),vm=require('vm'),assert=require('assert/strict');
const js=fs.readFileSync(__dirname+'/../app/sidepanel.js','utf8'),html=fs.readFileSync(__dirname+'/../app/sidepanel.html','utf8');
const item=dataset=>({dataset, addEventListener(type,fn){this[type]=fn}});
const buttons=[...html.matchAll(/data-options-help="([^"]+)"/g)].map(m=>item({optionsHelp:m[1]}));
const sections=[...html.matchAll(/data-help-for="([^"]+)"/g)].map(m=>item({helpFor:m[1]}));
const close=item({}),body={scrollTop:400},title={};
const dialog=Object.assign(item({}),{querySelector:s=>s==='[data-close-help]'?close:body,querySelectorAll:()=>sections,showModal(){this.open=true},close(){this.open=false},getBoundingClientRect:()=>({left:10,right:300,top:50,bottom:400})});
const env={document:{getElementById:id=>id==='optionsHelp'?dialog:title,querySelectorAll:()=>buttons}};
vm.runInNewContext(js.slice(js.indexOf('const optionsHelp ='),js.indexOf('const guideDialog =')),env);
let count=0;
for(const id of ['lessons','skills','metrics','no-homework']){
 env.activeModalAssistantId=id;
 for(const b of buttons.filter(b=>['module',id].includes(b.dataset.optionsHelp))){
  b.click();assert(dialog.open);assert.equal(body.scrollTop,0);
  let general=b.dataset.optionsHelp==='module';
  assert.equal(title.textContent,general?'Об ассистенте':'О настройках');
  assert.deepEqual(sections.filter(s=>!s.hidden).map(s=>s.dataset.helpFor),[general?'module-'+id:id]);
  if(general)close.click();else dialog.click({target:dialog,clientX:1,clientY:5});
  assert(!dialog.open);count++;
 }
}
assert.equal(count,6);
for(const id of ['lessons','skills']){
 const contents=['settings','actions','player'].map(name=>({name,checked:true,before(anchor){anchor.replaceWith=c=>restored.push(c)}})),restored=[];
 const moved=[];
 const env={document:{createComment:()=>({})},assistantModalFooter:{appendChild:c=>moved.push(c)},footerControls:[],node:{querySelectorAll:s=>s.includes('.assistant-options')?contents:[]}};
 vm.runInNewContext(js.slice(js.indexOf('    if (assistantModalFooter) {'),js.indexOf('    assistantModalResize?.disconnect();')),env);
 assert.deepEqual(moved,contents);
 vm.runInNewContext(js.match(/for \(const \{ control, anchor \} of footerControls.*;/)[0],env);
 assert.deepEqual(restored,contents);assert.equal(env.footerControls.length,0);
}
console.log('PASS 6 help views, footer mount and restore')
