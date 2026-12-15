'use strict';
const $=id=>document.getElementById(id);let ciViewEpoch=0;const state={result:null,investigation:null,question:'',tab:'overview',view:'ask',project:'',recent:[]};
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
// Resolve issue links only from registered Jira sources in the selected workspace.
const jiraKeyPattern=/^[A-Z][A-Z0-9_]*-\d+$/;
function jiraTitle(value){
 const key=String(value??'');
 return jiraKeyPattern.test(key)?`<span data-ci-jira-key="${esc(key)}">${esc(key)}</span>`:esc(value);
}
function jiraBrowseUrl(key,sources,project){
 if(!jiraKeyPattern.test(key)||!project)return null;
 const prefix=key.slice(0,key.lastIndexOf('-'));
 const urls=new Set();let unresolved=false;
 for(const source of sources){
  if(source.source_type!=='JIRA'||normalizeProjectPath(source.project_path)!==normalizeProjectPath(project))continue;
  if(String(source.config?.project_key||'').toUpperCase()!==prefix)continue;
  try{
   const url=new URL(String(source.location||''));
   if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash){unresolved=true;continue;}
   url.pathname=url.pathname.replace(/\/+$/,'')+'/browse/'+encodeURIComponent(key);
   urls.add(url.href);
  }catch(_e){unresolved=true;}
 }
 return !unresolved&&urls.size===1?[...urls][0]:null;
}
let jiraSourceCache=null;
async function hydrateJiraLinks(){
 const project=state.project;
 const nodes=[...document.querySelectorAll('[data-ci-jira-key]:not([data-ci-jira-resolved])')];
 if(!project||!nodes.length)return;
 nodes.forEach(n=>n.dataset.ciJiraResolved='pending');
 if(!jiraSourceCache||jiraSourceCache.project!==project||Date.now()-jiraSourceCache.time>30000){
  jiraSourceCache={project,time:Date.now(),promise:api('/api/knowledge-sync/status').then(r=>Array.isArray(r.sources)?r.sources:[]).catch(()=>[])};
 }
 const sources=await jiraSourceCache.promise;
 if(state.project!==project)return;
 for(const node of nodes){
  if(!node.isConnected)continue;
  const key=node.dataset.ciJiraKey,url=jiraBrowseUrl(key,sources,project);
  node.dataset.ciJiraResolved='true';
  if(!url)continue;
  const a=document.createElement('a');a.href=url;a.target='_blank';a.rel='noopener noreferrer';a.textContent=key+' ↗';a.title='Open JIRA issue';node.replaceChildren(a);
 }
}
const fmt=x=>typeof x==='string'?x:JSON.stringify(x,null,2);
const item=(title,body)=>`<div class="item"><strong>${jiraTitle(title)}</strong><small>${esc(body)}</small></div>`;
const notice=s=>`<div class="notice">${esc(s)}</div>`;
function toast(msg){$('toast').textContent=msg;$('toast').style.display='block';setTimeout(()=>$('toast').style.display='none',3500)}
async function api(path,opts={}){if(!PROJECT_FREE_PATHS.has(path.split('?')[0])){if(!state.project)throw Error('Select an indexed project first.');path=projectApiPath(path);opts=projectBody(opts)}const requestOptions={...opts};if(!requestOptions.method||String(requestOptions.method).toUpperCase()==='GET')requestOptions.cache='no-store';const res=await fetch('/ui/api'+path,requestOptions);const data=await res.json().catch(()=>({}));if(!res.ok)throw Error(data.detail||`HTTP ${res.status}`);return data}
// A workspace project is required for every project-scoped operation.
const PROJECT_FREE_PATHS=new Set(['/health','/api/projects','/api/projects/register','/api/projects/import-git','/api/storage/status']);
function requireProject(){
 if(state.project)return true;
 toast('Select an indexed project before continuing.');
 const select=$('projectSelect');if(select){select.focus();select.style.outline='2px solid #e89b35';}
 return false;
}
function projectApiPath(path){
 const [pathname,query='']=path.split('?');
 if(PROJECT_FREE_PATHS.has(pathname))return path;
 const params=new URLSearchParams(query);
 if(pathname!=='/api/mapping-intelligence/documents'||!params.has('project_path'))params.set('project_path',state.project);
 return pathname+'?'+params.toString();
}
function projectBody(opts){
 if(!opts.body||typeof opts.body!=='string')return opts;
 try{const data=JSON.parse(opts.body);if(data&&typeof data==='object'&&!Array.isArray(data)){
  return {...opts,body:JSON.stringify({...data,project_path:state.project,project:state.project})};
 }}catch(_e){}
 return opts;
}
function updateProjectGate(){
 const ready=Boolean(state.project);
 const bar=$('ciProjectTop');if(bar){bar.classList.toggle('ci-ready',ready);$('ciProjectStatus').textContent=ready?'● Active':'● Required';}
 document.querySelectorAll('#nav button[data-view], #workspaceMenu, #newAnalysis, [data-open], [data-question], [data-recent], #followupSend, #export, #clearRecent').forEach(el=>{el.disabled=!ready});
 ['run','question','followup'].forEach(id=>{const el=$(id);if(el)el.disabled=!ready});
 const syncBtn=$('syncProjectBtn');if(syncBtn)syncBtn.disabled=!ready||syncBtn.dataset.busy==='true';
}
function changeProject(path){jiraSourceCache=null;ciViewEpoch++;if(ciLiveStream){ciLiveStream.close();ciLiveStream=null;}if(impactGitStream){impactGitStream.close();impactGitStream=null;}
 ciLiveReset(path);state.project=path;state.result=null;state.investigation=null;state.question='';state.impactFocusOverride=null;state.tab='overview';
 $('question').value='';$('mainBody').innerHTML=notice(path?'Project changed. Run a new analysis for the selected project.':'Select a project to begin.');
 $('runState').textContent=path?'Ready':'Project required';
 $('run').disabled=!path;
 updateProjectGate();
 try{if(path)localStorage.setItem('ci_selected_project',path);else localStorage.removeItem('ci_selected_project')}catch(_e){}
 loadView(state.view);
 ciWorkspaceState(path?'Ready for a new investigation':'Select a project','idle');
}
function normalizeProjectPath(path){return String(path||'').trim().replace(/\\/g,'/').replace(/\/+$/,'').toLowerCase()}
// Mapping records belong to an indexed project root, never to a source folder.
// Do not rewrite the selected workspace project for other API calls.
async function mappingDocumentProjectPath(){
 const selected=String(state.project||'').trim();
 if(!selected)return selected;
 const key=normalizeProjectPath(selected);
 try{
  const result=await api('/api/knowledge-sync/status');
  const sources=Array.isArray(result?.sources)?result.sources:[];
  const match=sources.find(source=>{
   if(!source.project_path)return false;
   const root=normalizeProjectPath(source.project_path);
   const location=normalizeProjectPath(source.location);
   return root===key || (location===key && key!==root && key.startsWith(root+'/'));
  });
  if(match)return String(match.project_path);
 }catch(e){console.warn('Could not resolve mapping project from Knowledge Hub sources:',e)}
 // Legacy workspace entries sometimes point to the docs folder itself.
 // Only strip a recognized folder suffix, never an arbitrary path component.
 if(/\/(docs|mappings)$/i.test(key))return selected.replace(/[\\/](docs|mappings)[\\/]*$/i,'');
 return selected;
}

async function syncKnowledgeSource(id, selected, progress){
 const path='/api/knowledge-sync/sources/'+encodeURIComponent(id)+'/sync-job';
 let job=await api(path,{method:'POST'}), failures=0;
 while(job.status==='RUNNING'){
  if(state.project!==selected)throw Error('Project changed; background synchronization continues.');
  progress(job.stage || 'Waiting for background knowledge synchronization…');
  await new Promise(resolve=>setTimeout(resolve,5000));
  if(state.project!==selected)throw Error('Project changed; background synchronization continues.');
  try{job=await api(path);failures=0;}catch(e){
   if(++failures>=15)throw Error('Synchronization status unavailable; job may still be running. Click Sync to reconnect. '+e.message);
  }
 }
 if(job.status==='NOT_FOUND')throw Error('Backend restarted; click Sync to resume using saved indexes.');
 if(job.status==='FAILED')return {...job.result,status:'FAILED'};
 if(job.status!=='COMPLETED')throw Error('Unexpected synchronization status: '+job.status);
 return job.result;
}

