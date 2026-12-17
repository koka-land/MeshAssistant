const assert=require('node:assert/strict'),vm=require('node:vm'),js=require('fs').readFileSync(__dirname+'/../app/sidepanel.js','utf8');
const item=(tab,i)=>({dataset:{tab},inert:!!i,scrollTop:37+i*64,classList:{active:!i,contains(k){return this[k]},toggle(k,v){this[k]=v}},setAttribute(k,v){this[k]=v},addEventListener(k,f){this[k]=f}});
const names=['skills','services'],buttons=names.map(item),panes=names.map(item);
const dialog={showModal(){this.open=true},close(){this.open=false}};
const controls={settingsDialog:dialog,settingsTrigger:item('gear',0),closeSettings:item('close',0)};
const env={currentIsClassJournal:true,activePanelProfile:{},reportsViewProfile:{},resetClearReportsArm(){},document:{querySelectorAll:s=>s==='.tab-btn'?buttons:panes,getElementById:s=>controls[s]||panes[names.indexOf(s.slice(4))]}};
vm.runInNewContext(js.slice(js.indexOf('document.querySelectorAll(".tab-btn")'),js.indexOf('async function loadSettingsUI()')),env);
for(let n=0;n<100;n++){
 const target=(n%3===0?0:1);buttons[target].click();
 for(let i=0;i<2;i++){
  assert.equal(panes[i].inert,target!==i);assert.equal(panes[i].classList.active,target===i);
  assert.equal(buttons[i].classList.active,target===i);assert.equal(panes[i].scrollTop,37+i*64);
 }
}
assert(js.includes('selectPanelTab("skills");\n            openAssistantModal(assistantId)'));
env.selectPanelTab('skills');assert(!panes[0].inert);
console.log('PASS 100 switches + status navigation');

env.selectPanelTab('services'); controls.settingsTrigger.click();assert(dialog.open);
controls.closeSettings.click(); assert(!dialog.open);assert(!panes[1].inert);assert.equal(panes[1].scrollTop,101);
env.selectPanelTab('skills');env.currentIsClassJournal=false;env.selectPanelTab('services');assert(panes[1].inert);
console.log('PASS settings return and logged-out state');
