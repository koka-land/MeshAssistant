const fs=require('fs'),vm=require('vm'),assert=require('assert/strict');
const js=fs.readFileSync(__dirname+'/../app/sidepanel.js','utf8');
class El {
 children=[];dataset={};events={};classList={toggle(){},add(){},remove(){}};selectors={};
 addEventListener(k,f){this.events[k]=f} setAttribute(k,v){this[k]=v} querySelectorAll(){return []}
 querySelector(k){return this.selectors[k]??=new El()}
 append(c){this.children.push(c);c.parentElement=this}
 insertBefore(c,x){this.children.splice(this.children.indexOf(x),0,c);c.parentElement=this}
 contains(c){return this.children.includes(c)}
 replaceChildren(){this.children=[]}
 remove(){this.parentElement.children=this.parentElement.children.filter(x=>x!==this)}
 showModal(){this.open=true}close(){this.open=false}focus(){}
}
const nodes={},get=id=>nodes[id]??=new El();
async function test(priv){
const db={favoriteAssistants:['skills','skills','lessons','cdz']};
const area={get:async keys=>Object.fromEntries([keys].flat().map(k=>[k,db[k]])),set:async data=>Object.assign(db,data)};
const env={document:{getElementById:get,createElement:()=>new El(),body:new El(),querySelectorAll:()=>[]},window:new El(),chrome:{extension:{inIncognitoContext:priv},storage:{local:priv?null:area,onChanged:{addListener(){}}}},MeshPrivateStorage:priv?area:null,navigator:{locks:{request:(k,f)=>f()}},isIncognitoPanelContext:()=>priv,activeModalAssistantId:null,currentIsClassJournal:true,roleShortcutsGrid:get('roleShortcutsGrid'),roleScreenTitle:new El(),roleEmptyState:new El(),dashScreenRole:new El(),syncWindowScrollEdges(){},performance};
vm.createContext(env);
vm.runInContext(js.slice(js.indexOf('const ROLE_CONFIG'),js.indexOf('const dashScreenHome'))+js.slice(js.indexOf('const FAVORITE_ASSISTANTS_STORAGE_KEY'),js.indexOf('function openRoleScreen(')),env);
await env.setFavoriteProfile(1);
const slots=()=>Array.from(env.slotsFor());
assert.deepEqual(slots(),['skills','lessons',null]);assert.equal(get('roleFavoritesGrid').hidden||false,false);
assert.equal(env.roleShortcutsGrid.children.length,priv?3:4);
if(priv){await env.toggleFavoriteAssistant('no-homework');assert.deepEqual(slots(),['skills','lessons','no-homework']);await env.setFavoriteProfile(2);assert.deepEqual(slots(),[null,null,null]);return}
await env.toggleFavoriteAssistant('metrics');assert.deepEqual(slots(),['skills','lessons','metrics']);
await env.toggleFavoriteAssistant('no-homework');assert(vm.runInContext('favoritePicker.open',env));
await vm.runInContext('favoritePicker.querySelector(".favorite-picker-grid").children[0].events.click()',env);
assert.deepEqual(slots(),['no-homework','lessons','metrics']);
await env.changeFavoriteSlots('teacher',slots(),env.droppedFavoriteSlots(slots(),'metrics',0,2));assert.equal(slots()[0],'metrics');
await env.setFavoriteProfile(2);assert.deepEqual(slots(),[null,null,null]);assert.equal(get('roleFavoritesBlock').hidden,false);
assert.equal(get('roleFavoritesGrid').children.filter(c=>c.dataset.favoriteSlot!==undefined).length,3);
await env.setFavoriteProfile(1);assert.deepEqual(slots(),['metrics','lessons','no-homework']);await env.toggleFavoriteAssistant('metrics');assert.equal(slots()[0],null);
}
test(false).then(()=>test(true)).then(()=>console.log('PASS favorite migration, slots, replace, drag, remove, profiles, private'));