async function syncSelectedProject(){
 if(!requireProject())return;
 const selected=state.project, btn=$('syncProjectBtn'),status=$('syncProjectStatus');
 if(btn.dataset.busy==='true')return;
 btn.dataset.busy='true';btn.disabled=true;status.textContent='Checking sources…';ciWorkspaceState('Synchronizing project knowledge','running');
 try{
  status.textContent='Refreshing source code index…';
  await api('/api/projects/select',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({project_path:selected})});
  if(state.project!==selected)return;
  let sourceIndex=await api('/api/rag/index/start',{method:'POST'});
  while(sourceIndex.status==='RUNNING'){
   if(state.project!==selected)return;
   status.textContent=`Source indexing: ${sourceIndex.stage||'queued'} · ${sourceIndex.files_processed||0}/${sourceIndex.total_files||'?'} files · ${sourceIndex.chunks||0} chunks`;
   await new Promise(resolve=>setTimeout(resolve,2000));
   if(state.project!==selected)return;
   sourceIndex=await api('/api/rag/index/status');
  }
  if(state.project!==selected)return;
  if(sourceIndex.status!=='READY')throw Error(sourceIndex.error||'Source indexing failed');
  ciLiveStep(`Source index: ${sourceIndex.index_status||'READY'} · ${sourceIndex.chunks??0} chunks`,'done');
  const data=await api('/api/knowledge-sync/status');
  const sources=Array.isArray(data.sources)?data.sources:[];
  const eligible=sources.filter(x=>x.enabled===true&&normalizeProjectPath(x.project_path)===normalizeProjectPath(selected));

  if(state.project!==selected){status.textContent='Project changed; sync cancelled';return}
  let ok=0,skipped=0,changed=0;const errors=[];
  for(const source of eligible){
   if(state.project!==selected){status.textContent='Project changed; remaining sync cancelled';return}
   status.textContent=`Syncing ${ok+errors.length+1}/${eligible.length}: ${source.name||source.source_type}`;
   try{
    const result=await syncKnowledgeSource(source.id,selected,msg=>{status.textContent=(source.name||source.id)+': '+msg});
    if(result.status==='FAILED'||Number(result.failed||0)>0){errors.push((source.name||source.id)+': '+(result.error||'sync failed'));continue}
    ok++;skipped+=Number(result.skipped||0);changed+=Number(result.created||0)+Number(result.updated||0);
   }catch(e){errors.push((source.name||source.id)+': '+e.message)}
  }
  if(state.project!==selected){status.textContent='Sync finished for previous project';return}
  status.textContent='Checking historical Git index…';
  let history=await api('/api/projects/history-sync',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({project_path:selected})});
  while(history.status==='RUNNING'){
   if(state.project!==selected){status.textContent='Historical indexing continues for previous project';return}
   status.textContent=`Historical indexing in progress (${history.provider})…`;
   await new Promise(resolve=>setTimeout(resolve,2000));
   if(state.project!==selected)return;
   history=await api('/api/projects/history-sync');
  }
  if(history.status!=='READY')throw Error(history.error||('Historical indexing status: '+history.status+(history.error_type?' ('+history.error_type+')':'')+'; click Sync project again.'));
  if(state.project!==selected)return;
  const historyMessage=`History: ${history.provider||'Git'} · ${history.reused?'reused':'updated'}`+(Number.isFinite(history.bytes)?` · ${(history.bytes/1048576).toFixed(2)} MiB`:'');
  status.textContent=historyMessage;
  ciLiveStep(historyMessage,'done');
  status.textContent=historyMessage+' · '+(errors.length?`Sync: ${ok}/${eligible.length} sources succeeded`:`✓ ${ok} sources synced · ${changed} changed · ${skipped} unchanged`);
  if(errors.length)toast('Sync errors: '+errors.join('; '));
  else toast('Project knowledge synchronized. Run ASK again to refresh evidence.');
  // Never reuse stale investigation evidence after a sync.
  ciViewEpoch++;state.result=null;state.investigation=null;state.impactFocusOverride=null;state.tab='overview';
  if(state.view==='ask'){$('runState').textContent='Ready';$('question').value='';state.question='';}
  ciLiveReset(selected);
  await loadView(state.view);
  // Always render a durable, nonempty workspace after sync; do not depend on a tab click.
  if(state.project!==selected)return;
  if(state.view==='ask')restoreAskAfterSync(selected,ok,eligible.length,changed,skipped,errors);
  else ciWorkspaceState(errors.length?'Sync completed with errors':'Project knowledge synchronized','done');

 }catch(e){if(state.project!==selected)return;status.textContent='Sync failed: '+e.message;ciWorkspaceState('Sync failed: '+e.message,'error');toast(e.message)}
 finally{btn.dataset.busy='false';updateProjectGate()}
}
// Persistent investigation workspace, visible even before the first agent event.
function ciWorkspaceState(message,kind='idle'){
 const panel=$('ciLive');if(!panel)return;
 panel.hidden=false;
 ciLiveStatus(message);
 panel.dataset.status=kind;
 const timeline=$('ciLiveTimeline');
 if(timeline&&!timeline.children.length)ciLiveStep(message,kind==='error'?'error':kind==='done'?'done':'running');
}
function restoreAskAfterSync(project,ok,total,changed,skipped,errors){
 if(state.project!==project||state.view!=='ask')return;
 setView('ask');
 state.result=null;state.investigation=null;state.tab='overview';
 const msg=errors.length?`Sync completed with ${errors.length} source error(s).`:`Knowledge sync complete: ${ok}/${total} sources, ${changed} changed, ${skipped} unchanged.`;
 // Render directly instead of treating the empty state as a backend answer.
 $('mainTitle').textContent='Ready for a new investigation';
 $('mainBody').innerHTML=`<div class="ci-sync-ready"><h3>Project knowledge synchronized</h3><p>${esc(msg)}</p><p>Selected project: <strong>${esc(project)}</strong></p><p>Ask a question above to investigate updated evidence. Previous results have been cleared.</p></div>`;
 setVisible('metrics',false);setVisible('insightsPanel',false);setVisible('bottomGrid',false);setVisible('rightbar',false);
 ciLiveStep('Knowledge sources synchronized','done');ciWorkspaceState(msg,errors.length?'warning':'done');
 $('run').disabled=false;
}
function listOf(data){if(Array.isArray(data))return data;for(const k of ['results','items','projects','documents','sources','releases','scenarios','data'])if(Array.isArray(data?.[k]))return data[k];return []}
function textAnswer(r){return r?.answer||r?.message||r?.summary||r?.response||JSON.stringify(r,null,2)}
function findLinks(str){return esc(str).replace(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/commit\/[a-f0-9]{7,40}/gi,u=>`<a href="${u}" target="_blank" rel="noopener noreferrer">${u} ↗</a>`)}
function mappingContent(r){
 const rows=Array.isArray(r.mapping_rows)?r.mapping_rows:[];
 const docs=Array.isArray(r.mapping_documents)?r.mapping_documents:[];
 let html=`<section class="ci-result"><div class="ci-result-head"><div><div class="ci-eyebrow">KNOWLEDGE HUB · SOURCE-VERIFIED</div><h3>Mapping documents for ${esc(r.attribute||'attribute')}</h3><div class="ci-sub">${rows.length} mapping row${rows.length===1?'':'s'} · ${docs.length} document${docs.length===1?'':'s'}</div></div><span class="ci-status">${esc(r.status||'FOUND')}</span></div>`;
 if(!rows.length)return html+notice(r.answer||'No imported mapping evidence found.')+'</section>';
 html+=docs.map(d=>`<div class="ci-document"><div class="ci-document-title">▤ ${esc(d.filename||d.title||d.document||'Mapping document')}</div><div class="ci-sub">${esc(d.row_count??0)} matching rows · Document #${esc(d.document_id||'—')}</div>${d.source_ref?`<div class="ci-filepath">${esc(d.source_ref)}</div>`:''}</div>`).join('');
 html+=rows.map(x=>{const p=x.provenance||{};return `<article class="ci-mapping-card"><div class="ci-lineage"><div class="ci-endpoint"><div class="ci-eyebrow">${esc(x.source_type||'SOURCE')}</div><strong>${esc(x.source_path||'Not specified')}</strong></div><div class="ci-direction" aria-label="maps to">→</div><div class="ci-endpoint"><div class="ci-eyebrow">TARGET · ${esc(x.target_class||'CLASS')}</div><strong>${esc(x.target_expression||x.target_attribute||'Not specified')}</strong></div></div><div class="ci-rule"><div class="ci-eyebrow">TRANSFORMATION RULE</div><div>${esc(x.mapping_rule||'Not specified')}</div></div><details class="ci-provenance"><summary>Evidence provenance</summary><div><b>Workbook:</b> ${esc(p.document||'—')}<br><b>Sheet:</b> ${esc(p.sheet||'—')}<br><b>Row:</b> ${esc(p.row??'—')}<br><b>Document version:</b> ${esc(p.document_version||'Not supplied')}<br><b>Source reference:</b> ${esc(p.source_ref||'—')}</div></details></article>`}).join('');
 return html+'<div class="ci-boundary">Imported mapping evidence. Git/code relationships are not inferred from this result.</div></section>';
}
// Impact Analysis is a read-only composition of graph evidence and imported SQL workbook rows.
// An imported row is never promoted into a Neo4j relationship or verified code impact.
function renderImpactLineage(r){
 const rows=Array.isArray(r.mapping_rows)?r.mapping_rows:[];
 const docs=Array.isArray(r.mapping_documents)?r.mapping_documents:[];
 const graph=Array.isArray(r.mappings)?r.mappings:[];
 const graphCount=Number.isFinite(Number(r.graph_mapping_count))?Number(r.graph_mapping_count):graph.length;
 const documentCount=Number.isFinite(Number(r.document_mapping_count))?Number(r.document_mapping_count):rows.length;
 const project=r.project||state.project||'';
 let html=`<section class="ci-result impact-result"><div class="ci-result-head"><div><div class="ci-eyebrow">IMPACT ANALYSIS · ${esc(r.attribute||'ATTRIBUTE')}</div><h3>Mapping and dependency evidence</h3><div class="ci-sub">${esc(project||'No project context returned')}</div></div><span class="ci-status ${r.status==='NO_MATCH'?'ci-status-muted':''}">${esc(r.status||'UNKNOWN')}</span></div>`;
 if(rows.length){
  html+=`<div class="impact-counters"><div><strong>${documentCount}</strong><span>Document mapping rows</span></div><div><strong>${docs.length}</strong><span>Mapping documents</span></div>${graphCount?`<div><strong>${graphCount}</strong><span>Graph relationships</span></div>`:''}</div>`;
  html+=mappingContent({...r,source:'MAPPING_DOCUMENT_EVIDENCE'});
 }else if(!graph.length){html+=notice('No imported mapping rows or graph relationships were returned for this attribute and project.');}
 if(graph.length){html+=`<details class="impact-graph" open><summary>Verified graph relationships (${graph.length})</summary><div class="evidence">${esc(fmt(graph))}</div></details>`;}
 if(r.engineering_impact){html+=`<details class="impact-graph" open><summary>Engineering impact returned by backend</summary><div class="evidence">${esc(fmt(r.engineering_impact))}</div></details>`;}
 else html+=`<div class="ci-boundary">${esc(r.note||'Graph-based engineering impact is not established by this response. Imported Excel mappings are documentary evidence, not verified Neo4j relationships.')}</div>`;
 html+=`<details class="impact-graph"><summary>Raw API response · JSON</summary><pre class="impact-json">${esc(fmt(r))}</pre></details></section>`;
 return html;
}
// Shared evidence-first layout. Only real backend evidence is counted as evidence.
const array=x=>Array.isArray(x)?x:[];
const compact=(s,n=170)=>String(s??'').replace(/\s+/g,' ').slice(0,n);
const evidenceCard=(icon,title,body,tag='')=>`<section class="ev-card"><div class="ev-card-head"><h3><span aria-hidden="true">${icon}</span> ${esc(title)}</h3>${tag?`<span class="ev-tag">${esc(tag)}</span>`:''}</div><div class="ev-card-body">${body}</div></section>`;
const evidenceLine=(title,detail='',sub='')=>`<div class="ev-line"><strong>${jiraTitle(title)}</strong>${detail?`<div>${esc(detail)}</div>`:''}${sub?`<small>${esc(sub)}</small>`:''}</div>`;
const evidenceGrid=cards=>`<div class="ev-grid">${cards.join('')}</div>`;
const technicalDetails=r=>`<details class="ev-technical"><summary>Technical details and source data</summary><p>Evidence and suggestions are kept separate. A requirement mention does not prove a code dependency or test execution.</p><pre class="impact-json">${esc(fmt(r))}</pre></details>`;
function jiraCardsFromAnswer(answer){
 const ids=[...new Set((String(answer||'').match(/\b[A-Z][A-Z0-9]+-\d+\b/g)||[]))].slice(0,15);
 return ids.map(id=>evidenceLine(id,'Mentioned in the response','Check the underlying JIRA record for its relationship'));
}
// Normalize QA evidence without treating suggestions or empty objects as executed tests.
function testRecords(r){
 const out=[];
 const requestedAttribute=String(r?.attribute||'').trim();
 const normAttr=v=>String(v||'').toLowerCase().replace(/[^a-z0-9]/g,'');
 const matchesAttribute=t=>{
  if(!requestedAttribute)return true;
  const declared=String(t.attribute||'').trim();
  if(declared)return normAttr(declared)===normAttr(requestedAttribute);
  const text=[t.scenario,t.expected].filter(Boolean).join(' ');
  return new RegExp('(^|[^a-z0-9])'+requestedAttribute.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'(?=$|[^a-z0-9])','i').test(text);
 };
 const sources=[r, r?.engineering_evidence].filter(x=>x&&typeof x==='object');
 const keys=['test_evidence','test_documents','test_baselines','jira_test_baselines','qa_documents','test_cases','test_suites','qa','test_cases'];
 const add=(kind,value,name='')=>{
  if(value===null||value===undefined)return;
  if(Array.isArray(value)){value.forEach(x=>add(kind,x,name));return;}
  if(typeof value==='object'){
   if(!Object.keys(value).length)return;
   // TestSuiteService.search returns {count, items:[...]}; counts are metadata, not records.
   if(Array.isArray(value.items)||Array.isArray(value.results)||Array.isArray(value.records)||Array.isArray(value.test_cases)){
    add(kind,value.items||value.results||value.records||value.test_cases,name);return;
   }
   if(value.count===0||value.unique_count===0)return;
   const recordFields=['test_id','test_case_id','scenario_code','document_id','filename','source_ref','jira','name','title','test_name','test_case','scenario','description','baseline_version','release_key'];
   if(recordFields.some(k=>value[k]!==undefined)){if(matchesAttribute(value))out.push({kind,name,value});return;}
   Object.entries(value).forEach(([key,v])=>{
    if(['count','unique_count','status','project_path','execution_verified','note','total','limit'].includes(key))return;
    add(kind,v,key);
   });return;
  }
  if(typeof value==='string'&&value.trim())out.push({kind,name,value:{description:value}});
 };
 sources.forEach(source=>keys.forEach(key=>add(key,source[key])));
 const seen=new Set();return out.filter(row=>{const id=JSON.stringify([row.kind,row.value]);if(seen.has(id))return false;seen.add(id);return true});
}
function testEvidenceHtml(r){
 const records=testRecords(r);
 if(!records.length)return evidenceCard('▦','Test evidence','<p class="ev-muted">No imported test cases or linked test documents were returned.</p>','No records');
 const tests=new Map(),other=[];
 records.forEach(({kind,name,value:t})=>{
  if(!t.test_id&&!t.test_case_id){other.push({kind,name,value:t});return;}
  const id=String(t.test_id||t.test_case_id);
  if(!tests.has(id))tests.set(id,{...t,sources:[],statuses:new Set()});
  const merged=tests.get(id);
  const source=[t.source_kind||'',t.source_filename||t.filename||'',t.source_ref||''].filter(Boolean).join(' · ');
  if(source&&!merged.sources.includes(source))merged.sources.push(source);
  if(t.execution_status)merged.statuses.add(t.execution_status);
 });
 const answer=String(r.answer||'');
 const recorded=new Map();
 // A recorded execution mentioned in the backend answer is displayed as a reported record,
 // never as independently verified CI execution.
 for(const match of answer.matchAll(/-\s+([A-Za-z0-9_-]+):[^\n]*\| execution=(PASSED|FAILED|SKIPPED|NOT_VERIFIED)([\s\S]*?)(?=\n-\s+[A-Za-z0-9_-]+:|\n\n|$)/g)){
  const ref=(match[3].match(/Recorded evidence:\s*([^;\n]+)/)||[])[1];
  if(ref)recorded.set(match[1],{status:match[2],ref:ref.trim()});
 }
 const body=[...tests.entries()].map(([id,t])=>{
  const report=recorded.get(id);
  const detail=[t.scenario||t.description||'',t.operation||'',t.expected?'Expected: '+t.expected:''].filter(Boolean).join(' · ');
  const status=report?`Recorded ${report.status} (user-supplied)`:([...t.statuses].join(', ')||'Execution not verified');
  return `<div class="ev-line"><strong>${esc(id)} · ${esc(t.scenario||'Test case')}</strong><div>${esc(detail)}</div><small>${esc(status)}</small>${report?`<small>${esc(report.ref)}</small>`:''}<details class="ev-test-sources"><summary>Document sources · ${t.sources.length}</summary>${t.sources.map(x=>`<div class="ev-muted">${esc(x)}</div>`).join('')}</details></div>`;
 });
 other.forEach(({kind,name,value:t})=>body.push(evidenceLine(t.title||t.filename||t.name||name||'Test document',t.source_ref||t.description||'',kind.replace(/_/g,' '))));
 return evidenceCard('▦',`Test evidence · ${tests.size} unique case${tests.size===1?'':'s'}`,body.join(''),`${records.length} imported record${records.length===1?'':'s'} · execution separate`);
}
function releaseBaselineHtml(r){
 const scenarios=array(r.project_release_baselines).filter(x=>x&&typeof x==='object');
 if(!scenarios.length)return '';
 const captured=scenarios.filter(x=>x.baseline_captured===true||x.active_baseline_id!=null||x.active_baseline_version!=null);
 const uncaptured=scenarios.filter(x=>!captured.includes(x));
 const cards=[];
 cards.push(evidenceCard('◇',`Project scenarios · ${scenarios.length}`,scenarios.map(b=>{
  const title=[b.http_method,b.endpoint].filter(Boolean).join(' ')||b.scenario_name||b.scenario_code||'Scenario';
  const detail=b.scenario_name&&title!==b.scenario_name?b.scenario_name:'';
  const sub=b.baseline_captured===true?'Baseline captured':b.active_baseline_version!=null?'Active baseline version '+b.active_baseline_version:'Baseline not captured';
  return evidenceLine(title,detail,sub);
 }).join(''),'Project-wide · attribute coverage not verified'));
 if(captured.length)cards.push(evidenceCard('▤',`Captured scenario baselines · ${captured.length}`,captured.map(b=>evidenceLine(b.active_baseline_name||b.scenario_code||b.scenario_name||'Captured baseline',b.active_baseline_version!=null?'Version '+b.active_baseline_version:'',b.active_release_version!=null?'Release version '+b.active_release_version:'Attribute linkage not verified')).join(''),'Project-wide'));
 else cards.push(evidenceCard('▤','Captured scenario baselines · 0','<p class="ev-muted">None of the returned project scenarios has a captured baseline. Historical immutable release snapshots are not included in this response; use the Releases workspace to view them.</p>','No captured records'));
 return cards.join('');
}
function codeImpactHtml(r){
 const sources=[r,r.engineering_evidence].filter(x=>x&&typeof x==='object');
 const methods=[],apis=[];
 const collect=(arr,value)=>{
  if(Array.isArray(value))value.forEach(x=>collect(arr,x));
  else if(typeof value==='string'&&value.trim())arr.push(value.trim());
  else if(value&&typeof value==='object'){
   if(value.method||value.method_name||value.name||value.signature){arr.push([value.class_name||value.class||'',value.method||value.method_name||value.signature||value.name].filter(Boolean).join('.'));}
   else if(value.path||value.endpoint||value.route){arr.push([value.http_method||value.verb||'',value.path||value.endpoint||value.route].filter(Boolean).join(' '));}
   else Object.values(value).forEach(v=>collect(arr,v));
  }
 };
 sources.forEach(x=>{
  ['affected_methods','changed_methods','java_methods','methods'].forEach(k=>collect(methods,x[k]));
  ['affected_apis','affected_endpoints','api_endpoints','endpoints'].forEach(k=>collect(apis,x[k]));
 });
 const unique=x=>[...new Set(x)].filter(Boolean);
 const m=unique(methods),a=unique(apis),cards=[];
 if(m.length)cards.push(evidenceCard('⌘',`Java methods · ${m.length}`,m.map(x=>evidenceLine(x)).join(''),'Code evidence'));
 if(a.length)cards.push(evidenceCard('⇄',`Affected APIs · ${a.length}`,a.map(x=>evidenceLine(x)).join(''),'Backend-reported'));
 return cards;
}
function qaLookupHtml(r){
 const key=r.jira?.jira_id||(/^[A-Z][A-Z0-9]+-\d+$/.test(r.input||'')?r.input:'');
 const attrs=array(r.attributes).join(', ')||(!key?r.input||'':'');
 return `<section class="ev-qa-lookup"><h3>Additional QA document search</h3><p class="ev-muted">Search imported test plans and baseline knowledge separately. Search matches are not automatically linked or executed tests.</p><button type="button" class="primary" id="lookupImpactQa">Search QA documents</button><div id="impactQaResults" aria-live="polite"></div></section>`;
}
async function lookupImpactQa(r){if(!requireProject())return;
 const target=$('impactQaResults');if(!target)return;
 const key=r.jira?.jira_id||(/^[A-Z][A-Z0-9]+-\d+$/.test(r.input||'')?r.input:'');
 const attrs=array(r.attributes).join(' ')||(!key?r.input||'':'');
 const query=`Find imported test documents, test cases and release test baselines related to ${[key,attrs].filter(Boolean).join(' ')} in project ${r.project||state.project||'current project'}. List document names, scenarios, baseline versions and source references. Distinguish indexed documents from executed tests.`;
 target.innerHTML=notice('Searching indexed QA documents…');
 try{
  const data=await api('/api/knowledge-agent/ask',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({query})});
  const records=testRecords(data);
  const answer=typeof textAnswer(data)==='string'?textAnswer(data):'';
  target.innerHTML=records.length?testEvidenceHtml(data):`<div class="ev-card"><div class="ev-card-body"><strong>QA knowledge search result</strong><div class="ev-readable">${esc(answer||'No indexed QA document details were returned.').replace(/\n/g,'<br>')}</div><small>Separate knowledge search; not a verified JIRA-to-test link or test execution.</small></div></div>`;
 }catch(e){target.innerHTML=notice(`QA lookup unavailable: ${e.message}`)}
}
// Normalize Git commit evidence returned by either Impact Analysis or the ASK agent.
function impactGitCommits(r){
 const sources=[...array(r.git_commits),...array(r.verified_commits)];
 for(const group of Object.values(r.git_commit_evidence||{})){
  if(Array.isArray(group))sources.push(...group);
  else if(group&&typeof group==='object')sources.push(...array(group.commits));
 }
 const unique=new Map();
 for(const c of sources){
  if(!c||typeof c!=='object')continue;
  const sha=String(c.commit||c.sha||c.hash||c.commit_sha||'').trim();
  if(!sha)continue;
  if(!unique.has(sha))unique.set(sha,c);
 }
 return [...unique.values()];
}
// The impact endpoint may omit Git history even when ASK can retrieve it.
// Fetch it from the same project-scoped ASK stream without changing workspaces.
let impactGitStream=null;
function retrieveImpactGit(r,mode,value,project,container){
 if(impactGitStream){impactGitStream.close();impactGitStream=null;}
 const status=container.querySelector('#impactGitStatus');
 if(impactGitCommits(r).length){if(status)status.remove();return;}
 if(status)status.textContent='Checking Git history through ASK…';
 const query=mode==='jira'?`Show verified Git commits for JIRA ${value}. Include commit hashes, subjects and links.`:`Show Git commits associated with ${mode==='attribute'?'attribute':'requirement'} ${value} in this project. Include commit hashes, subjects and links. Do not infer commits from JIRA mentions.`;
 const stream=new EventSource('/ui/agent/events?'+new URLSearchParams({query,project_path:project,project}).toString());
 impactGitStream=stream;
 const finish=message=>{stream.close();if(impactGitStream===stream)impactGitStream=null;if(status&&status.isConnected)status.textContent=message;};
 stream.addEventListener('STATE_SNAPSHOT',e=>{
  if(state.project!==project||state.view!=='impact'||!container.isConnected){finish('');return;}
  let answer;try{answer=JSON.parse(e.data).result}catch(_){return;}
  if(!answer||typeof answer!=='object')return;
  const commits=impactGitCommits(answer);
  if(commits.length){
   r.git_commit_evidence=answer.git_commit_evidence||r.git_commit_evidence;
   r.git_commits=commits;
   container.innerHTML=renderRequirementImpact(r);
   const qa=container.querySelector('#lookupImpactQa');if(qa)qa.onclick=()=>lookupImpactQa(r);
   finish('');
  } // A snapshot without Git evidence is not terminal; wait for RUN_FINISHED.
 });
 stream.addEventListener('RUN_ERROR',()=>finish('Git lookup unavailable. Other impact evidence is still shown.'));
 stream.addEventListener('RUN_FINISHED',()=>finish('No verified Git commits were returned by ASK for this project and query.'));
 stream.onerror=()=>finish('Git lookup unavailable. Other impact evidence is still shown.');
}
function historicalFiles(r){return impactGitCommits(r).flatMap(c=>array(c.java_files).map(f=>({...f,commit:c})));}
function historicalLink(url,label){return typeof url==='string'&&/^https?:\/\/[^\s]+$/i.test(url)?`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)} ↗</a>`:esc(label);}
function historicalSource(f,m){const c=f.commit,removed=m?.change==='REMOVED',rev=removed?c.parent:c.sha,line=removed?m?.old_line:m?.line;const t=c.source_url_template;if(!t||!rev)return '';return t.replace('{revision}',encodeURIComponent(rev)).replace('{path}',String(f.file).split('/').map(encodeURIComponent).join('/'))+(line?'#L'+Number(line):'');}
function historicalTests(r){const tests=historicalFiles(r).filter(f=>f.is_test).flatMap(f=>array(f.changed_methods).map(m=>({f,m})));return tests.length?`<div class="ci-impact-panel"><h4>Historical test method changes · ${tests.length}</h4><p class="ev-muted">Commit source evidence, not executed tests or imported QA records.</p>${tests.map(({f,m})=>`<div class="ev-line">${historicalLink(historicalSource(f,m),m.method)} · ${esc(m.change)}<small>${esc(f.file)}</small></div>`).join('')}</div>`:'';}
function historicalOverview(r){const commits=impactGitCommits(r),files=historicalFiles(r);if(r.mode!=='jira'||!commits.some(c=>Array.isArray(c.java_files)))return '';const changes=files.flatMap(f=>array(f.changed_methods).map(m=>({f,m})));const metrics=[[commits.length,'Git commits'],[new Set(commits.flatMap(c=>array(c.changed_files))).size,'Changed files'],[changes.filter(x=>!x.f.is_test).length,'Production method changes'],[changes.filter(x=>x.f.is_test).length,'Test method changes']];return `<section class="ci-impact-highlights"><h3>Historical impact overview</h3><div class="ci-impact-metrics">${metrics.map(([n,l])=>`<div><b>${n}</b><span>${l}</span></div>`).join('')}</div>${files.map(f=>`<details class="ci-source-group"><summary>${historicalLink(historicalSource(f),f.file)} · ${array(f.changed_methods).length} changes</summary>${array(f.changed_methods).map(m=>`<div class="ev-line">${historicalLink(historicalSource(f,m),m.method)} · ${esc(m.change)}</div>`).join('')}<pre style="white-space:pre-wrap;overflow-wrap:anywhere">${array(f.diff_lines).map(esc).join('\n')}</pre><small>Available diff excerpt; not a complete method body.</small></details>`).join('')}${historicalTests(r)}<p class="ev-muted">Historical caller hierarchy and test execution are not established by these diffs.</p></section>`;}
function requirementImpactHighlights(r){
 if(isUnmatchedAttribute(r))return '';
 const historical=historicalOverview(r);
 if(historical&&r.java_evidence?.status==='LIVE_SCOPE_LIMIT')return historical+`<p class="ev-muted">Live repository-wide analysis skipped due to repository size; current source coverage is not established.</p>`;
 const review=r.operation_evidence?.role_review||{};
 const primary=array(review.priority_operations),secondary=array(review.conditional_or_other_operations);
 const ops=[...primary,...secondary];
 const paths=ops.reduce((n,o)=>n+array(o.candidate_call_paths).length,0);
 const methods=array(r.java_evidence?.methods),fields=array(r.java_evidence?.fields);
 const gaps=array(r.operation_evidence?.mapping_source_gaps);
 const recommendations=array(r.regression_recommendations);
 const sourceStatus=String(r.java_evidence?.status||'NOT_CHECKED');
 if(!ops.length&&!methods.length&&!gaps.length&&sourceStatus==='SCANNED')return '';
 const sourceWarning=sourceStatus!=='SCANNED'?`<div class="ci-impact-panel ci-gap-panel"><h4>Source analysis unavailable</h4><p class="ev-muted">${esc(sourceStatus)} — Java source was not scanned. Zero source counts do not mean no impact. Confirm the selected project's local source path is accessible to the backend.</p></div>`:'';
 const metrics=`<div class="ci-impact-metrics"><div><b>${ops.length||array(r.affected_operations).length}</b><span>REST operations</span></div><div><b>${methods.length}</b><span>Java method mentions</span></div><div><b>${paths}</b><span>Candidate call paths</span></div><div><b>${gaps.length}</b><span>Mapping gaps</span></div><div><b>${recommendations.length}</b><span>Suggested tests</span></div></div>`;
 const operation=(o)=>{
  const role=array(o.requirement_roles).join(' + ')||'REVIEW';
  const priority=String(o.change_review_priority||'REVIEW').toLowerCase();
  const chains=array(o.candidate_call_paths);
  const body=chains.length?chains.map(c=>`<div class="ci-chain">${array(c.path).map((step,i)=>`<div class="ci-chain-step"><strong>${esc(step.class||'Class')}.${esc(step.method||'method')}()</strong><small>${esc(step.file||'')}:${esc(step.line||'—')}</small></div>${i<array(c.path).length-1?'<div class="ci-chain-arrow">↓</div>':''}`).join('')}<small>Matched: ${esc(array(c.matched_attributes).join(', '))} · source-backed candidate, not AST</small></div>`).join(''):'<p class="ev-muted">No resolved attribute call path. This does not establish that the API is unaffected.</p>';
  return `<details class="ci-impact-operation"><summary><span class="ci-priority ci-priority-${esc(priority)}">${esc(o.change_review_priority||'REVIEW')}</span><strong>${esc(o.http_method||'HTTP')} ${esc(o.endpoint||'')}</strong><span class="ci-op-role">${esc(role)}</span><small>${chains.length} paths</small></summary><div class="ci-operation-body"><p>${esc(o.role_reason||o.reason||'Requires review')}</p><p class="ev-muted">${esc(o.role_evidence_note||'Role inferred from requirement')}</p>${body}</div></details>`;
 };
 let html=`<section class="ci-impact-highlights"><h3>Pre-development impact overview</h3><p class="ev-muted">Review priorities are inferred; candidate source paths are not verified execution traces.</p>${metrics}`;
 html+=sourceWarning;
 if(ops.length)html+=`<div class="ci-impact-panel"><h4>Prioritized REST operations</h4>${primary.map(operation).join('')}${secondary.length?`<details class="ci-conditional"><summary>Conditional / regression operations (${secondary.length})</summary>${secondary.map(operation).join('')}</details>`:''}</div>`;
 if(gaps.length)html+=`<div class="ci-impact-panel ci-gap-panel"><h4>Mapping-to-source gaps</h4>${gaps.map(g=>evidenceLine(g.attribute||'Attribute',g.classification||'',g.note||'')).join('')}</div>`;
 if(methods.length){
  const groups=new Map();
  methods.forEach(m=>{const file=String(m.file||'Unknown source');if(!groups.has(file))groups.set(file,[]);groups.get(file).push(m)});
  const groupHtml=[...groups.entries()].map(([file,items])=>{
   const name=file.replace(/\\/g,'/').split('/').pop();
   const isTest=/^(src[\\/])test[\\/]/i.test(file);
   return `<details class="ci-source-group"><summary><span class="ci-source-file">${esc(name)}</span><span class="ci-source-count">${items.length} method${items.length===1?'':'s'}${isTest?' · test':''}</span></summary><div class="ci-source-path">${esc(file)}</div><div class="ci-source-items">${items.map(m=>evidenceLine(`${m.method||'method'}()`,`Line ${m.line||'—'}`,`Attributes: ${array(m.matched_attributes).join(', ')}`)).join('')}</div></details>`;
  }).join('');
  html+=`<details class="ci-impact-panel ci-methods"><summary>Java source evidence · ${methods.length} method mentions · ${groups.size} files · ${fields.length} fields</summary><p class="ev-muted">Grouped by Java source file. Method mentions are source evidence, not proof of JIRA implementation.</p>${groupHtml}${fields.length?`<details class="ci-source-group ci-fields-group"><summary>Field declarations <span class="ci-source-count">${fields.length} fields</span></summary><div class="ci-source-items">${fields.map(f=>evidenceLine(`${f.file||''}:${f.line||'—'}`,f.text||'')).join('')}</div></details>`:''}</details>`;
 }
 if(recommendations.length)html+=`<div class="ci-impact-panel"><h4>Recommended regression scenarios · not executed</h4>${recommendations.map(t=>evidenceLine(t.scenario||t.title||'Test scenario','','REQUIREMENT_DERIVED_NOT_EXECUTED')).join('')}</div>`;
 return historical+html+'</section>';
}
// Deterministic question-specific presentation. Evidence stays sourced from the ASK response.
// Never infer implementation status from the chosen view.
function impactFocus(query){
 const q=String(query||'').toLowerCase();
 if(/\b(mapping|mappings|mapped|workbook|xml mapping|source gap|mapping gap)\b/.test(q)&&/\b(show|find|list|compare|identify|gap|mapping)\b/.test(q))return 'mappings';
 if(/\b(regression|test cases?|tests?|coverage|qa)\b/.test(q)&&/\b(show|find|list|recommend|suggest|coverage|regression)\b/.test(q))return 'tests';
 if(/\b(release|baseline|version|history|historical|timeline)\b/.test(q)&&/\b(show|find|list|compare|history|release|baseline)\b/.test(q))return 'releases';
 if(/\b(api|apis|endpoint|endpoints|rest operations?|call paths?|dependency paths?|affected operations?)\b/.test(q)&&/\b(show|find|list|trace|which|affected|call paths?)\b/.test(q))return 'apis';
 return 'all';
}
function impactFocusToolbar(focus){
 const labels={all:'Complete impact',apis:'Affected APIs',mappings:'Mapping gaps',tests:'Regression tests',releases:'Release history'};
 return `<nav class="ci-impact-focus" aria-label="Impact result views">${Object.entries(labels).map(([id,label])=>`<button type="button" class="ci-focus-button ${focus===id?'active':''}" data-impact-focus="${id}" aria-pressed="${focus===id}">${esc(label)}</button>`).join('')}</nav>`;
}
function renderFocusedImpact(r,focus){
 const review=r.operation_evidence?.role_review||{};
 const primary=array(review.priority_operations),secondary=array(review.conditional_or_other_operations);
 const opHtml=o=>{const paths=array(o.candidate_call_paths);return `<details class="ci-impact-operation"><summary><span class="ci-priority ci-priority-${esc(String(o.change_review_priority||'review').toLowerCase())}">${esc(o.change_review_priority||'REVIEW')}</span><strong>${esc(o.http_method||'')} ${esc(o.endpoint||'')}</strong><span class="ci-op-role">${esc(array(o.requirement_roles).join(' + '))}</span><small>${paths.length} paths</small></summary><div class="ci-operation-body"><p>${esc(o.role_reason||o.reason||'Review required')}</p>${paths.length?paths.map(c=>`<div class="ci-chain">${array(c.path).map((node,i)=>`<div class="ci-chain-step"><strong>${esc(node.class)}.${esc(node.method)}()</strong><small>${esc(node.file)}:${esc(node.line)}</small></div>${i<array(c.path).length-1?'<div class="ci-chain-arrow">↓</div>':''}`).join('')}<small>Matched attributes: ${esc(array(c.matched_attributes).join(', '))} · candidate, not AST</small></div>`).join(''):'<p class="ev-muted">No source-backed attribute path resolved. Impact is not ruled out.</p>'}</div></details>`};
 let heading='',content='';
 if(focus==='apis'){
  heading='Affected APIs and candidate call paths';
  content=`<p class="ev-muted">Review priorities are inferred, not verified changes. Expand each operation to inspect available source-backed candidates.</p>${primary.length||secondary.length?[...primary,...secondary].map(opHtml).join(''):notice('No prioritized operation evidence returned for this request.')}`;
 }else if(focus==='mappings'){
  heading='Mapping-to-source comparison';
  const gaps=array(r.operation_evidence?.mapping_source_gaps),rows=array(r.mappings);
  content=`<h4>Implementation review gaps · ${gaps.length}</h4>${gaps.length?gaps.map(g=>evidenceLine(g.attribute,g.classification,g.note)).join(''):notice('No mapping-to-source gap reported by the backend.')}<h4>Imported mapping rows · ${rows.length}</h4>${rows.map(x=>evidenceLine(`${x.source_path||'Source'} → ${x.target_expression||x.target_attribute||'Target'}`,x.mapping_rule||'',`${x.provenance?.document||'Document'} · row ${x.provenance?.row||'—'}`)).join('')||notice('No imported mapping rows returned.')}`;
 }else if(focus==='tests'){
  heading='Regression recommendations and coverage';
  const recs=array(r.regression_recommendations),existing=array(r.test_cases),scenarios=array(r.scenarios);
  content=historicalTests(r)+`<p class="ev-muted">Recommendations are not test executions. Existing scenarios and imported tests are shown separately.</p><h4>Recommended · ${recs.length}</h4>${recs.map(t=>evidenceLine(t.scenario||t.title||'Recommendation',t.classification||'NOT_EXECUTED')).join('')||notice('No recommendations returned.')}<h4>Existing scenarios · ${scenarios.length}</h4>${scenarios.map(x=>evidenceLine(x.name||x.scenario||x.scenario_id||'Scenario',x.description||'')).join('')||notice('No matching existing scenarios returned.')}<h4>Imported test cases · ${existing.length}</h4>${existing.map(x=>evidenceLine(x.title||x.name||x.test_case_id||'Test case',x.status||'Execution not verified')).join('')||notice('No imported test cases returned.')}`;
 }else if(focus==='releases'){
  heading='Release history and baselines';
  const releases=array(r.releases),baselines=array(r.baselines||r.release_baselines);
  content=`<p class="ev-muted">Historical release evidence must be retrieved and linked by the backend; no release impact is inferred from this requirement alone.</p><h4>Releases · ${releases.length}</h4>${releases.map(x=>evidenceLine(x.release_key||x.version||x.name||'Release',x.summary||'')).join('')||notice('No linked release history returned for this JIRA.')}<h4>Baselines · ${baselines.length}</h4>${baselines.map(x=>evidenceLine(x.version||x.name||x.id||'Baseline',x.summary||'')).join('')||notice('No linked baseline evidence returned.')}<p class="ev-muted">${esc(array(r.unavailable).find(x=>/release baseline/i.test(x))||'No verified release-to-JIRA linkage supplied.')}</p>`;
 }
 return `<div class="ev-dashboard"><div class="ci-impact-panel"><h3>${esc(heading)}</h3>${content}</div><details class="ev-technical"><summary>Technical response and provenance</summary>${technicalDetails(r)}</details></div>`;
}
function renderAdaptiveImpact(r){
 if(isUnmatchedAttribute(r))return unmatchedAttributeView(r);
 const focus=state.impactFocusOverride||impactFocus(state.question);
 return impactFocusToolbar(focus)+(focus==='all'?renderRequirementImpact(r):renderFocusedImpact(r,focus));
}
function isUnmatchedAttribute(r){
 // Discovered controllers are not evidence of an attribute dependency.
 return r?.mode==='attribute'&&r?.status==='NO_MATCH'&&
  !array(r.java_evidence?.methods).length&&!array(r.java_evidence?.fields).length&&
  !array(r.historical_jiras).length&&!array(r.mappings).length&&
  !array(r.scenarios).length&&!array(r.operation_evidence?.potentially_related).length;
}
function unmatchedAttributeView(r){
 const count=Number(r.java_evidence?.files_scanned||0);
 return `<section class="ci-result ci-no-match" role="status"><div class="ci-result-head"><div><div class="ci-eyebrow">PROJECT-SCOPED ATTRIBUTE INVESTIGATION</div><h3>No matching attribute evidence found</h3></div><span class="ci-status ci-status-muted">NO_MATCH</span></div><p><strong>Attribute:</strong> ${esc(r.input||array(r.attributes)[0]||'Unknown')}</p><p><strong>Project:</strong> ${esc(r.project||state.project)}</p><p>${count?`Scanned ${count} Java source files. `:''}No matching methods, fields, JIRA requirements, mapping rows, or test cases were identified in the available evidence.</p><p class="ci-boundary">The project contains REST endpoints, but none has a source-backed path to this attribute. They are not classified as affected. No match within the analyzed scope does not prove the absence of every possible dependency.</p><details><summary>Discovered endpoints (not linked to this attribute) · ${array(r.operation_evidence?.other_discovered).length}</summary>${array(r.operation_evidence?.other_discovered).map(o=>`<div class="ev-line">${esc(o.http_method)} ${esc(o.endpoint)} · NO ATTRIBUTE PATH</div>`).join('')||notice('No endpoints discovered')}</details></section>`;
}
function renderRequirementImpact(r){
 if(isUnmatchedAttribute(r))return unmatchedAttributeView(r);
 const jiras=array(r.historical_jiras),rows=array(r.mappings),scenarios=array(r.scenarios),conflicts=array(r.mapping_conflicts),recs=array(r.regression_recommendations);
 const code=array(r.code_impact?.candidates),verified=array(r.verified_code_changes),git=impactGitCommits(r),releases=array(r.releases);
 const current=r.jira?.jira_id? [{jira_id:r.jira.jira_id,summary:r.jira.summary,relationship:'CURRENT_REQUIREMENT'}]:[];
 const allJiras=[...current,...jiras.filter(j=>j.jira_id!==r.jira?.jira_id)];
 const cards=[];
 if(git.length)cards.push(evidenceCard('⑂',`Git changes · ${git.length}`,git.map(c=>{const sha=c.commit||c.sha||c.hash||c.commit_sha||'';const url=c.url;return `<div class="ev-line"><strong>${historicalLink(url,sha)}</strong><div>${esc(c.subject||c.message||'Commit')}</div><small>${esc(c.file||'')}</small>${c.pull_request_url?historicalLink(c.pull_request_url,'View pull request'):''}</div>`}).join(''),'Git evidence'));
 if(allJiras.length)cards.push(evidenceCard('▣',`JIRA · ${allJiras.length}`,allJiras.map(j=>evidenceLine(j.jira_id,j.summary,j.relationship==='CURRENT_REQUIREMENT'?'Selected JIRA':'Related requirement mention')).join(''),'Requirements'));
 if(rows.length){
  const groups=new Map(),seen=new Set();
  for(const x of rows){
   const v=x.provenance||{};
   const identity=[v.document_id||v.source_ref||v.document||'',v.sheet||'',v.row||'',x.source_path||'',x.target_expression||x.target_attribute||''].join('|');
   if(seen.has(identity))continue;seen.add(identity);
   const key=String(v.document_id||v.source_ref||v.document||'Unknown document');
   if(!groups.has(key))groups.set(key,{name:v.document||'Mapping document',source:v.source_ref||'',rows:[]});
   groups.get(key).rows.push(x);
  }
  const sections=[...groups.values()].map(g=>`<details class="ev-technical" open><summary>${esc(g.name)} · ${g.rows.length} rows</summary><p class="ev-muted">${esc(g.source)}</p>${g.rows.map(x=>evidenceLine(`${x.source_path||'Source'} → ${x.target_expression||x.target_attribute||'Target'}`,`Rule: ${x.mapping_rule||'Not specified'}`,`${x.provenance?.sheet||''} row ${x.provenance?.row||'—'}`)).join('')}</details>`).join('');
  cards.push(evidenceCard('▤',`Mapping documents · ${groups.size} documents · ${seen.size} rows`,sections,'Documented · versions kept separate'));
 }
 cards.push(testEvidenceHtml(r));
 if(scenarios.length)cards.push(evidenceCard('◇',`Related scenarios · ${scenarios.length}`,scenarios.map(x=>evidenceLine(x.scenario_code||x.name||'Scenario',x.name||'',`${x.http_method||''} ${x.endpoint||''} · Potential match`)).join(''),'Possible match'));
 if(verified.length)cards.push(evidenceCard('⌘',`Git-changed Java methods · ${verified.length}`,verified.map(c=>evidenceLine(`${c.method||'Method'} · ${c.change||'changed'}`,`${c.file||''}${c.line?':'+c.line:''}`,`Commit ${String(c.commit_sha||'').slice(0,12)} · source diff evidence`)).join(''),'Verified commit'));
 if(code.length&&!array(r.java_evidence?.methods).length){
  const attrTokens=array(r.attributes).map(a=>String(a).toLowerCase());
  const evidence=code.flatMap(c=>array(c.source_evidence)).filter(e=>{
    const statement=String(e.statement||'').toLowerCase();
    return attrTokens.some(a=>statement.includes(a)||statement.includes(a.replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase()));
  });
  const info=evidence.length
    ? evidence.slice(0,10).map(e=>evidenceLine(e.method_candidate||'Source candidate',`${e.file||''}:${e.line||''}`,compact(e.statement,180))).join('')
    : '<p>No direct firstName/lastName source statement was identified by the current heuristic scan. Generic validation and exception-handler matches have been hidden; method-level tracing is still needed.</p>';
  cards.push(`<details class="ev-technical"><summary>Java source evidence · ${evidence.length} direct attribute match${evidence.length===1?'':'es'}</summary><p>Source text matches are not verified dependency paths or implemented CAS-6 changes.</p>${info}</details>`);
 }
 if(releases.length)cards.push(evidenceCard('▧',`Release evidence · ${releases.length}`,releases.map(x=>evidenceLine(x.version||x.release_key||x.name||'Release',x.summary||'')).join('')));
 if(recs.length)cards.push(evidenceCard('✓',`Suggested tests · ${recs.length}`,recs.map(x=>evidenceLine(x.scenario||x.title||'Test recommendation','','Suggested, not executed')).join(''),'Recommendations'));
 
 let alerts=conflicts.map(c=>`<div class="ev-alert"><strong>${esc(c.attribute||'Mapping rule needs review')}</strong><div>Requirement: ${esc(c.requirement||'')}</div><div>Document: ${esc(c.document_rule||'')}</div></div>`).join('');
 const title=r.jira?.summary||r.input||'Impact analysis';
 return `<div class="ev-dashboard">${requirementImpactHighlights(r)}${!r.operation_evidence?.role_review?proposedOperationCards(r).join(''):''}<div class="ev-heading"><div><h2>${esc(title)}</h2><p>${jiraTitle(r.jira?.jira_id||r.input||'')} ${array(r.attributes).map(a=>`<span class="impact-chip">${esc(a)}</span>`).join(' ')}</p></div></div>${alerts?`<section class="ev-attention"><h3>Needs attention</h3>${alerts}</section>`:''}${evidenceGrid(cards)}${!git.length?'<div id="impactGitStatus" class="ci-sub" role="status" aria-live="polite">Git history not yet checked.</div>':''}${qaLookupHtml(r)}${technicalDetails(r)}</div>`;
}
// Presentation is directed by the backend's validated LLM DSL, never by UI regex.
// Older ASK stream responses without presentation_plan display every evidence section.
const ASK_SECTIONS = Object.freeze({JIRA:'jira',GIT:'code',CODE:'code',MAPPINGS:'mappings',TESTS:'tests',RELEASES:'releases',SCENARIOS:'scenarios'});
function askPresentation(result){
 const plan=result?.presentation_plan;
 if(!plan||plan.schema_version!=='1.0'||!Array.isArray(plan.primary_sections)||plan.complete_impact===true){
  return {all:true,primary:new Set(),source:'ALL_EVIDENCE_FALLBACK'};
 }
 const valid=plan.primary_sections.filter(id=>Object.hasOwn(ASK_SECTIONS,id));
 if(!valid.length)return {all:true,primary:new Set(),source:'ALL_EVIDENCE_FALLBACK'};
 return {all:false,primary:new Set(valid.map(id=>ASK_SECTIONS[id])),source:plan.planner||'BACKEND'};
}
function proposedOperationCards(r){
 const ops=array(r.affected_operations);
 if(!ops.length)return [];
 const priority={POST:0,PUT:1,PATCH:2,GET:3,DELETE:4};
 const ordered=[...ops].sort((a,b)=>(priority[a.http_method]??9)-(priority[b.http_method]??9));
 const counts=ordered.reduce((acc,o)=>(acc[o.http_method]=(acc[o.http_method]||0)+1,acc),{});
 const short=Object.entries(counts).map(([method,count])=>`${method} ${count}`).join(' · ');
 const entries=ordered.map(o=>evidenceLine(`${o.http_method||'HTTP'} ${o.endpoint||''}`,
   `${o.controller_method||''}${o.controller_file?' · '+o.controller_file:''}`,
   `${o.classification||'INFERRED'} · ${o.reason||'Requires code-path verification'}`)).join('');
 return [`<details class="ev-technical ci-operations-compact" style="margin:0 0 12px;padding:0;overflow:hidden">
   <summary style="cursor:pointer;padding:12px 16px;font-weight:600">Potentially affected HTTP operations · ${ops.length} <span style="font-size:12px;font-weight:400;opacity:.8;margin-left:8px">${esc(short)} · Expand</span></summary>
   <div style="padding:0 16px 12px"><p style="margin:0 0 8px;font-size:12px;opacity:.8">Controller entry points only; attribute-to-operation dependencies are not yet verified.</p>${entries}</div>
  </details>`];
}
function attributeEvidenceBanner(r){
 if(!['COMBINED_ATTRIBUTE_EVIDENCE','COMPLETE_ATTRIBUTE_HISTORY'].includes(r?.source))return '';
 const verified=array(r.attribute_verified_paths),candidates=array(r.unverified_attribute_paths);
 const endpoints=paths=>[...new Set(paths.map(p=>p.endpoint).filter(Boolean))];
 const row=(title,items,empty)=>`<details class="ev-technical" open><summary>${esc(title)} · ${items.length}</summary><div style="padding:12px">${items.length?items.map(x=>`<div>${esc(x)}</div>`).join(''):esc(empty)}</div></details>`;
 return `<section class="ci-result"><h3>Attribute impact · ${esc(r.attribute||'')}</h3><p class="ci-sub">Source evidence is distinct from candidate relationships. QA imports are not proof of execution.</p>
 ${row('Attribute-verified API paths',endpoints(verified),'No attribute-specific endpoint independently established')}
 ${row('Unverified API candidates',endpoints(candidates),'No additional candidates')}
 <p class="ci-sub">${esc(array(r.verified_change_jiras).join(', ')||'No verified semantic JIRA changes')}</p></section>`;
}
// Server-side historical pagination; retain the existing project-scoped ASK flow.
function historicalPagination(r){
 const p=r?.pagination;if(r?.source!=='SYMBOL_JIRA_HISTORY'||!p)return '';
 const page=Number(p.page),pages=Number(p.total_pages),total=Number(p.total_commits),size=Number(p.page_size);
 if(![page,pages,total,size].every(Number.isSafeInteger)||page<1||pages<1||size<1)return '';
 const button=(n,label,disabled=false)=>`<button type="button" data-ci-history-page="${n}" style="padding:4px 8px;min-height:26px;border:1px solid ${n===page?'#60a5fa':'#30475b'};border-radius:5px;background:${n===page?'#234568':'transparent'};opacity:${disabled&&n!==page?0.45:1}" ${disabled?'disabled':''} ${n===page?'aria-current="page"':''}>${esc(label)}</button>`;
 const numbers=[...new Set([1,...Array.from({length:5},(_,i)=>page+i-2).filter(n=>n>=1&&n<=pages),pages])].sort((a,b)=>a-b);
 return `<nav aria-label="Historical commit pages" style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:4px 0;line-height:1.4"><span class="ci-sub">Page ${page} of ${pages} · ${total} matching commits</span>${button(page-1,'Previous',page<=1)}${numbers.map((n,i)=>(i&&n>numbers[i-1]+1?'… ':'')+button(n,String(n),n===page)).join('')}${button(page+1,'Next',page>=pages)}</nav>`;
}
document.addEventListener('click',event=>{
 const button=event.target.closest?.('[data-ci-history-page]');if(!button||button.disabled)return;
 const r=state.result,p=r?.pagination,n=Number(button.dataset.ciHistoryPage);
 if(state.view!=='ask'||r?.source!=='SYMBOL_JIRA_HISTORY'||!p||!Number.isSafeInteger(n)||n<1||n>p.total_pages||n===p.page||$('run').disabled)return;
 const base=String(r.query||state.question||'').replace(/\s+page\s+\d+\s*[.!?]?$/i,'').trim();if(!base)return;
 $('question').value=base+(n===1?'':' Page '+n);run();
});
// Normalize Git-only history for presentation; subject keys are mentions, not verified links.
function historicalGroups(r,git){
 const groups=Object.create(null);
 if(!Object.values(git||{}).some(g=>array(g?.commits).length)&&array(r.git_commits).length)git={GIT:{commits:r.git_commits}};
 for(const [key,g] of Object.entries(git||{}))for(const c of array(g?.commits)){
  const keys=jiraKeyPattern.test(key)?[key]:[...new Set((String(c.subject||c.message||'').match(/\b[A-Z][A-Z0-9_]*-\d+\b/gi)||[]).map(k=>k.toUpperCase()))];
  for(const k of keys.length?keys:['GIT']) (groups[k]??={commits:[]}).commits.push(c);
 }
 return groups;
}
// Group only explicit backend associations; never infer membership from answer text.
function groupedHistoricalJiras(r,git){
 const stamp=c=>Date.parse(c?.committed_at||'')||0;
 const latest=g=>Math.max(0,...array(g?.commits).map(stamp));
 const dateLabel=c=>stamp(c)?new Date(c.committed_at).toISOString().replace('T',' ').slice(0,19)+' UTC':'';
 const groups=Object.entries(historicalGroups(r,git)||{}).filter(([key,g])=>(jiraKeyPattern.test(key)||key==='GIT')&&array(g?.commits).some(c=>c?.sha||c?.commit||c?.hash));
 if(!groups.length)return historicalPagination(r);
 groups.sort((a,b)=>latest(b[1])-latest(a[1]));
 let previousMonth=null;
 const known=[...array(r.jiras),...array(r.historical_jiras),...array(r.jira_issues),...array(r.engineering_evidence?.historical_jiras),...array(r.engineering_evidence?.jira_issues),...(r.jira?[r.jira]:[])];
 return `<section class="ci-result" style="display:block;white-space:normal;padding:12px;line-height:1.4"><div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin:0 0 4px"><h3 style="margin:0;padding:0">Historical evidence · ${new Set(groups.flatMap(([,g])=>array(g.commits).map(c=>c.sha||c.commit||c.hash).filter(Boolean))).size} commits</h3><span class="ci-sub" style="margin:0">Newest first ↓</span></div><p class="ci-sub" style="margin:0 0 6px;padding:0">JIRA keys may be inferred from commit subjects; this is not proof of issue implementation. Matching commits returned by the backend; counts are not necessarily complete issue history.</p>${historicalPagination(r)}${groups.map(([key,g])=>{
  const unique=new Map();for(const c of array(g.commits)){const sha=c?.sha||c?.commit||c?.hash;if(sha&&!unique.has(sha))unique.set(sha,c);}
  const ordered=[...unique].sort((a,b)=>stamp(b[1])-stamp(a[1]));
  const newest=ordered[0]?.[1];
  const month=newest?.committed_at?newest.committed_at.slice(0,7):'Date unavailable';
  const heading=month!==previousMonth?`<h4 style="margin:12px 0 5px;padding:0;font-size:13px;line-height:1.4">${esc(/^\d{4}-\d{2}$/.test(month)?new Date(month+'-01T00:00:00Z').toLocaleDateString('en-US',{month:'long',year:'numeric',timeZone:'UTC'}):month)}</h4>`:'';previousMonth=month;
  const record=known.find(j=>(j?.jira_id||j?.jira_key||j?.key)===key)||{};
  const indexed=r._jiraSummaries?.[key]||record.summary||(record.metadata_available!==false?record.title:'');
  const title=key==='GIT'?'No JIRA key in commit subject':indexed||('Git subject (JIRA metadata unavailable): '+(newest?.subject||record.title||'Unavailable'));
  const patchCounts=new Map();for(const [,c] of ordered)if(c.patch_id)patchCounts.set(c.patch_id,(patchCounts.get(c.patch_id)||0)+1);
  return `${heading}<details class="ev-technical" style="margin:0 0 5px;padding:0;min-height:0;white-space:normal;line-height:1.4"><summary style="padding:7px 10px;margin:0;min-height:0;cursor:pointer;line-height:1.4"><span style="display:inline-flex;vertical-align:middle;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;width:calc(100% - 22px)"><span>${key==='GIT'?'Commits without JIRA association':historicalLink(r.jira_links?.[key],key)} · ${unique.size} commit${unique.size===1?'':'s'}</span><span class="ev-muted" style="font-size:12px">${esc(dateLabel(newest))}</span></span><div class="ev-muted" style="margin:2px 0 0 14px;padding:0;line-height:1.4">${esc(title)}</div></summary><template data-ci-lazy>${ordered.map(([sha,c])=>`<div class="ev-line"><strong>${historicalLink(c.url||c.commit_url||r.git_commit_links?.[sha],sha.slice(0,12))}</strong><div class="ev-muted">${esc(dateLabel(c)||'Commit date unavailable')} · Author: ${esc(c.author||c.author_name||'Unavailable')}${c.committer?' · Committer: '+esc(c.committer):''}</div><div>${esc(c.subject||c.message||'Commit')}</div>${array(c.changed_files).map(f=>`<div class="ev-muted">${esc(typeof f==='string'?f:f.file||f.path||'')}</div>`).join('')}${c.patch_id&&patchCounts.get(c.patch_id)>1?'<div class="ev-muted">Equivalent patch; individual commit retained</div>':''}${historicalLink(c.url||c.commit_url||r.git_commit_links?.[sha],'Open commit')}${c.pull_request_url?' · '+historicalLink(c.pull_request_url,'Open pull request'):''}<details class="ev-technical"><summary>Code evidence</summary><template data-ci-lazy><pre style="white-space:pre-wrap;overflow-wrap:anywhere">${esc(fmt({changed_files:c.changed_files||[],symbol_matches:c.symbol_matches||{},java_files:c.java_files||[],diff_lines:c.diff_lines||[]}))}</pre></template></details></div>`).join('')}</template></details>`;
 }).join('')}${historicalPagination(r)}</section>`;
}
function renderHistoricalImpact(r){
 const commits=impactGitCommits(r), files=historicalFiles(r);
 const production=files.filter(f=>f.is_test===false), tests=files.filter(f=>f.is_test===true);
 const testRows=Object.values(r.historical_test_changes||{}).flatMap(array);
 const testByFile=new Map(testRows.map(f=>[JSON.stringify([f.commit_sha,f.file]),f]));
 const methods=f=>array(f.changed_methods);
 const fileCard=(f,isTest)=>{
  const evidence=isTest?testByFile.get(JSON.stringify([f.commit.sha,f.file])):f;
  const changes=isTest?(evidence?methods(evidence):methods(f).filter(m=>m.is_test_method===true)):methods(f);
  const helpers=isTest?array(evidence?.other_changed_methods):[];
  const row=m=>`<div class="ev-line">${historicalLink(historicalSource(f,m),m.method||'Method')} · ${esc(m.change||'Changed')}</div>`;
  return `<details class="ci-source-group"><summary>${historicalLink(historicalSource(f),f.file)} · ${changes.length} ${isTest?'test':'method'} changes</summary><div class="ev-line">${historicalLink(f.commit.url||r.git_commit_links?.[f.commit.sha],String(f.commit.sha||'').slice(0,12))}</div>${changes.map(row).join('')||'<p class="ev-muted">No method-level changes resolved; file evidence retained.</p>'}${helpers.length?`<h5>Other changed methods</h5>${helpers.map(row).join('')}`:''}<pre style="white-space:pre-wrap;overflow-wrap:anywhere">${array(f.diff_lines).map(esc).join('\n')}</pre><small>Available diff excerpt</small></details>`;
 };
 const count=xs=>new Set(xs.map(f=>f.file)).size;
 const allPaths=new Set(commits.flatMap(c=>array(c.changed_files)).filter(f=>typeof f==='string'));
 const other=[...allPaths].filter(p=>!files.some(f=>f.file===p));
 const section=(title,rows,isTest)=>`<section class="ci-impact-panel"><h3>${title} · ${count(rows)} files</h3>${rows.map(f=>fileCard(f,isTest)).join('')||notice('No matching file-level evidence returned.')}</section>`;
 return `<div class="ev-dashboard"><section class="ci-impact-highlights"><h3>Overall impact</h3><div class="ci-impact-metrics">${[[commits.length,'Git commits'],[allPaths.size,'Changed paths'],[count(production),'Production files'],[count(tests),'Regression test files']].map(([n,l])=>`<div><b>${n}</b><span>${l}</span></div>`).join('')}</div><p class="ev-muted">Historical commit changes only. Current downstream impact and test execution are not verified.${r.jira_requirement_verified===false?' JIRA requirement metadata unavailable.':''}</p></section>${section('Production code',production,false)}${section('Regression tests',tests,true)}${other.length?`<details class="ev-technical"><summary>Other changed paths · ${other.length}</summary>${other.map(p=>`<div class="ev-line">${esc(p)}</div>`).join('')}</details>`:''}${groupedHistoricalJiras(r,r.git_commit_evidence||{})||''}${historicalDifferenceCards(r)}<details class="ev-technical"><summary>Full analysis text</summary><div class="ev-readable">${findLinks(textAnswer(r))}</div></details>${technicalDetails(r)}</div>`;
}
// Present only structured, commit-parent differences; never infer changes from prose.
function historicalDifferenceCards(r){
 const groups=Object.entries(r.git_commit_evidence||{});
 const rows=[];
 for(const [key,g] of groups){
  const seen=new Set();
  for(const c of array(g?.commits))for(const f of array(c.java_files)){
   const id=JSON.stringify([c.sha||c.commit,f.file]);
   if(!f.file||seen.has(id)||typeof f.is_test!=='boolean')continue;
   seen.add(id);rows.push({key,c,f});
  }
 }
 if(!rows.length)return '';
 const testsOnly=r.tests_only===true;
 const visible=rows.filter(x=>!testsOnly||x.f.is_test);
 const owners=new Map();
 for(const x of visible){if(!owners.has(x.f.file))owners.set(x.f.file,new Set());owners.get(x.f.file).add(x.key);}
 const shared=path=>owners.get(path).size>1;
  const method=(f,c,m)=>`<div class="ev-line">${historicalLink(historicalSource({...f,commit:c},m),m.method||'Method')} · ${esc(m.change||'Changed')}</div>`;
  const detail=({key,c,f})=>{
   const all=array(f.changed_methods),other=array(f.other_changed_methods);
   const methods=f.is_test?all.filter(m=>m.is_test_method===true):all;
   const helpers=f.is_test?[...other,...all.filter(m=>m.is_test_method!==true)]:[];
   const diff=array(f.diff_lines).filter(x=>typeof x==='string');
   const lines=diff.map(line=>`<span style="display:block;white-space:pre-wrap;overflow-wrap:anywhere;${line.startsWith('+')?'background:#16a34a20;color:inherit':line.startsWith('-')?'background:#dc262620;color:inherit':''}">${esc(line)}</span>`).join('');
   return `<div class="ev-line"><strong>${historicalLink(r.jira_links?.[key],key)}</strong> · ${historicalLink(c.url||c.commit_url||r.git_commit_links?.[c.sha],String(c.sha||c.commit||'').slice(0,12))}<div>${esc(c.subject||'')}</div>${methods.map(m=>method(f,c,m)).join('')||'<p class="ev-muted">No method-level changes resolved.</p>'}${helpers.length?'<h5>Other changed methods (not verified tests)</h5>'+helpers.map(m=>method(f,c,m)).join(''):''}${lines?'<pre style="margin:8px 0">'+lines+'</pre>':'<p class="ev-muted">No diff excerpt returned.</p>'}<small>Removed (−) and added (+) lines against this commit’s own parent; excerpt only.</small></div>`;
  };
 const card=(title,isTest)=>{
  const selected=visible.filter(x=>x.f.is_test===isTest&&!shared(x.f.file));
  const count=new Set(selected.map(x=>x.f.file)).size;
  const body=groups.map(([key])=>{
   const paths=new Map();for(const x of selected.filter(x=>x.key===key)){if(!paths.has(x.f.file))paths.set(x.f.file,[]);paths.get(x.f.file).push(x);}
   return `<details class="ci-source-group" open><summary>${historicalLink(r.jira_links?.[key],key)} · ${paths.size} files</summary>${[...paths].sort((a,b)=>a[0].localeCompare(b[0])).map(([path,items])=>`<details class="ci-source-group"><summary><span style="white-space:normal;overflow-wrap:anywhere">${esc(path)}</span></summary><template data-ci-lazy>${items.map(detail).join('')}</template></details>`).join('')||'<p class="ev-muted">No unique files in returned evidence.</p>'}</details>`;
  }).join('');
  return `<details class="ev-technical" style="grid-column:1/-1;min-width:0"><summary>${title} · ${count} files</summary><template data-ci-lazy><div style="padding:12px"><p class="ev-muted">Unique to each JIRA in returned evidence only. ${isTest?'Test execution not verified.':'Downstream impact not verified.'}</p>${body}</div></template></details>`;
 };
 const common=[...owners.keys()].filter(shared).sort();
 const commonCard=groups.length>1?`<details class="ev-technical" style="grid-column:1/-1;min-width:0"><summary>Common Changes · ${common.length} files</summary><div style="padding:12px"><p class="ev-muted">Shared files in returned evidence; expand to compare each JIRA’s own commit-parent differences.</p>${common.map(path=>`<details class="ci-source-group"><summary><span style="white-space:normal;overflow-wrap:anywhere">${esc(path)}</span></summary><template data-ci-lazy><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr));gap:12px">${groups.filter(([key])=>owners.get(path).has(key)).map(([key])=>`<section style="min-width:0;overflow-wrap:anywhere"><h4>${historicalLink(r.jira_links?.[key],key)}</h4>${visible.filter(x=>x.key===key&&x.f.file===path).map(detail).join('')}</section>`).join('')}</div></template></details>`).join('')||'<p class="ev-muted">No shared files in returned evidence.</p>'}</div></details>`:'';
 return (testsOnly?'':card('Code Changes',false))+card('Test Changes',true)+commonCard;
}

