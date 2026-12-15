const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname,'../static/app.js'),'utf8');
const run = source.slice(source.indexOf('function run(){'),source.indexOf('function saveRecent('));
const elements = {};
let url;
const state = {project:'D:/repos/example'};
const ctx = {state,requireProject:()=>true,$:id=>elements[id]??=( {} ),ciLiveReset:()=>{},setView:()=>{},setSteps:()=>{},URLSearchParams,EventSource:class{constructor(u){url=u}addEventListener(){}},ciLiveStream:null};
vm.createContext(ctx);vm.runInContext(run,ctx);
for(const q of ['Compare regression tests between ABC-12 and XYZ-34','Which tests changed for ABC-12?','What is the impact of changing arbitraryField?','Show Git history of Example.java','What is the impact of ABC-12?']){
 elements.question={value:q};ctx.run();const params=new URL(url,'http://localhost').searchParams;assert.equal(params.get('query'),q);assert.equal(params.get('project_path'),state.project);assert.equal(state.question,q);
}
assert.ok(source.includes("bind('impactSearch'"));assert.ok(source.includes("api('/api/requirement-impact/analyze'"));
console.log('5 ASK forwarding cases passed; dedicated impact route retained');