function renderAskEvidence(r){
 if(r?.source==='LOCAL_JIRA_HISTORY'&&r?.query_dsl?.intent==='JIRA_HISTORICAL_IMPACT')return renderHistoricalImpact(r);
 if(r?.intent==='JIRA_IMPACT_ANALYSIS'||r?.source==='JIRA_REQUIREMENT_IMPACT')return renderAdaptiveImpact(r);
 if(r?.source==='MAPPING_DOCUMENT_EVIDENCE'&&askPresentation(r).primary.has('mappings'))return `<div class="ev-dashboard">${mappingContent(r)}${technicalDetails(r)}</div>`;

 const answer=textAnswer(r),engineering=r.engineering_evidence||{},git=r.git_commit_evidence||engineering.git_commit_evidence||{},commits=Object.values(git).flatMap(v=>array(v?.commits));
 const urls=[...new Set(String(answer).match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/commit\/[a-f0-9]{7,40}/gi)||[])];
 const commitKeys=[...new Set([...commits.map(c=>c.commit||c.sha||c.hash).filter(Boolean),...urls.map(u=>u.split('/').pop())])];
 const candidateJiras=array(r.candidate_jiras||engineering.candidate_jiras).map(x=>typeof x==='string'?x:x?.jira_id||x?.key).filter(Boolean);
 const verifiedJiras=array(r.verified_change_jiras||engineering.verified_change_jiras).map(x=>typeof x==='string'?x:x?.jira_id||x?.key).filter(Boolean);
 const jiraKeys=[...new Set([...candidateJiras,...verifiedJiras,...Object.keys(git),...(String(answer).match(/\b[A-Z][A-Z0-9]+-\d+\b/g)||[])])].filter(x=>/^[A-Z][A-Z0-9]+-\d+$/.test(x));

 const rows=array(r.mapping_rows),docs=array(r.mapping_documents),scenarios=array(r.scenarios||r.affected_scenarios||r.business_scenarios);
 const presentation=askPresentation(r);
  const focus=presentation.all?'all':'selected';
 const cards=[];const related=[];
 const put=(kind,html)=>{if(presentation.all||presentation.primary.has(kind))cards.push(html);else related.push(html)};
 const grouped=groupedHistoricalJiras(r,git);
 if(grouped){if(presentation.all||presentation.primary.has('jira')||presentation.primary.has('code'))cards.push(grouped);else related.push(grouped);}
 if(r?.source==='LOCAL_JIRA_HISTORY'&&r.jira_comparison){const differences=historicalDifferenceCards(r);if(differences)cards.push(differences);}
 if(!grouped&&commitKeys.length)put('code',evidenceCard('⑂',`Git changes · ${commitKeys.length}`,commitKeys.map(k=>{const c=commits.find(c=>(c.commit||c.sha||c.hash)===k)||{};const url=urls.find(u=>u.endsWith(k));return `<div class="ev-line"><strong>${esc(k.slice(0,12))}</strong><div>${esc(c.subject||c.message||'Commit found in engineering evidence')}</div>${url?`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">Open commit ↗</a>`:''}</div>`}).join(''),'Commit evidence'));
 if(!grouped&&jiraKeys.length){
  const known=[...array(r.historical_jiras),...array(r.jiras),...array(r.jira_issues),...array(engineering.historical_jiras),...array(engineering.jira_issues),...(r.jira?[r.jira]:[])];
  const lookup=r._jiraSummaries||{};
  put('jira',evidenceCard('▣',`JIRA · ${jiraKeys.length}`,jiraKeys.map(k=>{
   const record=known.find(j=>(j.jira_id||j.jira_key||j.key)===k)||{};
   const subject=record.summary||record.title||lookup[k]||'';
   const relation=verifiedJiras.includes(k)?'Verified code change':candidateJiras.includes(k)?'Related requirement mention':'Mentioned in engineering evidence';
   return evidenceLine(k,subject||'Subject not available in indexed JIRA records',r.source==='PROJECT_SCOPED_JIRA_REQUIREMENT_SEARCH' ? `${record.created ? 'Created: '+record.created : 'Creation date unavailable'} · ${relation}` : relation);
  }).join(''),'Requirements'));
 }
 if(docs.length||rows.length)put('mappings',evidenceCard('▤',`Mapping documents · ${docs.length||rows.length}`,rows.map(x=>evidenceLine(x.provenance?.document||x.target_expression||'Mapping',`${x.source_path||''} → ${x.target_expression||x.target_attribute||''}`,`Rule: ${x.mapping_rule||'Not specified'} · ${x.provenance?.sheet||''} row ${x.provenance?.row??'—'}`)).join('')||docs.map(d=>evidenceLine(d.filename||d.title||'Document',d.source_ref||'')).join('')));
 codeImpactHtml(r).forEach(card=>put('code',card));
 if(testRecords(r).length)put('tests',testEvidenceHtml(r));
 if(array(r.project_release_baselines).length)put('releases',releaseBaselineHtml(r));
 if(scenarios.length)put('scenarios',evidenceCard('◇',`Scenarios · ${scenarios.length}`,scenarios.map(x=>evidenceLine(x.scenario_code||x.name||'Scenario',x.name||'')).join('')));
 const body=String(answer||'').trim();
 if(body&&!cards.length&&!related.length)cards.push(evidenceCard('▤','Analysis result',`<div class="ev-readable">${findLinks(body.replace(/^#{1,6}\s*/gm,'').replace(/\*\*/g,''))}</div>`));
 const focusLabel=[...presentation.primary].join(', ')||'requested evidence';
 const focusNotice=focus!=='all'&&!cards.length?notice(`No structured ${focusLabel?.toLowerCase()||'requested'} was returned for this question. Other retrieved evidence is available below.`):'';
 const relatedHtml=focus!=='all'&&related.length?`<details class="ev-technical"><summary>Related evidence · ${related.length} section${related.length===1?'':'s'}</summary>${evidenceGrid(related)}</details>`:'';
 return `<div class="ev-dashboard">${focusNotice}${cards.length?evidenceGrid(cards):focus==='all'?notice('No evidence was returned.'):''}${relatedHtml}${rows.length&&(presentation.all||presentation.primary.has('mappings'))?`<details class="ev-technical"><summary>Mapping source, target and transformation details</summary>${mappingContent(r)}</details>`:''}${body&&cards.length?`<details class="ev-technical"><summary>Full analysis text</summary><div class="ev-readable" style="padding:14px">${findLinks(body.replace(/^#{1,6}\s*/gm,'').replace(/\*\*/g,''))}</div></details>`:''}${technicalDetails(r)}</div>`;
}

function gitContent(r){
 const answer=textAnswer(r);const evidence=r.git_commit_evidence||{};
 let html='<section class="ci-result"><div class="ci-result-head"><div><div class="ci-eyebrow">ENGINEERING EVIDENCE</div><h3>Code & Git analysis</h3></div></div>';
 const urls=[...new Set((answer.match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/commit\/[a-f0-9]{7,40}/gi)||[]))];
 if(urls.length)html+=`<div class="ci-linklist"><div class="ci-eyebrow">VERIFIED COMMIT LINKS</div>${urls.map(u=>`<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">↗ ${esc(u.split('/').pop().slice(0,12))} · View GitHub commit</a>`).join('')}</div>`;
 html+=`<details class="ci-provenance" open><summary>Analysis details</summary><div class="evidence">${findLinks(answer)}</div></details>`;
 if(Object.keys(evidence).length)html+=`<div class="ci-boundary">JIRA associations and commit evidence are supplied by the backend.</div>`;
 return html+'</section>';
}
function content(r){return r?.source==='MAPPING_DOCUMENT_EVIDENCE'?mappingContent(r):(hasData(r?.git_commit_evidence)||/commit|git|jira/i.test(r?.answer||''))?gitContent(r):`<section class="ci-result"><div class="evidence">${findLinks(textAnswer(r))}</div></section>`}
function objectKeys(r,k){const x=r?.[k];return x&&typeof x==='object'?Object.values(x):[]}
function evidenceCount(r){const qa=r?.test_suites||r?.qa||{};let tests=0;for(const val of Object.values(qa)){if(val&&typeof val==='object')tests+=val.unique_count||val.count||0}return tests}
function hasData(x){return Array.isArray(x)?x.length>0:!!(x&&typeof x==='object'&&Object.keys(x).length)}
function setVisible(id,visible){const el=$(id);if(el)el.hidden=!visible}
function resultKind(r){return r?.source==='MAPPING_DOCUMENT_EVIDENCE'?'mapping':hasData(r?.git_commit_evidence)?'git':'other'}
function executionSummary(r){
 const kind=resultKind(r);
 if(kind==='mapping'){
  const docs=r.mapping_documents||[],rows=r.mapping_rows||[];
  return [['done',`Understood as: mapping search for ${r.attribute||'requested attribute'}`],['done',`Evidence: Knowledge Hub · ${docs.length} document(s) · ${rows.length} mapping row(s)`],['done','Source: imported mapping evidence']];
 }
 const info=[['done',`Response source: ${r.source||r.status||'ASK backend'}`]];
 if(hasData(r.git_commit_evidence))info.push(['done',`Historical Git evidence · ${Object.keys(historicalGroups(r,r.git_commit_evidence)).filter(k=>jiraKeyPattern.test(k)).length} JIRA reference(s)`]);
 info.push(['done','Evidence rendered from backend response']);return info;
}
function bindImpactFocusButtons(){
 $('mainBody').querySelectorAll('[data-impact-focus]').forEach(button=>button.addEventListener('click',()=>{state.impactFocusOverride=button.dataset.impactFocus;renderAnswer(state.result)}));
}
function investigationPanels(){
 const inv=state.investigation;
 if(!inv||!Array.isArray(inv.evidence)||!inv.evidence.length)return '';
 return `<section class="section"><h3>Investigation evidence</h3><p class="muted">Source-backed and candidate evidence are displayed separately; missing test records do not establish missing coverage.</p>${inv.evidence.map(panel=>`<details class="item"><summary><strong>${esc(panel.title)}</strong> · ${esc(panel.classification)}${panel.count===undefined?'':' · '+panel.count}</summary><pre class="evidence">${esc(fmt(panel.items))}</pre></details>`).join('')}${(inv.warnings||[]).map(w=>`<p class="muted">${esc(w)}</p>`).join('')}</section>`;
}
function renderAnswer(r){
 // Ownership-gate responses are terminal. Never derive evidence from the question text.
 if(r?.source==='WORKSPACE_JIRA_OWNERSHIP_GATE' && (r.status==='NOT_FOUND'||r.status==='PROJECT_REQUIRED')){
  state.result=r;
  $('mainTitle').textContent='Workspace JIRA lookup';
  $('mainBody').innerHTML=notice(r.answer||'No indexed JIRA evidence belongs to the selected workspace.')+technicalDetails(r);
  setVisible('metrics',false);setVisible('insightsPanel',false);setVisible('rightbar',false);setVisible('bottomGrid',false);
  document.querySelectorAll('#tabs [data-tab]').forEach(b=>{b.hidden=b.dataset.tab!=='overview';b.style.display=b.hidden?'none':''});
  state.tab='overview';
  return;
 }
 state.result=r;
 const mapping=resultKind(r)==='mapping';
 const commits=Object.values(r.git_commit_evidence||{}).flatMap(v=>v?.commits||[]);
 const jiraKeys=Object.keys(historicalGroups(r,r.git_commit_evidence)||{}).filter(k=>jiraKeyPattern.test(k));
 const qa=evidenceCount(r);
 const rows=r.mapping_rows||[],docs=r.mapping_documents||[];
 const scenarioData=r.scenarios||r.affected_scenarios||r.business_scenarios;
 const methodData=r.affected_methods||r.changed_methods;
 const paths=Object.values(r.commit_call_paths||{});
 const hasCode=commits.length>0||hasData(methodData)||paths.length>0;
 const hasScenarios=hasData(scenarioData);
 const metrics=[['mMethods',Array.isArray(methodData)?methodData.length:0,hasData(methodData)],['mMappings',rows.length, mapping&&rows.length>0],['mScenarios',Array.isArray(scenarioData)?scenarioData.length:0,hasScenarios],['mJiras',jiraKeys.length,jiraKeys.length>0],['mTests',qa,qa>0]];
 metrics.forEach(([id,value,visible])=>{const el=$(id);el.textContent=visible?String(value):'—';el.closest('.metric').hidden=!visible});
 setVisible('metrics',metrics.some(x=>x[2]));
 $('mainTitle').textContent=mapping?'Mapping evidence':hasCode?'Engineering evidence':'ASK result';
 $('mainBody').innerHTML=attributeEvidenceBanner(r)+renderAskEvidence(r)+investigationPanels();
 bindImpactFocusButtons();
 if(state.view==='ask' && r?.source!=='MAPPING_DOCUMENT_EVIDENCE')enrichAskJiraSubjects(r);
 $('insights').innerHTML=mapping?item('Evidence source',`${docs.length} imported mapping document(s) · ${rows.length} row(s)`)+(r.note?item('Evidence boundary',r.note):''):item('Evidence source',r.source||r.status||'ASK result')+(r.note?item('Evidence boundary',r.note):'');
 setVisible('insightsPanel',false);
 $('rightCode').innerHTML=commits.map(c=>item(c.subject||c.message||c.commit||'Commit',(c.commit||'').slice(0,12))).join('');
 $('rightJiras').innerHTML=jiraKeys.map(k=>item(k,'Historical commit association')).join('');
 $('rightScenarios').innerHTML=hasScenarios?`<div class="evidence">${esc(fmt(scenarioData))}</div>`:'';
 setVisible('rightCodePanel',hasCode&&commits.length>0);setVisible('rightJirasPanel',jiraKeys.length>0);setVisible('rightScenariosPanel',hasScenarios);
 setVisible('rightbar',false);
 $('qaPreview').innerHTML=qa?item(`${qa} imported QA records`,'Imported plans are not execution evidence'):'';
 $('changesPreview').innerHTML=commits.map(c=>item((c.commit||'').slice(0,9),c.subject||c.message||'Commit')).join('');
 setVisible('qaPanel',false);setVisible('changesPanel',false);setVisible('bottomGrid',false);
 const tabAllowed={overview:true,code:false,mappings:false,jira:false,qa:false,scenarios:false,graph:false};
 document.querySelectorAll('#tabs [data-tab]').forEach(b=>{b.hidden=!tabAllowed[b.dataset.tab];b.style.display=tabAllowed[b.dataset.tab]?'':'none'});
 if(!tabAllowed[state.tab])state.tab='overview';
 document.querySelectorAll('#tabs [data-tab]').forEach(b=>b.classList.toggle('selected',b.dataset.tab===state.tab));
 if(state.tab!=='overview')showTab(state.tab);
}
async function enrichAskJiraSubjects(result){
 if(result?.source==='WORKSPACE_JIRA_OWNERSHIP_GATE' || result?.status==='PROJECT_REQUIRED')return;
 // The ASK payload often contains issue keys without subjects. Resolve exact keys
 // against indexed JIRA data, falling back to the indexed search endpoint.
 const engineering=result.engineering_evidence||{};
 const ids=[...new Set([
  ...array(result.candidate_jiras||engineering.candidate_jiras).map(x=>typeof x==='string'?x:x?.jira_id||x?.key),
  ...array(result.verified_change_jiras||engineering.verified_change_jiras).map(x=>typeof x==='string'?x:x?.jira_id||x?.key),
  ...Object.keys(result.git_commit_evidence||{}),
  ...(String(textAnswer(result)).match(/\b[A-Z][A-Z0-9]+-\d+\b/g)||[])
 ])].filter(x=>/^[A-Z][A-Z0-9]+-\d+$/.test(x));
 if(!ids.length)return;
 const summaries={...(result._jiraSummaries||{})};
 // JIRA knowledge APIs can return an array or a wrapper such as {issues:[...]}.
 const unpack=(data)=>{
  if(Array.isArray(data))return data;
  if(!data||typeof data!=='object')return [];
  for(const k of ['issues','jiras','jira_issues','requirements','results','items','data','records']){
   const v=data[k];if(Array.isArray(v))return v;
   if(v&&typeof v==='object'){const nested=unpack(v);if(nested.length)return nested;}
  }
  return data.jira_id||data.jira_key||data.key?[data]:[];
 };
 const accept=(data)=>{
  for(const row of unpack(data)){
   if(!row||typeof row!=='object')continue;
   const id=String(row.jira_id||row.jira_key||row.key||row.issue_key||'').toUpperCase();
   if(!ids.includes(id))continue;
   const fields=row.fields||{};
   const title=row.summary||row.title||row.subject||fields.summary||fields.title;
   if(typeof title==='string'&&title.trim())summaries[id]=title.trim();
  }
 };
 try{accept(await api('/api/jira-knowledge'))}catch(_err){}
 for(const id of ids.filter(id=>!summaries[id])){
  try{
   const data=await api('/api/jira-knowledge/search?'+new URLSearchParams({query:id,top_k:'20'}));
   accept(data);
  }catch(_err){}
 }
 if(state.result!==result||state.view!=='ask'||result?.source==='WORKSPACE_JIRA_OWNERSHIP_GATE')return;
 result._jiraSummaries=summaries;
 if(state.tab==='overview'){ $('mainBody').innerHTML=renderAskEvidence(result); bindImpactFocusButtons(); }
}

function setSteps(lines){$('steps').innerHTML=lines.map(x=>`<div class="${x[0]}">${x[0]==='done'?'✓':x[0]==='running'?'◉':'○'} ${esc(x[1])}</div>`).join('')}
// Phase 11: render existing backend investigation events as progressive, source-labeled UI.
// This is an incremental AG-UI-style experience, not a claim of AG-UI protocol compliance.
let ciLiveStream=null;
let ciLiveProject='';
const ciLiveEvents=[];
const ciLivePanels=new Map();
function ciLiveReset(project){
 if(ciLiveStream){ciLiveStream.close();ciLiveStream=null;}
 ciLiveProject=project||'';ciLiveEvents.length=0;ciLivePanels.clear();
 const panel=$('ciLive');if(panel)panel.hidden=false;
 const timeline=$('ciLiveTimeline');if(timeline)timeline.replaceChildren();
 const evidence=$('ciLiveEvidence');if(evidence)evidence.replaceChildren();
 ciLiveStatus(project?'Ready · '+project:'Select a project');
}
function ciLiveStep(label,kind='running'){
 const panel=$('ciLive'),timeline=$('ciLiveTimeline');if(!panel||!timeline)return;
 panel.hidden=false;
 if(ciLiveEvents.length>=12){ciLiveEvents.shift();timeline.firstElementChild?.remove();}
 // A streamed step may be emitted repeatedly as it starts and finishes.
 const last=timeline.lastElementChild;
 if(last && last.dataset.stepLabel===String(label||'Processing evidence')){
  last.className='ci-live-step '+kind;
  last.textContent=(kind==='done'?'✓ ':kind==='error'?'! ':'◌ ')+String(label||'Processing evidence');
  return;
 }
 if(ciLiveEvents.includes(String(label||'Processing evidence')))return;
 ciLiveEvents.push(String(label||'Processing evidence'));
 const line=document.createElement('div');line.className='ci-live-step '+kind;
 line.textContent=(kind==='done'?'✓ ':kind==='error'?'! ':'◌ ')+String(label||'Processing evidence');
 line.dataset.stepLabel=String(label||'Processing evidence');
 timeline.appendChild(line);
}
function ciLiveStatus(value){const el=$('ciLiveStatus');if(el)el.textContent=value;}
function ciLiveEvidence(payload){
 const container=$('ciLiveEvidence');if(!container)return;
 const panel=payload?.panel;if(!panel||typeof panel!=='object')return;
 const key=String(panel.id||panel.key||panel.title||'Evidence');
 ciLivePanels.set(key,panel);
 container.replaceChildren();
 for(const p of [...ciLivePanels.values()].slice(-8)){
  const card=document.createElement('details');card.className='ci-live-card';
  const summary=document.createElement('summary');summary.textContent=String(p.title||'Evidence')+(p.count===undefined?'':' · '+p.count);
  const detail=document.createElement('div');detail.className='ci-live-card-detail';
  const classification=document.createElement('span');classification.className='ci-live-classification';classification.textContent=String(p.classification||'Candidate evidence');
  const pre=document.createElement('pre');pre.textContent=JSON.stringify(p.items??p,null,2);
  detail.append(classification,pre);card.append(summary,detail);container.append(card);
 }
}
function ciLiveEvent(event,handler){try{handler(JSON.parse(event.data||'{}'))}catch(error){ciLiveStep('Could not parse a stream event','error')}}
function run(){if(!requireProject())return;state.impactFocusOverride=null;const query=$('question').value.trim();if(!query)return toast('Enter a question');ciLiveReset(state.project);state.investigation=null;state.result=null;state.question=query;state.view='ask';setView('ask');$('run').disabled=true;$('runState').textContent='Running';setSteps([['running','Retrieving verified engineering evidence…']]);$('mainBody').innerHTML='<div class="empty">Waiting for backend response…</div>';const source=new EventSource('/ui/agent/events?'+new URLSearchParams({query,project_path:state.project,project:state.project}).toString());let finished=false;ciLiveStream=source;
source.addEventListener('RUN_STARTED',()=>setSteps([['running','Starting agent run…']]));source.addEventListener('STEP_STARTED',e=>setSteps([['done','Query accepted'],['running',JSON.parse(e.data).step]]));source.addEventListener('STEP_STARTED',e=>ciLiveEvent(e,d=>ciLiveStep(d.step||'Agent step')));source.addEventListener('STEP_FINISHED',e=>setSteps([['done','Query accepted'],['done',JSON.parse(e.data).step]]));source.addEventListener('STEP_FINISHED',e=>ciLiveEvent(e,d=>ciLiveStep(d.step||'Step completed','done')));source.addEventListener('STATE_SNAPSHOT',e=>{const snapshot=JSON.parse(e.data);state.investigation=snapshot.investigation||null;renderAnswer(snapshot.result);saveRecent(query)});source.addEventListener('TOOL_EVIDENCE',e=>{const panel=JSON.parse(e.data).panel;setSteps([['done','Query accepted'],['running','Received '+(panel?.title||'tool evidence')]])});source.addEventListener('TOOL_EVIDENCE',e=>ciLiveEvent(e,d=>{ciLiveEvidence(d);ciLiveStatus('Evidence arriving')}));source.addEventListener('RUN_FINISHED',()=>{ciLiveStatus('Completed');ciLiveStep('Investigation completed','done');finished=true;source.close();if(ciLiveStream===source)ciLiveStream=null;$('run').disabled=false;$('runState').textContent='Completed';setSteps(state.result?executionSummary(state.result):[['done','Backend completed']])});source.addEventListener('RUN_ERROR',e=>{ciLiveStatus('Failed');ciLiveStep('Investigation failed','error');finished=true;source.close();if(ciLiveStream===source)ciLiveStream=null;$('run').disabled=false;$('runState').textContent='Failed';const m=JSON.parse(e.data).message;$('mainBody').innerHTML=notice(m);setSteps([['done','Query accepted'],['error','Backend request failed']])});source.onerror=()=>{if(!finished){ciLiveStatus('Disconnected');ciLiveStep('Stream disconnected','error');source.close();if(ciLiveStream===source)ciLiveStream=null;$('run').disabled=false;$('runState').textContent='Disconnected';$('mainBody').innerHTML=notice('Could not reach the ASK stream. Check backend and UI server.')}}}
function saveRecent(q){const norm=x=>x.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();state.recent=[q,...state.recent.filter(x=>norm(x)!==norm(q))].slice(0,8);try{localStorage.setItem('ci_recent',JSON.stringify(state.recent))}catch{}renderRecent()}
function renderRecent(){$('recent').innerHTML=state.recent.map(q=>`<button title="${esc(q)}" data-recent="${esc(q)}">◈ ${esc(q)}</button>`).join('')||'<div class="muted">No recent analyses</div>';document.querySelectorAll('[data-recent]').forEach(b=>b.onclick=()=>{if(!requireProject())return;$('question').value=b.dataset.recent;run()});updateProjectGate()}
function showTab(tab){if(!requireProject())return;state.tab=tab;document.querySelectorAll('[data-tab]').forEach(b=>b.classList.toggle('selected',b.dataset.tab===tab));if(tab==='overview'){renderAnswer(state.result||{answer:'No analysis yet.'});return}const r=state.result||{};let html='';if(tab==='graph'){const paths=Object.values(r.commit_call_paths||{});html=paths.length?`<div class="graph-flow">${paths.map(p=>`<div class="code-node">${esc(fmt(p).slice(0,1800))}</div>`).join('')}</div>`:notice('No structured call graph returned by ASK. Use Impact Analysis to query verified graph services.')}else if(tab==='code')html=content(r);else if(tab==='mappings')html=r.source==='MAPPING_DOCUMENT_EVIDENCE'?mappingContent(r):notice('No mapping rows in this result.');else if(tab==='qa')html=Object.keys(r.test_suites||{}).length?`<div class="evidence">${esc(fmt(r.test_suites))}</div>`:notice('No QA payload in this answer. Ask for CAS-2 test cases.');else if(tab==='jira')html=Object.keys(r.git_commit_evidence||{}).length?`<div class="evidence">${esc(fmt(r.git_commit_evidence))}</div>`:notice('Use the JIRA navigation to search indexed requirements.');else html=notice(`Use the ${tab} workspace to load its live data.`);$('mainTitle').textContent=tab.toUpperCase()+' evidence';$('mainBody').innerHTML=html}
// Knowledge Hub combines independent source APIs; one unavailable source must not hide the others.
function hubRows(payload, keys=[]){
 if(Array.isArray(payload))return payload;
 if(!payload||typeof payload!=='object')return [];
 for(const key of [...keys,'issues','jiras','jira_issues','requirements','documents','results','items','records','data']){
  if(Array.isArray(payload[key]))return payload[key];
  if(payload[key]&&typeof payload[key]==='object'){
   const nested=hubRows(payload[key],[]);if(nested.length)return nested;
  }
 }
 return [];
}
// Accept document collections from either the mapping registry or indexed Knowledge Hub.
// Never count a connected folder itself as an imported document.
function hubMappingDocuments(payload){
 const rows=[];const visited=new Set();
 const walk=(value,depth=0)=>{
  if(depth>6||!value||typeof value!=='object'||visited.has(value))return;
  visited.add(value);
  if(Array.isArray(value)){value.forEach(x=>walk(x,depth+1));return;}
  const documentLike=Boolean(value.document_id||value.filename||value.document_name||value.source_ref||value.file_path||value.path||value.title);
  const mappingRow=Boolean(value.source_path&&value.target_attribute);
  if(documentLike&&!mappingRow){rows.push(value);return;}
  for(const key of ['documents','mapping_documents','files','results','items','records','data','mappings'])if(value[key])walk(value[key],depth+1);
 };
 walk(payload);
 return rows;
}
function hubMappingDiagnostics(payload,rawCount,projectCount,indexedCount){
 if(projectCount)return '';
 const shape=payload&&typeof payload==='object'?Object.keys(payload).slice(0,12).join(', '):'empty response';
 return `<div class="hub-warning"><strong>Mapping document diagnostic</strong><div>Mapping API records: ${rawCount}; matching project: ${projectCount}; indexed mapping documents: ${indexedCount}.</div><div>Response fields: ${esc(shape)}.</div><div>If the mapping source is SUCCESS but both document APIs return no imported documents, check the mapping ingestion/import step in the backend. A successful source sync alone does not establish that documents were imported.</div></div>`;
}
function hubDocIdentity(row){
 const value=row.source_ref||row.path||row.file_path||row.filepath||row.url||row.source_url||row.filename||row.title||row.name||row.document_id||row.id||'';
 return String(value).trim().replace(/\\/g,'/').toLowerCase()||JSON.stringify(row);
}
function hubUnique(rows,kind){
 const seen=new Set();return rows.filter(row=>{
  const id=kind==='jira'?row.jira_id||row.jira_key||row.issue_key||row.key:hubDocIdentity(row);
  const key=String(id||JSON.stringify(row)).trim().replace(/\\/g,'/').toLowerCase();
  if(seen.has(key))return false;seen.add(key);return true;
 });
}
function hubQaDocuments(cases){
 const docs=new Map();
 for(const c of cases){
  const name=c.source_filename||c.filename||'Imported test suite';
  const source=c.source_ref||name;
  const key=String(source).trim().replace(/\\/g,'/').toLowerCase();
  if(!docs.has(key))docs.set(key,{title:name,source_ref:source,source_kind:c.source_kind||'',caseCount:0});
  docs.get(key).caseCount++;
 }
 return [...docs.values()];
}
function hubSection(label,rows,render,empty){
 return `<details class="hub-section" open><summary>${esc(label)} (${rows.length})</summary><div class="hub-section-body">${rows.length?rows.map(render).join(''):notice(empty)}</div></details>`;
}
function hubError(label,reason){return `<div class="hub-warning">${esc(label)} could not be loaded: ${esc(reason)}. Other sources remain available.</div>`}
function hubUrl(value){
 const s=String(value||'').trim();
 try{const u=new URL(s);return ['https:','http:'].includes(u.protocol)?u.href:''}catch{return ''}
}
function hubLinks(doc){
 const candidates=[doc.download_url,doc.attachment_url,doc.content_url,doc.web_url,doc.source_url,doc.url,doc.source_ref,doc.path];
 const urls=[...new Set(candidates.map(hubUrl).filter(Boolean))];
 return urls.map(u=>`<a href="${esc(u)}" target="_blank" rel="noopener noreferrer" download="">${/download|attachment|content/i.test(u)?'Download attachment ↗':'Open source / attachment ↗'}</a>`).join(' · ');
}
function hubMappingDoc(d){
 const text=[d.source_type,d.document_type,d.category,d.kind,d.title,d.name,d.filename,d.document_name,d.source_ref,d.path].join(' ').toLowerCase();
 return /mapping|lineage|field.map|schema.map|\.xlsx|\.xls\b/.test(text)&&!/test|qa|suite|execution/i.test(text);
}
function hubTestDoc(d){
 const text=[d.source_type,d.document_type,d.category,d.kind,d.title,d.name,d.filename,d.document_name,d.source_ref,d.path].join(' ').toLowerCase();
 return /test|qa|suite|execution/i.test(text);
}
async function hubManagePanel(){
 const data=await api('/api/knowledge-sync/status');
 const rows=(data.sources||[]).filter(x=>normalizeProjectPath(x.project_path)===normalizeProjectPath(state.project));
 const row=x=>`<div class="item"><strong>${esc(x.name)}</strong> <small>${esc(x.source_type)} · ${x.enabled?'Enabled':'Disabled'} · ${esc(x.last_status||'Never synced')}</small><small>${esc(x.location||'')} · ${esc(x.last_sync_at||'No sync yet')}</small>${x.last_error?`<small>${esc(x.last_error)}</small>`:''}<div class="field"><button data-hub-sync="${Number(x.id)}">Sync now</button><button data-hub-toggle="${Number(x.id)}" data-hub-enabled="${x.enabled?'1':'0'}">${x.enabled?'Disable':'Enable'}</button></div></div>`;
 return `<section class="ci-baseline-panel"><h3>Connected knowledge sources</h3><p class="ci-sub">Selected code project: ${esc(state.project)} · Automatic synchronization: ${data.auto_sync_enabled?'Enabled':'Disabled'} · Interval: ${Number(data.interval_seconds)||0} seconds. Unchanged content is skipped by the existing incremental sync engine.</p>${rows.map(row).join('')||notice('No sources registered for this project.')}<details id="hubNewConnection"><summary>+ Add New Connection</summary><div class="field"><input id="hubSourceName" placeholder="Source name"><select id="hubSourceType"><option value="JIRA">JIRA</option><option value="DOCUMENT_FOLDER">Document folder</option><option value="MAPPING_FOLDER">Mapping folder</option><option value="TEST_SUITE_FOLDER">Test suite folder</option></select></div><div class="field"><input id="hubSourceLocation" placeholder="Folder path (for folder sources)"><input id="hubJiraKey" placeholder="JIRA project key (for JIRA)"></div><div class="field"><button class="primary" id="hubConnect">Connect and synchronize</button></div></details><div class="field"><button id="hubRefresh">Refresh sources</button></div><div id="hubManageStatus" role="status"></div></section>`;
}
let hubLastAction='';
function wireHubManage(){
 const show=t=>{hubLastAction=String(t);const el=$('hubManageStatus');if(el)el.textContent=hubLastAction};
 if(hubLastAction)show(hubLastAction);
 const refresh=()=>loadView('knowledge');
 const connect=$('hubConnect');if(connect)connect.onclick=async()=>{
  if(!requireProject())return;connect.disabled=true;show('Connecting source…');
  try{const type=$('hubSourceType').value,key=$('hubJiraKey').value.trim().toUpperCase();const body={name:$('hubSourceName').value.trim(),source_type:type,location:$('hubSourceLocation').value.trim()||null,project_path:state.project,config:type==='JIRA'?{project_key:key}:{} };if(!body.name)throw Error('Source name is required');if(type==='JIRA'&&!key)throw Error('JIRA project key is required');if(type!=='JIRA'&&!body.location)throw Error('Folder path is required');const r=await api('/api/knowledge-sync/connect',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});show('Connected: '+fmt(r.status||'OK'));await refresh();}
  catch(e){show(e.message)}finally{connect.disabled=false}
 };
 const ref=$('hubRefresh');if(ref)ref.onclick=async()=>{show('Refreshing registered sources and imported documents…');try{await refresh();hubLastAction='Source and document lists refreshed.';show(hubLastAction)}catch(e){show('Refresh failed: '+e.message)}};
 document.querySelectorAll('[data-hub-sync]').forEach(b=>b.onclick=async()=>{
  if(!requireProject())return;
  const selectedProject=state.project;
  b.disabled=true;show('Synchronizing folder and refreshing document counts…');
  try{
   const r=await syncKnowledgeSource(b.dataset.hubSync,selectedProject,show);
   hubLastAction='Sync result: '+fmt(r);
   if(state.project!==selectedProject)return;
   // Refresh the complete Knowledge Hub after the POST has finished. A GET reload
   // is required because the existing cards are snapshots of the previous response.
   await loadView('knowledge');
   const current=$('hubManageStatus');if(current)current.textContent=hubLastAction;
  }catch(e){show('Synchronization failed: '+e.message)}finally{b.disabled=false}
 });
 document.querySelectorAll('[data-hub-toggle]').forEach(b=>b.onclick=async()=>{b.disabled=true;try{const id=b.dataset.hubToggle;if(b.dataset.hubEnabled==='1'){await api('/api/knowledge-sync/sources/'+id+'/disable',{method:'POST'});}else{const d=await api('/api/knowledge-sync/status');const x=(d.sources||[]).find(y=>String(y.id)===id&&normalizeProjectPath(y.project_path)===normalizeProjectPath(state.project));if(!x)throw Error('Source not found');await api('/api/knowledge-sync/sources/'+id,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:x.name,source_type:x.source_type,location:x.location,config:x.config||{},enabled:true,project_path:state.project})});}await refresh()}catch(e){show(e.message)}finally{b.disabled=false}});
}
async function loadKnowledgeHub(){if(!requireProject())return notice('Select an indexed project to load Knowledge Hub.');
 // Use the existing source APIs. Missing mapping API records can still be present in indexed documents.
 const mappingProject=await mappingDocumentProjectPath();
 const paths=['/api/jira-knowledge','/api/mapping-intelligence/documents?'+new URLSearchParams({project_path:mappingProject}),'/api/knowledge-base/documents'];
 const requests=paths.map(path=>api(path));
 if(state.project)requests.push(api('/api/test-suites/documents?'+new URLSearchParams({project_path:state.project})));
 const responses=await Promise.allSettled(requests);
 const value=i=>responses[i]?.status==='fulfilled'?responses[i].value:null;
 const normalizedProject=String(state.project||'').replace(/\\/g,'/').replace(/\/$/,'').toLowerCase();
 const inProject=row=>!normalizedProject||!row.project_path||String(row.project_path).replace(/\\/g,'/').replace(/\/$/,'').toLowerCase()===normalizedProject;
 const jiras=hubUnique(hubRows(value(0),['issues','jiras']).filter(inProject),'jira');
 const rawMapped=hubMappingDocuments(value(1));
 const mapped=rawMapped; // Backend is authoritative for project filtering and reconciliation.
 const indexed=hubUnique(hubRows(value(2),['documents']).filter(inProject),'document');
 const indexedMappings=indexed.filter(hubMappingDoc);
 const mapping=hubUnique([...mapped,...indexedMappings],'document');
 const mappingRecords=Number(value(1)?.record_count ?? mapped.length);
 const mappingFiles=Number(value(1)?.distinct_file_count ?? new Set(mapped.map(hubDocIdentity)).size);
 const mappingSources=hubRows(await api('/api/knowledge-sync/status'),['sources']).filter(x=>x.source_type==='MAPPING_FOLDER'&&normalizeProjectPath(x.project_path)===normalizeProjectPath(state.project));
 // Folder reconciliation happens in the mapping documents API. No inventory endpoint required.
  const inventories=[];
 const qaPayload=value(3);
 const testRecords=Array.isArray(qaPayload?.documents)?qaPayload.documents:[];
 const tests=hubUnique([...testRecords,...indexed.filter(hubTestDoc)],'document');
 const docRow=d=>`<div class="item"><strong>${esc(d.title||d.name||d.filename||d.document_name||'Imported document')}</strong><small>${esc([d.source_ref||d.path||d.filename||d.source_type||'',d.caseCount?`${d.caseCount} imported case(s)`:null].filter(Boolean).join(' · '))}</small>${hubLinks(d)?`<div class="hub-doc-links">${hubLinks(d)}</div>`:''}</div>`;
 const jiraRow=j=>item(j.jira_id||j.jira_key||j.issue_key||j.key||'JIRA',j.summary||j.title||j.requirement||j.description||'');
 let html=await hubManagePanel();
 html+=`<div class="hub-stats"><div><strong>${jiras.length}</strong><span>Saved JIRA issues</span></div><div><strong>${mappingFiles||mapping.length}</strong><span>Distinct mapping files</span></div><div><strong>${tests.length}</strong><span>Test documents</span></div></div>`;
 html+=hubSection('JIRA issues',jiras,jiraRow,'No saved JIRA issues returned for this project.');
 html+=`<p class="ci-sub">Mapping document project: ${esc(mappingProject)}</p>`;
 html+=`<p class="ci-sub">Mapping registry: ${mappingRecords} record(s) across ${mappingFiles} distinct file(s). Multiple records can represent versions or historical imports. Connected folder discovery is separate from imported mapping documents.</p>`;
 html+=hubSection('Mapping documents and URLs',hubUnique(mapped.length?mapped:mapping,'document'),docRow,'No imported mapping documents were returned by the available document APIs.');
 html+=`<p class="ci-sub">Imported mapping records (including historical versions): ${mappingRecords}. Distinct imported filenames: ${mappingFiles}. Expand a filename below to inspect individual database records.</p>`;
 const grouped=new Map();for(const d of mapped){const key=hubDocIdentity(d);if(!grouped.has(key))grouped.set(key,[]);grouped.get(key).push(d)}
 html+=`<details class="hub-section"><summary>Imported mapping versions and records (${mappingRecords})</summary><div class="hub-section-body">${[...grouped.values()].map(group=>`<details><summary>${esc(group[0].filename||group[0].title||'Mapping')} — ${group.length} record(s)</summary>${group.map(d=>`<div class="item"><strong>Record #${esc(d.id||'—')} · ${esc(d.document_version||'Unversioned')}</strong><small>${esc(d.mapping_family||'')} · ${Number(d.row_count)||0} mapping row(s) · ${esc(d.source_ref||'')}</small></div>`).join('')}</details>`).join('')||notice('No imported mapping records')}</div></details>`;
  // Mapping folder inventory endpoint is not part of the backend contract; avoid spurious 404s.
 if(!mapping.length)html+=hubMappingDiagnostics(value(1),rawMapped.length,mapped.length,indexedMappings.length);
 html+=`<p class="ci-sub">Test document registry: ${Number(qaPayload?.record_count ?? testRecords.length)} active record(s) across ${Number(qaPayload?.distinct_file_count ?? tests.length)} distinct source(s). The test folder is reconciled before reading. Historical evidence remains available through include_history=true.</p>`;
 html+=hubSection('Test documents and attachments',tests,docRow,state.project?'No imported test documents returned for this project.':'Select a project to retrieve imported test suites.');
 // No ASK, QA retrieval, source status, generic search, or unrelated indexed-document panels.
 responses.forEach((r,i)=>{if(r.status==='rejected')html+=hubError(['Saved JIRA issues','Mapping documents','Indexed documents','Imported QA suites'][i],r.reason?.message||'Request failed')});
 if(responses[1]?.status==='fulfilled'&&!mapped.length&&mapping.length)html+=`<div class="ci-sub">Mapping API returned no documents; showing ${mapping.length} mapping document(s) from the indexed Knowledge Hub.</div>`;
 return html;
}

function baselineCapturePanel(){
 return `<section class="ci-baseline-panel"><h3>Capture Main Baseline</h3>
 <p class="ci-sub">Explicitly capture a main baseline for an existing scenario. No tests are executed by this action.</p>
 <div class="ci-baseline-fields"><label>Scenario ID<input id="ciBaselineScenario" type="number" min="1" step="1" value="15"></label>
 <label>Baseline / release name<input id="ciBaselineMonth" placeholder="October 2026"></label></div>
 <label>Successful response JSON (optional; only actual observed evidence)
 <textarea id="ciBaselineResponse" rows="3" placeholder='{"customerId":"..."}'></textarea></label>
 <div class="ci-baseline-actions"><button type="button" id="ciBaselineCheck">Check existing baseline</button>
 <button type="button" id="ciBaselineCapture" class="primary">Capture Main Baseline</button></div>
 <div id="ciBaselineStatus" aria-live="polite"></div>
 <p class="ci-sub">Main baselines do not automatically link JIRAs, imported test suites, or execution results.</p></section>`;
}
function wireBaselineCapture(){
 const status=$('ciBaselineStatus'),capture=$('ciBaselineCapture'),check=$('ciBaselineCheck');
 const scenario=()=>{const n=Number($('ciBaselineScenario').value);if(!Number.isSafeInteger(n)||n<1)throw Error('Enter a valid scenario ID');return n};
 const show=msg=>{status.innerHTML=notice(msg)};
 const latest=async id=>{
  const r=await fetch('/ui/api'+projectApiPath(`/api/scenario-baselines/latest/${id}`));
  const d=await r.json().catch(()=>({}));
  const detail=typeof d.detail==='string'?d.detail:fmt(d.detail||'');
  if (
  r.status === 404 &&
  detail.toLowerCase().includes('no baseline found')
) {
  return null;
}
  if(!r.ok)throw Error(detail||`HTTP ${r.status}`);
  return d;
 };
 check.onclick=async()=>{
  if(!requireProject())return;
  check.disabled=true;
  try{
   const id=scenario(),existing=await latest(id);
   show(existing?`Existing main baseline for scenario ${id}: ${fmt(existing)}. No duplicate will be created.`:`No main baseline exists for scenario ${id}.`);
  }catch(e){show(`Check failed: ${e.message}`)}finally{check.disabled=false}
 };
 capture.onclick=async()=>{
  if(!requireProject())return;
  capture.disabled=true;
  try{
   const id=scenario(),name=$('ciBaselineMonth').value.trim();
   if(!name)throw Error('Enter a baseline/release name');
   let response=null;const raw=$('ciBaselineResponse').value.trim();
   if(raw){try{response=JSON.parse(raw)}catch{throw Error('Successful response must be valid JSON')}}
   const existing=await latest(id);
   if(existing){show(`Existing main baseline found for scenario ${id}; capture cancelled to avoid a duplicate.`);return}
   if(!confirm(`Capture a main baseline for scenario ${id} (${name}) in the selected project? This writes a database record but does not run tests.`))return;
   const data=await api(`/api/scenario-baselines/capture/${id}`,{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({baseline_name:name,successful_response:response,endpoint_flow:null})
   });
   status.innerHTML=`<div class="notice">Main baseline captured for scenario ${esc(id)}.</div><pre class="evidence">${esc(fmt(data))}</pre>`;
  }catch(e){show(`Capture not completed: ${e.message}`)}finally{capture.disabled=false}
 };
}

async function loadView(view){const epoch=++ciViewEpoch;const projectAtStart=state.project;state.view=view;if(!state.project){setView(view);$('mainTitle').textContent='Project selection required';$('mainBody').innerHTML=notice('Choose an indexed project in the top navigation before opening a workspace.');return;}setView(view);if(view!=='ask'){$('mainTitle').textContent=({impact:'Impact Analysis',knowledge:'Knowledge Hub',releases:'Release Intelligence',jira:'JIRA Intelligence',mappings:'Mapping Intelligence',tests:'Testing & Baselines',evaluation:'Evaluation & Diagnostics'})[view]||'Workspace';$('mainBody').innerHTML=notice('Loading '+$('mainTitle').textContent+' for the selected project…');setVisible('metrics',false);setVisible('insightsPanel',false);setVisible('rightbar',false);setVisible('bottomGrid',false);}const title=({impact:'Impact Analysis',knowledge:'Knowledge Hub',releases:'Release Intelligence',jira:'JIRA Intelligence',mappings:'Mapping Intelligence',tests:'Testing & Baselines',evaluation:'Evaluation & Diagnostics'})[view];if(view==='ask'){renderAnswer(state.result||{answer:'Ask a question to retrieve live CodeIntelligence evidence.'});return}let html=`<div class="section">`;try{if(view==='knowledge'){html+=await loadKnowledgeHub()}
else if(view==='jira'){const data=await api('/api/jira-knowledge');html+=`<div class="field"><input id="jiraQuery" placeholder="Search Jira requirements, e.g. country code"><button id="jiraSearch" class="primary">Search</button></div><div id="jiraResults"></div><details open><summary>Indexed JIRA requirements (${listOf(data).length})</summary>${listOf(data).map(x=>item(x.jira_id||x.jira_key||x.key||'Jira',x.title||x.requirement||'')).join('')||notice('No indexed Jira issues')}</details>`}
else if(view==='mappings'){const mappingProject=await mappingDocumentProjectPath();const docs=await api('/api/mapping-intelligence/documents?'+new URLSearchParams({project_path:mappingProject}));html+=`<div class="field"><input id="mapAttribute" placeholder="Attribute e.g. countryCode"><button id="mapSearch" class="primary">Trace mappings</button></div><div id="mapResults"></div><details open><summary>Mapping documents (${listOf(docs).length})</summary>${listOf(docs).map(x=>item(x.title||x.filename||'Mapping',x.document_version||x.source_ref||'')).join('')||notice('No mapping documents')}</details>`}
else if(view==='impact'){html+=`<div class="impact-entry"><h3>Find related changes and evidence</h3><div class="field"><select id="impactMode" aria-label="Impact analysis entry point"><option value="jira">JIRA</option><option value="requirement">Business requirement</option><option value="attribute">Attribute</option></select><input id="impactAttribute" placeholder="JIRA key, e.g. CAS-10"><button id="impactSearch" class="primary">Analyze impact</button></div><div class="ci-sub">Project: ${esc(state.project||'Select a project in the top navigation')}</div></div><div id="impactResults"></div>`}
else if(view==='releases'){html+=`<div class="field"><input id="releaseKey" value="OCT-2026" placeholder="Release key"><input id="releaseProject" readonly placeholder="Selected project"><button class="primary" id="releaseSearch">Load report</button></div><div id="releaseResults"></div><details><summary>Compare immutable baselines</summary><div class="field"><input id="fromVersion" type="number" min="1" value="1"><input id="toVersion" type="number" min="1" value="2"><button class="primary" id="releaseCompare">Compare</button></div><div id="compareResults"></div></details>${notice('Release snapshots preserve explicit release JIRAs, project documents, Git HEAD and recorded test evidence. Create the release with its JIRAs first.')}<div class="section"><h3>Immutable Release Snapshot</h3><div class="field"><input id="snapshotOwner" placeholder="Finalized by (required)"><button id="snapshotPreview" class="primary">Preview snapshot</button><button id="snapshotFinalize">Finalize snapshot</button></div><div id="snapshotResult"></div></div>`}
else if(view==='tests'){html+=baselineCapturePanel();html+=`<div class="field"><input id="testQuery" value="test data for countryCode please"><button id="testSearch" class="primary">Retrieve QA evidence</button></div><div id="testResults"></div>${notice('Imported test plans and separately recorded execution evidence are distinguished by the backend.')}`}
else if(view==='evaluation'){const health=await api('/health');const status=await api('/api/storage/status');html+=`<details open><summary>Backend health</summary><div class="evidence">${esc(fmt(health))}</div></details><details open><summary>Persistence status</summary><div class="evidence">${esc(fmt(status))}</div></details>${notice('No accuracy percentage is invented; use your existing RAG evaluation endpoints for measured metrics.')}`}
}catch(e){html+=notice(e.message)}if(epoch!==ciViewEpoch||projectAtStart!==state.project||state.view!==view)return;html+='</div>';$('mainTitle').textContent=title;$('mainBody').innerHTML=html;setVisible('insightsPanel',false);setVisible('rightbar',false);wireView(view)}
function setView(v){if(v==='ask')ciWorkspaceState(state.project?'Ready for investigation':'Select a project');document.body.classList.toggle('ci-ask-workspace',v==='ask');document.body.classList.toggle('ci-other-workspace',v!=='ask');document.querySelectorAll('#nav button[data-view]').forEach(b=>b.classList.toggle('active',b.dataset.view===v))}
function resultAt(id,v){$(id).innerHTML=`<div class="evidence">${esc(fmt(v))}</div>`}
function wireView(v){if(v==='knowledge')wireHubManage();const bind=(id,fn)=>{if($(id))$(id).onclick=async()=>{if(!requireProject())return;try{await fn()}catch(e){toast(e.message)}}};if(v==='jira')bind('jiraSearch',async()=>{const d=await api('/api/jira-knowledge/search?'+new URLSearchParams({query:$('jiraQuery').value,top_k:'15'}));$('jiraResults').innerHTML=listOf(d).map(x=>item(x.jira_id||x.jira_key||x.key||'JIRA',x.title||x.requirement||fmt(x))).join('')||notice('No matches')});if(v==='mappings')bind('mapSearch',async()=>resultAt('mapResults',await api('/api/mapping-intelligence/lineage?'+new URLSearchParams({attribute:$('mapAttribute').value}))));if(v==='impact'){
 const mode=$('impactMode'),field=$('impactAttribute');
 mode.onchange=()=>{field.placeholder=mode.value==='jira'?'JIRA key, e.g. CAS-10':mode.value==='requirement'?'Describe the new business requirement':'Attribute, e.g. countryCode';field.value=''};
 bind('impactSearch',async()=>{const value=field.value.trim();if(!value)return toast('Enter a JIRA, requirement or attribute');$('impactResults').innerHTML=notice('Searching indexed requirements, historical JIRAs and mapping evidence…');const r=await api('/api/requirement-impact/analyze',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mode:mode.value,value,project:state.project||null})});state.result=r;const target=$('impactResults');target.innerHTML=renderRequirementImpact(r);const qaButton=$('lookupImpactQa');if(qaButton)qaButton.onclick=()=>lookupImpactQa(r);retrieveImpactGit(r,mode.value,value,state.project,target);});
 }if(v==='releases'){let previewSha='';bind('snapshotPreview',async()=>{const key=$('releaseKey').value.trim();const d=await api('/api/release-snapshots/'+encodeURIComponent(key)+'/preview');previewSha=d.manifest?.git?.commit_sha||'';resultAt('snapshotResult',d)});bind('snapshotFinalize',async()=>{const key=$('releaseKey').value.trim(),by=$('snapshotOwner').value.trim();if(!by)throw Error('Enter finalized by');if(!previewSha)throw Error('Preview the snapshot first');if(!confirm('Finalize immutable release '+key+'? This cannot be overwritten.'))return;const d=await api('/api/release-snapshots/finalize',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({release_key:key,finalized_by:by,expected_git_sha:previewSha})});resultAt('snapshotResult',d)});if(state.project)$('releaseProject').value=state.project;bind('releaseSearch',async()=>resultAt('releaseResults',await api(`/api/sdlc/releases/${encodeURIComponent($('releaseKey').value)}/report?`+new URLSearchParams({project_path:state.project}))));bind('releaseCompare',async()=>resultAt('compareResults',await api(`/api/sdlc/releases/${encodeURIComponent($('releaseKey').value)}/compare?`+new URLSearchParams({project_path:state.project,from_version:$('fromVersion').value,to_version:$('toVersion').value})) ))}if(v==='tests'){wireBaselineCapture();bind('testSearch',async()=>{const d=await api('/api/knowledge-agent/ask',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({query:$('testQuery').value})});$('testResults').innerHTML=testRecords(d).length?testEvidenceHtml(d):`<div class="ev-readable">${esc(textAnswer(d))}</div>`})}}
function projectKey(path){return String(path||'').replace(/\\/g,'/').replace(/\/$/,'').toLowerCase()}
async function projects(preferred=''){
 const select=$('projectSelect'), previous=preferred||select.value||state.project;
 try{
  const response=await api('/api/projects');
  const rows=Array.isArray(response)?response:(Array.isArray(response.projects)?response.projects:[]);
  const activePath=String(response.active_project_path||'').trim();
  const seen=new Set();const available=[];
  for(const entry of rows){
   const path=String(typeof entry==='string'?entry:(entry.path||entry.project_path||entry.directory||'')).trim();
   if(!path||seen.has(projectKey(path)))continue;
   seen.add(projectKey(path));available.push({path,name:typeof entry==='string'?path.split(/[\\/]/).pop():(entry.name||entry.project_name||path)});
  }
  select.innerHTML='<option value="">Select a project (required)</option>';
  for(const entry of available){const option=document.createElement('option');option.value=entry.path;option.textContent=entry.name;select.appendChild(option)}
  select.required=true;select.onchange=()=>changeProject(select.value);
  const found=available.find(x=>projectKey(x.path)===projectKey(previous)) || available.find(x=>projectKey(x.path)===projectKey(activePath));
  if(found){select.value=found.path;if(state.project!==found.path)changeProject(found.path)}
  else if(state.project){changeProject('')}
  if(!available.length)toast('No registered projects returned by the backend');
 }catch(e){toast('Could not load projects: '+e.message);console.error('Project discovery failed',e)}
}
function setupProjectDialog(){
 const button=$('addProjectBtn'),dialog=$('addProjectDialog'),form=$('addProjectForm'),status=$('addProjectStatus');
 if(!button||!dialog||!form)return;
 button.onclick=()=>{status.textContent='';dialog.showModal()};
 if($('cancelProjectBtn'))$('cancelProjectBtn').onclick=()=>dialog.close();
 form.onsubmit=async e=>{
  e.preventDefault();const mode=$('addProjectMode').value, value=$('addProjectValue').value.trim();if(!value)return;
  const submit=$('submitProjectBtn');submit.disabled=true;status.textContent='Registering project. Initial indexing may take several minutes…';
  try{
   const endpoint=mode==='git'?'/api/projects/import-git':'/api/projects/register';
   const payload=mode==='git'?{repository_url:value}:{project_path:value};
   const existing=mode==='local' ? Array.from($('projectSelect').options).find(o=>projectKey(o.value)===projectKey(value)) : null;
   if(existing){await projects(existing.value);dialog.close();toast('Existing project selected; no indexing needed');return;}
   const result=await api(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
   const path=result.project?.path||result.project_path;
   if(!path)throw Error('Registration did not return a project path');
   await projects(path);
   if(projectKey(state.project)!==projectKey(path))throw Error('Registered project could not be selected; refresh projects and sync manually');
   dialog.close();toast('Project registered; synchronizing indexes');
   await syncSelectedProject();
  }catch(err){status.textContent='Failed: '+err.message;console.error(err)}finally{submit.disabled=false}
 };
}
async function check(){
 // Project discovery must run independently of the health endpoint.
 const connection=$('connection');
 try{
  await api('/health');
  if(connection){connection.textContent='● Backend connected';connection.classList.add('online');connection.title='';}
 }catch(e){
  if(connection){connection.textContent='● Health check unavailable';connection.classList.remove('online');connection.title=e.message;}
  console.warn('Health check failed; loading registered projects anyway:',e);
 }
 let preferred='';
 try{preferred=localStorage.getItem('ci_selected_project')||''}catch(_e){}
 await projects(preferred);
}
// Optional toolbar controls vary between UI templates. Never abort startup if one is absent.
function ciBindClick(id, handler){const element=$(id);if(element)element.onclick=handler;}
setupProjectDialog();
ciBindClick('refreshProjectsBtn',()=>projects());
ciBindClick('syncProjectBtn',syncSelectedProject);
ciBindClick('run',run);
const ciQuestion=$('question');
if(ciQuestion)ciQuestion.addEventListener('keydown',e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();run()}});
ciBindClick('followupSend',()=>{const followup=$('followup');if(!followup||!ciQuestion)return;const q=followup.value.trim();if(q){ciQuestion.value=q;followup.value='';run()}});
const ciFollowup=$('followup');
if(ciFollowup)ciFollowup.onkeydown=e=>{if(e.key==='Enter'){const send=$('followupSend');if(send)send.click()}};
ciBindClick('newAnalysis',()=>{if(ciQuestion)ciQuestion.value='';state.result=null;ciLiveReset(state.project);loadView('ask');if(ciQuestion)ciQuestion.focus()});
ciBindClick('clearRecent',()=>{state.recent=[];try{localStorage.removeItem('ci_recent')}catch{}renderRecent()});
ciBindClick('export',()=>{if(!state.result)return toast('No evidence to export');const b=new Blob([JSON.stringify(state.result,null,2)],{type:'application/json'}),a=document.createElement('a');a.href=URL.createObjectURL(b);a.download='codeintelligence-evidence.json';a.click();URL.revokeObjectURL(a.href)});
document.querySelectorAll('#nav button[data-view]').forEach(b=>b.onclick=()=>loadView(b.dataset.view));if($('workspaceMenu'))$('workspaceMenu').onchange=()=>{if($('workspaceMenu').value)loadView($('workspaceMenu').value);$('workspaceMenu').value=''};document.querySelectorAll('#tabs button').forEach(b=>b.onclick=()=>showTab(b.dataset.tab));document.querySelectorAll('[data-open]').forEach(b=>b.onclick=()=>loadView(b.dataset.open));document.querySelectorAll('[data-tab-jump]').forEach(b=>b.onclick=()=>{loadView('ask');showTab(b.dataset.tabJump)});document.querySelectorAll('[data-question]').forEach(b=>b.onclick=()=>{$('question').value=b.dataset.question;run()});try{state.recent=JSON.parse(localStorage.getItem('ci_recent')||'[]')}catch{}renderRecent();renderAnswer({answer:'Ask a question to retrieve live CodeIntelligence evidence.'});ciWorkspaceState('Select a project to begin');setVisible('insightsPanel',false);updateProjectGate();check();

// Hydrate newly rendered evidence without blocking ASK or changing analysis results.
const ciJiraObserver=new MutationObserver(()=>{void hydrateJiraLinks();});
ciJiraObserver.observe(document.body,{childList:true,subtree:true});
void hydrateJiraLinks();

// Materialize collapsed historical evidence only when opened.
document.addEventListener("toggle",event=>{const d=event.target;if(!(d instanceof HTMLDetailsElement)||!d.open)return;const template=Array.from(d.children).find(x=>x.matches("template[data-ci-lazy]"));if(template){template.replaceWith(template.content.cloneNode(true));}},true);
