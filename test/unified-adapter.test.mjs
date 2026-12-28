import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {createHash,randomUUID,generateKeyPairSync,sign} from 'node:crypto';
import {createJournalModel,latestId} from '../prototype/unified-journal.mjs';

const generation='a'.repeat(64),key='dedicated-unified-key'.repeat(2),token='viewer-token'.repeat(3);
const stage='synthetic-stage',folderId='synthetic-unified-folder',pointer='UNIFIED_JOURNAL_POINTER',claimKey='UNIFIED_JOURNAL_CLAIM',uploadKey='UNIFIED_JOURNAL_BOOTSTRAP',cutoverState='UNIFIED_CUTOVER_STATE',cutoverProof='UNIFIED_CUTOVER_PROOF',prodChallenge='UNIFIED_PRODUCTION_CHALLENGE',projectionChallenge='UNIFIED_PROJECTION_WITNESS_CHALLENGE',projectionBinding='UNIFIED_PROJECTION_WITNESS_BINDING';
const ownerId='00000000-0000-4000-8000-000000000001',otherOwner='00000000-0000-4000-8000-000000000002';
const id=n=>n.toString(16).padStart(64,'0'),opId=n=>'00000000-0000-4000-8000-'+n.toString(16).padStart(12,'0');
const board=text=>({schema:1,demo:true,objects:[{id:'text',type:'text',x:0,y:0,w:100,h:20,text}]});
const hash=b=>createHash('sha256').update(JSON.stringify(b)).digest('hex');
const sources=['BoardJsonV2.js','Code.js','UnifiedJournal.js','UnifiedAdapter.js'].map(name=>({name,source:readFileSync(new URL('../'+name,import.meta.url),'utf8')}));
function fixture(options={}){
 const values={SYNTHETIC_DEMO_ENABLED:'true',BOARD_JSON_FILE_ID:'seed',VIEW_TOKEN:token,BOARD_WRITE_KEY:'old-write-key'.repeat(3),MAGIC_TOKEN:'old-magic-key'.repeat(3),
  UNIFIED_JOURNAL_ENABLED:'true',UNIFIED_JOURNAL_ENV:'staging',UNIFIED_JOURNAL_STAGING_SCRIPT_ID:stage,UNIFIED_JOURNAL_GENERATION:generation,
  UNIFIED_JOURNAL_KEY:key,UNIFIED_JOURNAL_FOLDER_ID:folderId,...options.values};
 const calls={allocated:0,sets:0,claimSets:0,released:0,folderReads:0},files=new Map(),fault={...options.fault};
 const owner={getEmail:()=> 'owner@example.invalid'},resource=(extra={})=>({getOwner:()=>owner,getViewers:()=>[],getEditors:()=>[],getSharingAccess:()=> 'PRIVATE',isTrashed:()=>false,...extra});
 const props={getProperty:k=>values[k],setProperty:(k,v)=>{assert.ok([pointer,claimKey,uploadKey,cutoverState,prodChallenge,projectionChallenge,projectionBinding].includes(k));const mode=k===pointer?fault.set:k===claimKey?fault.claimSet:k===uploadKey?fault.uploadSet:k===cutoverState?fault.cutoverSet:k===prodChallenge?fault.prodSet:k===projectionChallenge?fault.projectionSet:fault.bindingSet;if(k===pointer)calls.sets++;else calls.claimSets++;if(mode==='before')throw Error('set failed');values[k]=v;if(mode==='after')throw Error('ambiguous');},setProperties:o=>Object.assign(values,o)};
 const folder=resource({getId:()=>folderId,createFile:(name,raw,mime)=>{
  assert.match(name,/^unified-(?:journal|bootstrap-(?:index|chunk))-[a-f0-9-]{36}\.json$/);assert.equal(mime,'application/json');
  if(fault.create)throw Error('quota');
  const fileId='f'+(++calls.allocated),file=resource({name,raw,getId:()=>fileId,getName:()=>file.name,getBlob:()=>({getDataAsString:()=>file.raw}),
   getParents:()=>{let used=false;return {hasNext:()=>!used,next:()=>{used=true;return {getId:()=>file.parent};}};},
   parent:folderId,setTrashed:()=>assert.fail('never trash any file')});
  if(fault.filePrivate)file.getSharingAccess=()=> 'ANYONE';
  if(fault.fileName)file.name='wrong';
  if(fault.fileParent)file.parent='other';
  if(fault.fileRead)file.raw+=' ';
  files.set(fileId,file);return file;
 }});
 let held=false;
 const context=vm.createContext({ContentService:{MimeType:{JSON:'json'},createTextOutput:s=>({setMimeType:()=>JSON.parse(s)})},PropertiesService:{getScriptProperties:()=>props},
  ScriptApp:{getScriptId:()=>fault.project??stage,getService:()=>({getUrl:()=>fault.deploymentUrl??'https://script.google.com/macros/s/synthetic-deployment/exec'})},DriveApp:{Access:{PRIVATE:'PRIVATE'},getFolderById:id=>{calls.folderReads++;assert.equal(id,folderId);return folder;},getFileById:id=>files.get(id)},
  Utilities:{getUuid:()=>fault.uuid??randomUUID(),base64DecodeWebSafe:s=>[...Buffer.from(s,'base64url')].map(b=>b>127?b-256:b),base64EncodeWebSafe:b=>Buffer.from(b).toString('base64url'),DigestAlgorithm:{SHA_256:'sha'},Charset:{UTF_8:'UTF-8'},computeDigest:(_,s)=>[...createHash('sha256').update(s).digest()].map(x=>x>127?x-256:x)},
  LockService:{getScriptLock:()=>{let own=false;return {tryLock:()=>{fault.beforeLock?.();if(fault.busy||held)return false;held=own=true;return true;},hasLock:()=>own,releaseLock:()=>{assert.equal(own,true);held=own=false;calls.released++;}};}}});
 if(options.jwt)new vm.Script(readFileSync(new URL('../JwtLibrary.js',import.meta.url),'utf8')).runInContext(context);
 for(const s of sources)new vm.Script(s.source,{filename:process.cwd()+'/'+s.name}).runInContext(context);
 const normalize=b=>JSON.parse(JSON.stringify(context.validate_(b))),model=createJournalModel(normalize);
 const snapshot=(records=[],tombstones=[])=>({generation,records,tombstones,complete:true});
 const post=(action,fields={},auth={key,owner:ownerId})=>context.doPost({postData:{contents:JSON.stringify({action,generation,...auth,...fields})}});
 const claim=(owner=ownerId)=>post('journal_claim',{owner});
 const init=(records=[],tombstones=[])=>{const got=claim();return got.ok?post('journal_init',{snapshot:snapshot(records,tombstones)}):got;};
 const publish=(head,n,text,number=n,evictId=null)=>({generation,opId:opId(number),expectedSeq:head.state.seq,expectedDigest:head.digest,type:'publish',id:id(n),board:board(text),evictId});
 const cmd=(head,type,n,number,extra)=>({generation,opId:opId(number),expectedSeq:head.state.seq,expectedDigest:head.digest,type,id:id(n),...extra});
 const record=(n,order)=>{const b=normalize(board('fixture'+n));return {id:id(n),contentId:hash(b),version:1,order,inserted:false,board:b};};
 const project=(head,op)=>{const r=model.apply(head,op);assert.equal(r.ok,true,JSON.stringify(r));return {r,response:post('journal_project',{op,receipt:r.receipt,digest:r.envelope.digest})};};
 const file=()=>files.get(JSON.parse(values[pointer]).fileId);
 return {values,calls,files,fault,folder,context,model,post,init,claim,snapshot,publish,cmd,record,project,file};
}
const err=(r,error)=>assert.deepEqual(r,{ok:false,error});
const ok=r=>{assert.equal(r.ok,true,JSON.stringify(r));return r;};

test('staging and credential gates fail closed; dormant mode cannot reactivate old writes',()=>{
 for(const values of [
  {UNIFIED_JOURNAL_ENABLED:'false'},{UNIFIED_JOURNAL_ENV:'production'},{UNIFIED_JOURNAL_STAGING_SCRIPT_ID:''},
  {UNIFIED_JOURNAL_GENERATION:'invalid'},{UNIFIED_JOURNAL_KEY:'short'},{UNIFIED_JOURNAL_KEY:token},
  {UNIFIED_JOURNAL_FOLDER_ID:''},{whiteboard_history_folder:folderId},{UNIFIED_JOURNAL_FOLDER_ID:'seed'}
 ]){
  const f=fixture({values});err(f.init(),'unified forbidden');assert.equal(f.calls.folderReads,0);
 }
 const f=fixture({fault:{project:'not-stage'}});err(f.init(),'unified forbidden');
 const g=fixture();err(g.post('journal_read',{}, {token}),'unified forbidden');err(g.post('journal_pending_read',{}, {key}),'unified forbidden');
 err(g.post('journal_read',{generation:id(2)}),'unified forbidden');
 err(g.post('journal_pending_accept',{}, {token:'bad'}),'unified forbidden');
 err(g.post('journal_read'),'journal not initialized');
 const inactive=fixture({values:{UNIFIED_JOURNAL_ENABLED:'false'}});
 err(inactive.post('write_view',{board:board('legacy')},{token}),'legacy writer fenced');
 assert.equal(inactive.values.board_meta,undefined);assert.equal(inactive.values[pointer],undefined);
 const enabled=fixture();
 for(const action of ['write_view','history_put','history_update','history_delete','insert_history','history_restore_live','publish_fallback','fallback_ack','publish_view',undefined])err(enabled.post(action,{board:board('fenced')},{token}),'legacy writer fenced');
 assert.equal(enabled.values.board_meta,undefined);
 assert.equal(enabled.values[pointer],undefined);
 assert.deepEqual(enabled.post('history_list',{}, {token}).entries,[]);
});
test('actual doPost initializes private full snapshot, projects publish/edit/delete and preserves exact idempotent receipt',()=>{
 const f=fixture(),a=f.record(1,10),initial=ok(f.init([a]));
 assert.equal(initial.latestId,a.id);assert.equal(initial.authority,'distributor');assert.equal(initial.mode,'staging-isolated');
 const firstPointer=f.values[pointer];assert.equal(f.calls.allocated,1);
 assert.equal(ok(f.init([a])).confirmed.digest,initial.confirmed.digest);assert.equal(f.values[pointer],firstPointer);
 err(f.init([]),'journal already initialized');
 const op=f.publish(initial.confirmed,2,'new'),{r,response}=f.project(initial.confirmed,op);
 assert.equal(response.ok,true);assert.equal(response.digest,r.envelope.digest);assert.deepEqual(response.receipt,r.receipt);
 assert.equal(response.confirmed.state.records.length,2);assert.equal(latestId(response.confirmed),id(2));
 const edit=f.cmd(response.confirmed,'edit',2,3,{board:board('edited'),expectedVersion:1}),edited=f.project(response.confirmed,edit).response;
 assert.equal(edited.ok,true);assert.equal(edited.confirmed.state.records.at(-1).version,2);
 const retry=ok(f.post('journal_project',{op,receipt:r.receipt,digest:r.envelope.digest}));
 assert.equal(retry.duplicate,true);assert.equal(retry.digest,r.envelope.digest);assert.equal(retry.confirmed.digest,edited.confirmed.digest);
 const del=f.cmd(edited.confirmed,'delete',2,4,{expectedVersion:2}),deleted=ok(f.project(edited.confirmed,del).response);
 assert.equal(latestId(deleted.confirmed),a.id);
 const last=f.cmd(deleted.confirmed,'delete',1,5,{expectedVersion:1}),empty=ok(f.project(deleted.confirmed,last).response);
 assert.equal(latestId(empty.confirmed),null);assert.equal(empty.confirmed.state.records.length,0);
 assert.equal(f.files.size,5);assert.equal(f.values.board_meta,undefined);assert.equal(f.values.whiteboard_history_index,undefined);
 assert.equal(ok(f.post('journal_read')).confirmed.digest,empty.confirmed.digest);
 err(f.post('journal_unknown'),'invalid unified action');
});
test('pending publish/edit/delete use provisional tail and commit only through exact distributor projection',()=>{
 const f=fixture(),initial=ok(f.init()),p=f.publish(initial.confirmed,1,'new');
 const a=ok(f.post('journal_pending_accept',{op:p,expectedRevision:initial.revision},{token}));
 assert.equal(a.pending,true);assert.equal(a.latestId,null);assert.equal(a.preview.latestId,id(1));assert.equal(a.preview.provisional,true);
 assert.equal(a.confirmed.state.records.length,0);
 const e={...f.cmd(initial.confirmed,'edit',1,2,{board:board('edited'),expectedVersion:1}),expectedSeq:a.preview.expectedSeq,expectedDigest:a.preview.expectedDigest};
 const b=ok(f.post('journal_pending_accept',{op:e,expectedRevision:a.revision},{token}));
 const d={...f.cmd(initial.confirmed,'delete',1,3,{expectedVersion:2}),expectedSeq:b.preview.expectedSeq,expectedDigest:b.preview.expectedDigest};
 const c=ok(f.post('journal_pending_accept',{op:d,expectedRevision:b.revision},{token}));
 assert.equal(c.preview.latestId,null);assert.deepEqual(c.confirmed.state.tombstones,[]);
 const viewer=ok(f.post('journal_pending_read',{}, {token}));assert.equal(viewer.pendingCount,3);assert.equal(viewer.pending,undefined);
 const internal=ok(f.post('journal_read'));assert.deepEqual(internal.pending,[p,e,d]);
 const repeat=ok(f.post('journal_pending_accept',{op:p,expectedRevision:initial.revision},{token}));assert.equal(repeat.duplicate,true);
 err(f.post('journal_pending_accept',{op:{...p,board:board('different')},expectedRevision:c.revision},{token}),'operation id conflict');
 let head=initial.confirmed;
 for(const op of [p,e,d]){const response=ok(f.project(head,op).response);head=response.confirmed;}
 assert.equal(latestId(head),null);assert.equal(head.state.tombstones[0].id,id(1));assert.equal(ok(f.post('journal_read')).pendingCount,0);
 const confirmed=ok(f.post('journal_pending_accept',{op:p,expectedRevision:0},{token}));
 assert.equal(confirmed.pending,false);assert.equal(confirmed.duplicate,true);assert.equal(confirmed.receipt.opId,p.opId);
 assert.equal(confirmed.digest,f.model.apply(initial.confirmed,p).envelope.digest);
});
test('projection conflicts, receipt mismatch, queue conflict and pending deletion never mutate confirmed on their own',()=>{
 const f=fixture(),a=f.record(1,10),initial=ok(f.init([a])),op=f.cmd(initial.confirmed,'delete',1,1,{expectedVersion:1});
 const queued=ok(f.post('journal_pending_accept',{op,expectedRevision:initial.revision},{token}));
 err(f.post('journal_pending_accept',{op:f.publish(initial.confirmed,2,'stale queue'),expectedRevision:0},{token}),'fallback queue conflict');
 const other=f.cmd(initial.confirmed,'edit',1,2,{board:board('other'),expectedVersion:1}),r=f.model.apply(initial.confirmed,other);
 err(f.post('journal_project',{op:other,receipt:r.receipt,digest:id(99)}),'projection receipt mismatch');
 const edited=ok(f.project(initial.confirmed,other).response);
 assert.equal(edited.pendingCount,1);assert.equal(ok(f.post('journal_read')).blocked.error,'snapshot conflict');
 err(f.post('journal_project',{op,receipt:{},digest:id(99)}),'snapshot conflict');
 assert.equal(ok(f.post('journal_read')).confirmed.state.tombstones.length,0);
 assert.equal(queued.preview.latestId,null);
});
test('ScriptLock, fence recheck and pointer readback around ambiguous commits',()=>{
 const f=fixture({fault:{busy:true}});err(f.init(),'busy');assert.equal(f.calls.released,0);
 f.fault.busy=false;f.fault.beforeLock=()=>{f.values.UNIFIED_JOURNAL_GENERATION=id(9);};
 err(f.init(),'unified forbidden');assert.equal(f.calls.released,1);delete f.fault.beforeLock;f.values.UNIFIED_JOURNAL_GENERATION=generation;
 f.fault.set='before';err(f.init(),'journal commit unconfirmed');assert.equal(f.values[pointer],undefined);assert.equal(f.files.size,1);
 f.fault.set='after';const initial=ok(f.init());assert.equal(f.files.size,2);
 const old=f.values[pointer],op=f.publish(initial.confirmed,1,'new'),r=f.model.apply(initial.confirmed,op);
 f.fault.set='before';err(f.post('journal_project',{op,receipt:r.receipt,digest:r.envelope.digest}),'journal commit unconfirmed');
 assert.equal(f.values[pointer],old);assert.equal(ok(f.post('journal_read')).confirmed.digest,initial.confirmed.digest);
 f.fault.set='after';const committed=ok(f.post('journal_project',{op,receipt:r.receipt,digest:r.envelope.digest}));
 assert.equal(committed.confirmed.digest,r.envelope.digest);assert.equal(ok(f.post('journal_project',{op,receipt:r.receipt,digest:r.envelope.digest})).duplicate,true);
});
test('private folder, immutable file integrity and unknown pointer failures fail closed',()=>{
 for(const flag of ['filePrivate','fileName','fileParent','fileRead']){
  const f=fixture({fault:{[flag]:true}});err(f.init(),'journal commit unconfirmed');assert.equal(f.values[pointer],undefined);
 }
 const f=fixture();f.folder.getSharingAccess=()=> 'ANYONE';err(f.init(),'journal unavailable');assert.equal(f.values[pointer],undefined);
 const quota=fixture({fault:{create:true}});err(quota.init(),'journal unavailable');assert.equal(quota.values[pointer],undefined);
 const g=fixture();ok(g.init());const original=g.values[pointer],file=g.file(),raw=file.raw;
 for(const bad of ['{}',JSON.stringify({...JSON.parse(original),generation:id(8)})]){
  g.values[pointer]=bad;err(g.post('journal_read'),'journal unavailable');
 }
 g.values[pointer]=original;file.parent='other';err(g.post('journal_read'),'journal unavailable');file.parent=folderId;
 file.getSharingAccess=()=> 'ANYONE';err(g.post('journal_read'),'journal unavailable');file.getSharingAccess=()=> 'PRIVATE';
 file.raw='{}';err(g.post('journal_read'),'journal unavailable');file.raw=raw;
 const forged=JSON.parse(raw);forged.ledger.revision=2;file.raw=JSON.stringify(forged);g.values[pointer]=JSON.stringify({...JSON.parse(original),digest:hash(forged)});
 err(g.post('journal_read'),'journal unavailable');
});

test('oldest eviction is exact at capacity; unknown records and tombstones never removed',()=>{
 const f=fixture(),records=Array.from({length:20},(_,i)=>f.record(i+1,i+1)),dead={id:id(99),kind:'legacy',marker:'1'};
 const initial=ok(f.init(records,[dead]));
 const refused=f.publish(initial.confirmed,21,'new',21,null);
 err(f.post('journal_project',{op:refused,receipt:{},digest:id(8)}),'history capacity');
 const wrong=f.publish(initial.confirmed,21,'new',21,records[1].id);
 err(f.post('journal_project',{op:wrong,receipt:{},digest:id(8)}),'history capacity');
 const right=f.publish(initial.confirmed,21,'new',21,records[0].id),r=ok(f.project(initial.confirmed,right).response);
 assert.deepEqual(r.confirmed.state.records.slice(0,-1),records.slice(1));
 assert.deepEqual(r.confirmed.state.tombstones,[dead,{id:records[0].id,kind:'evicted',marker:right.opId}]);
 const resurrect=f.publish(r.confirmed,99,'no',22,records[1].id);
 err(f.post('journal_project',{op:resurrect,receipt:{},digest:id(8)}),'id unavailable');
});
test('duplicate projection can settle a later pending intent without discarding an earlier conflicted draft',()=>{
 const f=fixture(),initial=ok(f.init()),p1=f.publish(initial.confirmed,1,'first'),r1=f.model.apply(initial.confirmed,p1);
 const p2=f.publish(r1.envelope,2,'second');
 const q1=ok(f.post('journal_pending_accept',{op:p2,expectedRevision:initial.revision},{token}));
 ok(f.post('journal_pending_accept',{op:p1,expectedRevision:q1.revision},{token}));
 ok(f.project(initial.confirmed,p1).response);
 const r2=ok(f.project(r1.envelope,p2).response);
 assert.equal(r2.pendingCount,1);
 const settled=ok(f.post('journal_project',{op:p1,receipt:r1.receipt,digest:r1.envelope.digest}));
 assert.equal(settled.duplicate,true);assert.equal(settled.pendingCount,0);
 const g=fixture(),start=ok(g.init()),op=g.publish(start.confirmed,1,'actual'),altered={...op,board:board('conflicting')};
 ok(g.post('journal_pending_accept',{op:altered,expectedRevision:start.revision},{token}));
 const actual=g.project(start.confirmed,op);
 assert.equal(actual.response.pendingCount,1);
 const before=g.calls.allocated;
 const replay=ok(g.post('journal_project',{op,receipt:actual.r.receipt,digest:actual.r.envelope.digest}));
 assert.equal(replay.pendingCount,1);assert.equal(g.calls.allocated,before);
});
test('invalid bootstrap, queue persistence failures and exhausted revision reject without mutation',()=>{
 const f=fixture();ok(f.claim());
 err(f.post('journal_init',{snapshot:{...f.snapshot(),complete:false}}),'invalid bootstrap snapshot');
 err(f.post('journal_init',{snapshot:{...f.snapshot(),generation:id(8)}}),'invalid bootstrap snapshot');
 const initial=ok(f.init()),old=f.values[pointer],op=f.publish(initial.confirmed,1,'pending');
 f.fault.set='before';
 err(f.post('journal_pending_accept',{op,expectedRevision:initial.revision},{token}),'journal commit unconfirmed');
 assert.equal(f.values[pointer],old);
 f.fault.set='after';ok(f.post('journal_pending_accept',{op,expectedRevision:initial.revision},{token}));
 const raw=JSON.parse(f.file().raw);raw.ledger.revision=Number.MAX_SAFE_INTEGER;f.file().raw=JSON.stringify(raw);
 f.values[pointer]=JSON.stringify({...JSON.parse(f.values[pointer]),digest:hash(raw),revision:raw.ledger.revision});
 const actual=f.model.apply(initial.confirmed,op);
 err(f.post('journal_project',{op,receipt:actual.receipt,digest:actual.envelope.digest}),'fallback queue exhausted');
});
test('manifest schema/size bounds and defensive save reject bad data without creating files',()=>{
 const f=fixture();ok(f.init());const file=f.file(),original=f.values[pointer],raw=file.raw;
 for(const modify of [
  m=>{m.schema=2;},m=>{m.ledger.pending=null;},m=>{m.projected=[{opId:opId(1),seq:1,digest:id(1)}];}
 ]){
  const m=JSON.parse(raw);modify(m);file.raw=JSON.stringify(m);f.values[pointer]=JSON.stringify({...JSON.parse(original),digest:hash(m)});
  err(f.post('journal_read'),'journal unavailable');
 }
 f.values[pointer]='';err(f.post('journal_read'),'journal unavailable');
 file.raw='x'.repeat(8*1024*1024+1);f.values[pointer]=original;err(f.post('journal_read'),'journal unavailable');
 const p=f.context.PropertiesService.getScriptProperties(),c=f.context.unifiedConfig_(p),models=f.context.unifiedModels_();
 const before=f.calls.allocated;
 assert.equal(f.context.unifiedSave_(p,c,models,{}),false);
 // Real canonical synthetic boards exceeding the immutable manifest quota:
 // direct defensive function test, not a request bypass in the deployed API.
 const large={schema:1,demo:true,objects:Array.from({length:36},(_,i)=>({id:'i'+i,type:'image',x:0,y:0,w:1,h:1,src:'data:image/png;base64,'+'A'.repeat(118000)}))};
 const b=JSON.parse(JSON.stringify(f.context.validate_(large)));
 const records=[1,2].map(n=>({id:id(n),contentId:hash(b),version:1,order:n,inserted:false,board:b}));
 const initial=f.model.initialize(f.snapshot(records)).envelope;
 const ledger=models.fallback.create(initial).state;
 assert.equal(f.context.unifiedSave_(p,c,models,{schema:1,genesisDigest:initial.digest,ledger,projected:[]}),false);
 assert.equal(f.calls.allocated,before);
});

test('generation-scoped durable owner claim rejects competing process even with same internal key',()=>{
 const f=fixture();
 err(f.post('journal_claim',{owner:'bad'}),'invalid writer owner');
 err(f.post('journal_init',{snapshot:f.snapshot()}),'writer claim required');
 err(f.post('journal_release',{expectedSeq:0,expectedDigest:id(8)}),'writer claim required');
 const c=ok(f.claim());assert.equal(c.claimedOwner,ownerId);assert.equal(c.duplicate,false);
 const durable=f.values[claimKey],writes=f.calls.claimSets;
 assert.equal(ok(f.claim()).duplicate,true);assert.equal(f.calls.claimSets,writes);
 err(f.claim(otherOwner),'writer already claimed');assert.equal(f.values[claimKey],durable);
 err(f.post('journal_init',{snapshot:f.snapshot(),owner:otherOwner}),'writer claim required');
 err(f.post('journal_release',{expectedSeq:0,expectedDigest:id(8)}),'writer release not settled');
 const initial=ok(f.init());
 assert.equal(initial.claimed,true);assert.equal(initial.claimedOwner,ownerId);
 const hidden=ok(f.post('journal_read',{}, {key}));assert.equal(hidden.claimed,true);assert.equal(hidden.claimedOwner,null);
 const other=ok(f.post('journal_read',{owner:otherOwner}));assert.equal(other.claimedOwner,null);
 const viewer=ok(f.post('journal_pending_read',{}, {token}));assert.equal(viewer.claimedOwner,undefined);
 const op=f.publish(initial.confirmed,1,'a'),r=f.model.apply(initial.confirmed,op);
 err(f.post('journal_project',{owner:otherOwner,op,receipt:r.receipt,digest:r.envelope.digest}),'writer claim required');
 err(f.post('journal_project',{op,receipt:r.receipt,digest:r.envelope.digest},{key}),'writer claim required');
 assert.equal(ok(f.post('journal_read')).confirmed.digest,initial.confirmed.digest);
 assert.equal(ok(f.project(initial.confirmed,op).response).confirmed.digest,r.envelope.digest);
 assert.equal(ok(f.claim()).duplicate,true); // same durable identity restart
 err(f.claim(otherOwner),'writer already claimed'); // no clock/lease takeover
});
test('explicit clean release requires matching owner/head, no pending; new owner can claim only settled checkpoint',()=>{
 const f=fixture(),initial=ok(f.init());
 const release=(head,fields={})=>f.post('journal_release',{owner:ownerId,expectedSeq:head.state.seq,expectedDigest:head.digest,...fields});
 err(release(initial.confirmed,{owner:'bad'}),'invalid writer release');
 err(release(initial.confirmed,{owner:otherOwner}),'writer claim required');
 err(release(initial.confirmed,{expectedDigest:id(99)}),'writer release not settled');
 const op=f.publish(initial.confirmed,1,'a');
 ok(f.post('journal_pending_accept',{op,expectedRevision:initial.revision},{token}));
 err(release(initial.confirmed),'writer release not settled');
 const head=ok(f.project(initial.confirmed,op).response).confirmed;
 err(release(initial.confirmed),'writer release not settled');
 const done=ok(release(head));assert.equal(done.duplicate,false);assert.equal(done.claimedOwner,null);
 const read=ok(f.post('journal_read'));assert.equal(read.claimed,false);assert.equal(read.claimedOwner,null);
 assert.equal(ok(release(head)).duplicate,true);
 err(release(head,{owner:otherOwner}),'writer claim required');
 // Offline viewers may still queue while distributor is stopped; confirmed
 // checkpoint does not move, next explicit claimant can recover FIFO.
 const later=f.publish(head,2,'later');
 ok(f.post('journal_pending_accept',{op:later,expectedRevision:read.revision},{token}));
 const newOwner=ok(f.claim(otherOwner));assert.equal(newOwner.duplicate,false);assert.equal(newOwner.claimedOwner,otherOwner);
 err(f.claim(),'writer already claimed');
 const next=f.model.apply(head,later);
 err(f.post('journal_project',{op:later,receipt:next.receipt,digest:next.envelope.digest}),'writer claim required');
 const committed=ok(f.post('journal_project',{owner:otherOwner,op:later,receipt:next.receipt,digest:next.envelope.digest}));
 assert.equal(committed.pendingCount,0);
 assert.equal(committed.confirmed.digest,next.envelope.digest);
});
test('ambiguous claim/release writes are confirmed only by exact readback; no implicit adoption after corruption',()=>{
 const f=fixture({fault:{claimSet:'before'}});
 err(f.claim(),'writer claim unconfirmed');assert.equal(f.values[claimKey],undefined);
 f.fault.claimSet='after';assert.equal(ok(f.claim()).duplicate,false);
 const init=ok(f.init()),old=f.values[claimKey],fields={expectedSeq:0,expectedDigest:init.confirmed.digest};
 f.fault.claimSet='before';err(f.post('journal_release',fields),'writer release unconfirmed');
 assert.equal(f.values[claimKey],old);err(f.claim(otherOwner),'writer already claimed');
 f.fault.claimSet='after';assert.equal(ok(f.post('journal_release',fields)).duplicate,false);
 const released=f.values[claimKey];
 delete f.values[claimKey];err(f.claim(otherOwner),'writer claim missing');err(f.post('journal_read'),'writer claim missing');
 for(const bad of ['{}',JSON.stringify({...JSON.parse(released),generation:id(3)}),JSON.stringify({generation,owner:null,release:null}),
  JSON.stringify({generation,owner:'bad',release:null}),JSON.stringify({generation,owner:null,release:{owner:ownerId,seq:0,digest:'bad'}})]){
  f.values[claimKey]=bad;err(f.claim(otherOwner),'journal unavailable');
 }
 f.values[claimKey]=JSON.stringify({...JSON.parse(released),release:{owner:ownerId,seq:1,digest:id(3)}});
 err(f.claim(otherOwner),'writer release checkpoint mismatch');
 f.values[claimKey]=released;ok(f.claim(otherOwner));
});


test('all legacy board mutations are permanently fenced before the lock',()=>{
 const sample=fixture({values:{UNIFIED_JOURNAL_ENABLED:'false'}}),b=sample.context.validate_(board('race')),stable=hash(b);
 const rawKey=sample.values.BOARD_WRITE_KEY,magicKey=sample.values.MAGIC_TOKEN;
 const cases=[
  ['write_view',{board:b},{token}],
  [undefined,{board:b},{key:rawKey}],['legacy_raw',{board:b},{key:magicKey}],
  ['history_put',{board:b,rev:'123'},{token}],
  ['history_update',{board:b,id:stable,expectedContentId:stable},{token}],
  ['history_delete',{id:stable},{token}],
  ['insert_history',{board:b},{token}],['insert_history',{board:b},{key:rawKey}],
  ['history_prepare_edit',{id:stable,expectedContentId:stable,rev:'123',board:b},{token}],
  ['history_restore_live',{id:stable,expectedContentId:stable,expectedTombstone:'1',rev:'123',board:b},{token,key:rawKey}],
  ['publish_fallback',{postId:opId(9),submittedAt:Date.now(),board:b},{token}],
  ['fallback_ack',{postId:opId(9)},{token}]
 ];
 for(const [action,fields,auth] of cases){
  const f=fixture({values:{UNIFIED_JOURNAL_ENABLED:'false'}}),before={...f.values};
  f.fault.beforeLock=()=>assert.fail('retired mutation must not acquire the lock');
  err(f.post(action,fields,auth),'legacy writer fenced');
  assert.deepEqual(f.values,before,String(action));
  assert.equal(f.calls.allocated,0);assert.equal(f.calls.folderReads,0);assert.equal(f.calls.released,0);
 }
 // The same race must not fence the existing read-only fallback route.
 const f=fixture({values:{UNIFIED_JOURNAL_ENABLED:'false'}});
 f.fault.beforeLock=()=>{f.values.UNIFIED_JOURNAL_ENABLED='true';};
 assert.deepEqual(f.post('fallback_get',{}, {token}),{ok:true,pending:null});
 assert.deepEqual(f.post('history_list',{}, {token}),{ok:true,entries:[]});
 assert.equal(f.calls.released,1);assert.equal(f.calls.allocated,0);
});

function uploadFixture(f,records=[],tombstones=[]){
 const snapshot=f.snapshot(records,tombstones),data=JSON.stringify(snapshot),result=f.model.initialize(snapshot);
 assert.equal(result.ok,true);const expectedDigest=result.envelope.digest;
 const chunks=[];for(let i=0;i<data.length;){let end=Math.min(i+60000,data.length);if(/[\uD800-\uDBFF]$/.test(data.slice(i,end)))end--;chunks.push(data.slice(i,end));i=end;}
 const metadata={expectedDigest,totalChunks:chunks.length,totalChars:data.length};
 return {snapshot,data,chunks,metadata,expectedDigest,begin:()=>f.post('journal_bootstrap_begin',metadata),chunk:(index,extra={})=>f.post('journal_bootstrap_chunk',{expectedDigest,index,data:chunks[index],...extra}),seal:()=>f.post('journal_bootstrap_seal',{expectedDigest})};
}
test('actual doPost uploads >564k synthetic snapshot in order, no canonical manifest until seal, exact replay',()=>{
 const f=fixture();ok(f.claim());
 const records=Array.from({length:16},(_,i)=>{
  const r=f.record(i+1,i+1),b=JSON.parse(JSON.stringify(f.context.validate_({schema:1,demo:true,objects:[{id:'image',type:'image',x:0,y:0,w:100,h:20,text:'合成😀',src:'data:image/png;base64,'+'A'.repeat(40000)}]})));
  return {...r,board:b,contentId:hash(b)};
 });
 const u=uploadFixture(f,records,[{id:id(999),kind:'legacy',marker:'1'}]);assert.ok(u.data.length>564443);
 err(f.post('journal_init',{snapshot:u.snapshot}),'invalid request');
 const begin=ok(u.begin());assert.equal(begin.nextIndex,0);assert.equal(begin.duplicate,false);
 assert.equal(ok(u.begin()).duplicate,true);
 err(f.post('journal_init',{snapshot:f.snapshot()}),'bootstrap in progress');
 err(u.seal(),'bootstrap incomplete');err(u.chunk(1),'bootstrap chunk out of order');
 for(let i=0;i<u.chunks.length;i++){
  const accepted=ok(u.chunk(i));assert.equal(accepted.nextIndex,i+1);assert.equal(f.values[pointer],undefined);
  assert.equal(ok(u.chunk(i)).duplicate,true);
  err(u.chunk(i,{data:'different'}),'bootstrap chunk conflict');
  err(f.post('journal_read'),'journal not initialized');
  err(f.post('journal_pending_read',{}, {token}),'journal not initialized');
 }
 const sealed=ok(u.seal());assert.equal(sealed.confirmed.digest,u.expectedDigest);assert.deepEqual(sealed.confirmed.state.records,records);assert.equal(sealed.latestId,records.at(-1).id);
 assert.equal(ok(u.begin()).sealed,true);assert.equal(ok(u.seal()).confirmed.digest,u.expectedDigest);err(u.chunk(0),'journal already initialized');
 const committed=f.values[pointer];assert.equal(ok(f.post('journal_read')).confirmed.digest,u.expectedDigest);assert.equal(f.values[pointer],committed);
});
test('bootstrap request gates, incomplete uploads and conflicting reservation never change manifest',()=>{
 const f=fixture(),u=uploadFixture(f);
 err(u.begin(),'writer claim required');ok(f.claim());
 err(f.post('journal_bootstrap_begin',u.metadata,{token,owner:ownerId}),'unified forbidden');
 err(f.post('journal_bootstrap_begin',{...u.metadata,owner:otherOwner}),'writer claim required');
 err(f.post('journal_bootstrap_begin',{...u.metadata,generation:id(8)}),'unified forbidden');
 err(f.post('journal_bootstrap_begin',{...u.metadata,expectedDigest:'bad'}),'invalid bootstrap digest');
 for(const fields of [{totalChars:0},{totalChars:9000000},{totalChunks:0},{totalChunks:257},{totalChunks:2,totalChars:1},{totalChunks:1,totalChars:60001}])err(f.post('journal_bootstrap_begin',{...u.metadata,...fields}),'invalid bootstrap size');
 err(u.chunk(0),'bootstrap reservation conflict');err(u.seal(),'bootstrap reservation conflict');ok(u.begin());
 err(f.post('journal_bootstrap_begin',{...u.metadata,expectedDigest:id(99)}),'bootstrap reservation conflict');
 err(u.chunk(0,{expectedDigest:id(99)}),'bootstrap reservation conflict');
 for(const fields of [{index:-1},{index:1},{data:0},{data:''},{data:'a'.repeat(60001)},{data:'\ud800'},{data:'\udc00'}])err(u.chunk(0,fields),'invalid bootstrap chunk');
 err(u.chunk(0,{data:'x'}),'invalid bootstrap length');err(u.chunk(0,{data:u.data+'x'}),'invalid bootstrap length');
 err(f.post('journal_release',{expectedSeq:0,expectedDigest:u.expectedDigest}),'writer release not settled');
 f.fault.beforeLock=()=>{f.values.UNIFIED_JOURNAL_ENABLED='false';};err(u.chunk(0),'unified forbidden');delete f.fault.beforeLock;f.values.UNIFIED_JOURNAL_ENABLED='true';
 assert.equal(f.values[pointer],undefined);assert.equal(ok(u.begin()).nextIndex,0);
});
test('bootstrap uncertain writes resume and invalid snapshot or corrupt chunk fail closed',()=>{
 const f=fixture(),u=uploadFixture(f);ok(f.claim());
 f.fault.uploadSet='before';err(u.begin(),'bootstrap commit unconfirmed');assert.equal(f.values[uploadKey],undefined);
 f.fault.uploadSet='after';ok(u.begin());f.fault.uploadSet='before';err(u.chunk(0),'bootstrap commit unconfirmed');assert.equal(ok(u.begin()).nextIndex,0);
 f.fault.uploadSet='after';ok(u.chunk(0));assert.equal(ok(u.begin()).nextIndex,1);
 const index=f.files.get(JSON.parse(f.values[uploadKey]).fileId),chunk=f.files.get(JSON.parse(index.raw).chunks[0].ref.fileId),original=chunk.raw;
 chunk.raw+=' ';err(u.seal(),'journal unavailable');chunk.raw=original;
 f.fault.set='before';err(u.seal(),'journal commit unconfirmed');assert.equal(f.values[pointer],undefined);
 f.fault.set='after';ok(u.seal());assert.equal(ok(u.seal()).confirmed.digest,u.expectedDigest);
 for(const data of ['{'.repeat(u.data.length),JSON.stringify({...u.snapshot,complete:false}),JSON.stringify({...u.snapshot,generation:id(8)}),u.data]){
  const g=fixture();ok(g.claim());const expectedDigest=id(99);ok(g.post('journal_bootstrap_begin',{expectedDigest,totalChars:data.length,totalChunks:1}));
  ok(g.post('journal_bootstrap_chunk',{expectedDigest,index:0,data}));err(g.post('journal_bootstrap_seal',{expectedDigest}),'invalid bootstrap snapshot');assert.equal(g.values[pointer],undefined);
 }
});
test('bootstrap private upload references and tampered index fail closed; existing journal is immutable',()=>{
 const f=fixture(),u=uploadFixture(f);ok(f.claim());
 f.fault.filePrivate=true;err(u.begin(),'journal unavailable');delete f.fault.filePrivate;
 ok(u.begin());const saved=f.values[uploadKey],pointerRef=JSON.parse(saved),index=f.files.get(pointerRef.fileId);
 f.values[uploadKey]='{}';err(u.begin(),'journal unavailable');f.values[uploadKey]=saved;
 index.parent='other';err(u.begin(),'journal unavailable');index.parent=folderId;
 const original=index.raw;index.raw='{}';f.values[uploadKey]=JSON.stringify({...pointerRef,digest:hash(index.raw)});err(u.begin(),'journal unavailable');
 index.raw=original;f.values[uploadKey]=saved;
 ok(u.chunk(0));const ref=JSON.parse(f.values[uploadKey]),completeIndex=f.files.get(ref.fileId),entry=JSON.parse(completeIndex.raw);
 const chunk=f.files.get(entry.chunks[0].ref.fileId);chunk.raw+=' ';entry.chunks[0].ref.digest=hash(chunk.raw);
 completeIndex.raw=JSON.stringify(entry);f.values[uploadKey]=JSON.stringify({...ref,digest:hash(completeIndex.raw)});
 err(u.seal(),'invalid bootstrap length');assert.equal(f.values[pointer],undefined);
 const g=fixture(),initial=ok(g.init()),same=uploadFixture(g);assert.equal(initial.confirmed.digest,same.expectedDigest);
 assert.equal(ok(same.begin()).sealed,true);
 err(g.post('journal_bootstrap_begin',{...same.metadata,expectedDigest:id(7)}),'journal already initialized');
});

function cutoverFixture(f=fixture(),records=[f.record(1,10),f.record(2,20)],tombstones=[]){
 const snapshot=f.snapshot(records,tombstones),envelope=f.model.initialize(snapshot).envelope;
 const head={generation,owner:ownerId,seq:0,digest:envelope.digest},capture={complete:true,legacyDigest:id(1000),canonicalDigest:envelope.digest};
 const proof={generation,owner:ownerId,legacyRevisionBase:1000,stableIdAware:true,writerDirectoryDigest:id(2000),captures:[capture,capture],externalCheckpoint:head,distributorCheckpoint:head,queues:{inFlight:0,legacyOutbox:0,gasPending:0,deviceDrafts:0,unifiedPending:0},
  privateStorage:true,separateStorage:true,separateKey:true,legacyIngressClosed:true,legacyWriterStopped:true,mutationFenceInstalled:true,oldDeploymentsFenced:true,completeTombstones:true,completeQueues:true,completeDeviceDrafts:true};
 f.values.UNIFIED_CUTOVER_REHEARSAL='true';f.values[cutoverProof]=JSON.stringify(proof);
 const transition=(expectedPhase,targetPhase,extra={})=>f.post('journal_cutover_transition',{expectedPhase,targetPhase,expectedProofDigest:hash(proof),...extra});
 const read=()=>f.post('journal_cutover_read');
 return {f,snapshot,envelope,proof,transition,read};
}
test('actual doPost phase CAS, private proof, verified genesis, and confirmed-only read compatibility',()=>{
 const {f,snapshot,envelope,proof,transition,read}=cutoverFixture();
 err(read(),'cutover owner required');err(f.claim(otherOwner),'cutover owner required');ok(f.claim());
 const initial=ok(read());assert.equal(initial.phase,'legacy');assert.equal(initial.activationAllowed,false);assert.equal(initial.mode,'staging-cutover-rehearsal');assert.equal(initial.proofDigest,hash(proof));assert.equal(initial.claimedOwner,ownerId);assert.equal(initial.writerDirectoryDigest,proof.writerDirectoryDigest);
 err(f.post('journal_cutover_read',{}, {token}),'unified forbidden');
 err(f.post('journal_init',{snapshot}),'cutover bootstrap requires fenced phase');
 err(f.post('journal_pending_read',{}, {token}),'cutover not active');
 err(transition('legacy','active'),'invalid cutover transition');
 err(transition('legacy','prepared',{expectedProofDigest:id(3)}),'cutover proof conflict');
 err(transition('prepared','fenced'),'cutover phase conflict');
 assert.equal(ok(transition('legacy','prepared')).phase,'prepared');
 assert.equal(ok(transition('legacy','prepared')).phase,'prepared');
 assert.equal(ok(transition('prepared','fenced')).phase,'fenced');
 err(transition('fenced','active'),'journal unavailable');
 err(f.post('journal_init',{snapshot:f.snapshot()}),'cutover genesis mismatch');
 err(f.post('journal_bootstrap_begin',{expectedDigest:id(8),totalChunks:1,totalChars:1}),'cutover genesis mismatch');
 assert.equal(ok(f.post('journal_init',{snapshot})).mode,'staging-cutover-rehearsal');
 assert.equal(ok(f.post('journal_read')).mode,'staging-cutover-rehearsal');
 err(f.post('journal_project',{op:f.publish(envelope,3,'new'),receipt:{},digest:id(5)}),'cutover not active');
 assert.equal(ok(transition('fenced','active')).phase,'active');
 assert.equal(ok(transition('fenced','active')).phase,'active');
 err(transition('active','legacy'),'invalid cutover transition');
 err(f.post('journal_release',{expectedSeq:0,expectedDigest:envelope.digest}),'cutover release forbidden');
 err(f.post('journal_init',{snapshot}),'cutover bootstrap requires fenced phase');
 err(f.post('history_list',{}, {token:'bad'}),'forbidden');err(f.post('read_view',{}, {token:'bad'}),'forbidden');
 const first=ok(f.post('read_view',{}, {token}));assert.equal(first.id,id(2));assert.equal(first.rev,'1001');
 assert.equal(ok(f.context.doGet({parameter:{after:first.rev}})).unchanged,true);
 const magic=f.values.MAGIC_TOKEN;assert.equal(ok(f.post('read',{}, {token:magic})).id,id(2));
 const pending=ok(f.post('journal_pending_accept',{op:f.publish(envelope,3,'new draft'),expectedRevision:0},{token}));assert.equal(pending.pending,true);
 assert.equal(ok(f.post('read_view',{}, {token})).id,id(2));assert.deepEqual(ok(f.post('fallback_get',{}, {token})),{ok:true,pending:null});
 assert.equal(ok(f.post('history_get',{id:id(2),edit:true},{token})).editable,undefined);
 const records=ok(f.post('history_list',{}, {token})).entries;assert.deepEqual(records.map(r=>r.id),[id(2),id(1)]);
 const projected=ok(f.project(envelope,f.publish(envelope,3,'new draft')).response);assert.equal(projected.pendingCount,0);
 const second=ok(f.post('read_view',{}, {token}));assert.equal(second.id,id(3));assert.equal(second.rev,'1002');
 assert.equal(ok(read()).phase,'active');assert.equal(ok(read()).genesisDigest,envelope.digest);
 err(f.post('write_view',{board:board('unsafe')},{token}),'legacy writer fenced');
 err(f.post('history_delete',{id:id(2)},{token}),'legacy writer fenced');
 assert.equal(f.values.board_meta,undefined);
});
test('cutover explicit settings/proof/owner and lock failures fail closed, no accidental old reads or mutations',()=>{
 const {f,proof,transition,read,snapshot}=cutoverFixture();ok(f.claim());
 for(const [k,v] of Object.entries({...Object.fromEntries(['privateStorage','separateStorage','separateKey','legacyIngressClosed','legacyWriterStopped','mutationFenceInstalled','oldDeploymentsFenced','completeTombstones','completeQueues','completeDeviceDrafts','stableIdAware'].map(k=>[k,false])),generation:id(5),owner:'wrong',writerDirectoryDigest:'wrong',legacyRevisionBase:0,queues:{...proof.queues,gasPending:1},externalCheckpoint:{...proof.externalCheckpoint,seq:1},distributorCheckpoint:{...proof.distributorCheckpoint,digest:id(3)},captures:[proof.captures[0]]})){
  f.values[cutoverProof]=JSON.stringify({...proof,[k]:v});err(read(),'journal unavailable');
  err(f.post('history_list',{}, {token}),'cutover read unavailable');
 }
 f.values[cutoverProof]=JSON.stringify(proof);
 f.values.whiteboard_pending_post=JSON.stringify({fileId:'old'});err(read(),'journal unavailable');delete f.values.whiteboard_pending_post;
 f.values.UNIFIED_CUTOVER_REHEARSAL='false';err(read(),'journal unavailable');err(f.post('history_list',{}, {token}),'cutover read unavailable');f.values.UNIFIED_CUTOVER_REHEARSAL='true';
 f.fault.busy=true;err(f.post('history_list',{}, {token}),'busy');delete f.fault.busy;
 f.fault.cutoverSet='before';err(transition('legacy','prepared'),'cutover commit unconfirmed');assert.equal(ok(read()).phase,'legacy');
 f.fault.cutoverSet='after';ok(transition('legacy','prepared'));ok(transition('prepared','fenced'));
 // Rehearsal still allows legacy read-only inspection before activation.
 assert.deepEqual(ok(f.post('history_list',{}, {token})).entries,[]);
 ok(f.post('journal_init',{snapshot}));ok(transition('fenced','active'));
 const raw=f.values[cutoverState];delete f.values[cutoverState];err(f.post('history_list',{}, {token}),'cutover read unavailable');f.values[cutoverState]=raw;
 delete f.values[claimKey];err(f.post('history_list',{}, {token}),'cutover read unavailable');err(read(),'cutover owner required');
 f.values.UNIFIED_JOURNAL_ENV='production';err(read(),'unified forbidden');err(f.post('history_list',{}, {token}),'transport frozen');err(f.post('write_view',{board:board('no')},{token}),'legacy writer fenced');
});
test('cutover activation verifies actual snapshot, fences legacy queued writer and refuses disabled or corrupt authority',()=>{
 const {f,proof,transition,snapshot}=cutoverFixture();ok(f.claim());ok(transition('legacy','prepared'));ok(transition('prepared','fenced'));ok(f.post('journal_init',{snapshot}));
 // Simulated corrupted/truncated proof must not permit projection or activation.
 const old=f.values[pointer];delete f.values[pointer];err(transition('fenced','active'),'journal unavailable');f.values[pointer]=old;
 f.values[cutoverState]=JSON.stringify({...JSON.parse(f.values[cutoverState]),phase:'wrong'});err(transition('fenced','active'),'journal unavailable');
 const g=fixture({values:{UNIFIED_JOURNAL_ENABLED:'false'}});g.fault.beforeLock=()=>{g.values.UNIFIED_CUTOVER_REHEARSAL='true';};err(g.post('write_view',{board:board('queued')},{token}),'legacy writer fenced');assert.equal(g.values.board_meta,undefined);
 const h=cutoverFixture(fixture(),[],[{id:id(99),kind:'legacy',marker:'1'}]);ok(h.f.claim());ok(h.transition('legacy','prepared'));ok(h.transition('prepared','fenced'));ok(h.f.post('journal_init',{snapshot:h.snapshot}));ok(h.transition('fenced','active'));
 const view=ok(h.f.post('read_view',{}, {token}));assert.equal(view.id,null);assert.equal(view.board,null);
 assert.deepEqual(ok(h.f.post('history_list',{knownIds:[id(99)]},{token})).deletedIds,[id(99)]);
});
test('cutover requires settled real genesis, rechecks read authorization under lock',()=>{
 const x=cutoverFixture(fixture(),[fixture().record(1,1100)]);ok(x.f.claim());ok(x.transition('legacy','prepared'));ok(x.transition('prepared','fenced'));ok(x.f.post('journal_init',{snapshot:x.snapshot}));
 err(x.transition('fenced','active'),'journal unavailable');
 const y=cutoverFixture();ok(y.f.claim());ok(y.transition('legacy','prepared'));ok(y.transition('prepared','fenced'));ok(y.f.post('journal_init',{snapshot:y.snapshot}));
 const ptr=JSON.parse(y.f.values[pointer]),file=y.f.file(),old=file.raw,manifest=JSON.parse(old);
 const op=y.f.publish(y.envelope,3,'pending'),result=y.f.context.unifiedModels_().fallback.accept(manifest.ledger,op,0);
 assert.equal(result.ok,true);manifest.ledger=result.state;file.raw=JSON.stringify(manifest);y.f.values[pointer]=JSON.stringify({...ptr,digest:hash(manifest),revision:manifest.ledger.revision});
 err(y.transition('fenced','active'),'journal unavailable');file.raw=old;y.f.values[pointer]=JSON.stringify(ptr);ok(y.transition('fenced','active'));
 y.f.fault.beforeLock=()=>{y.f.values.VIEW_TOKEN='changed-view-token'.repeat(2);};err(y.f.post('read_view',{}, {token}),'forbidden');y.f.values.VIEW_TOKEN=token;delete y.f.fault.beforeLock;
 y.f.fault.beforeLock=()=>{y.f.values.REQUIRE_LOGIN='true';};err(y.f.context.doGet({parameter:{}}),'login required');delete y.f.fault.beforeLock;delete y.f.values.REQUIRE_LOGIN;
 y.f.fault.beforeLock=()=>{y.f.values.MAGIC_TOKEN='';};err(y.f.post('read',{}, {token:y.f.values.MAGIC_TOKEN}),'forbidden');
 delete y.f.fault.beforeLock;y.f.values.MAGIC_TOKEN='old-magic-key'.repeat(3);
 y.f.fault.beforeLock=()=>{delete y.f.values[cutoverProof];delete y.f.values[cutoverState];delete y.f.values.UNIFIED_CUTOVER_REHEARSAL;};err(y.f.post('history_list',{}, {token}),'cutover read unavailable');
});
test('fenced rehearsal accepts only matching chunked genesis; seal advertises distinct mode',()=>{
 const x=cutoverFixture(),u=uploadFixture(x.f,x.snapshot.records);ok(x.f.claim());
 err(u.begin(),'cutover bootstrap requires fenced phase');
 ok(x.transition('legacy','prepared'));ok(x.transition('prepared','fenced'));
 ok(u.begin());for(let i=0;i<u.chunks.length;i++)ok(u.chunk(i));
 assert.equal(x.f.values[pointer],undefined);
 const sealed=ok(u.seal());assert.equal(sealed.mode,'staging-cutover-rehearsal');assert.equal(sealed.confirmed.digest,x.envelope.digest);
 assert.equal(ok(x.transition('fenced','active')).phase,'active');
});

const scope=id(5000),productionKey='synthetic-production-key'.repeat(2),witness=generateKeyPairSync('rsa',{modulusLength:2048}),otherWitness=generateKeyPairSync('rsa',{modulusLength:2048});
const publicJwk=witness.publicKey.export({format:'jwk'}),witnessJwk={e:publicJwk.e,kty:publicJwk.kty,n:publicJwk.n},kid=hash(witnessJwk);
function productionFixture(){
 const expected={scope,generation,owner:ownerId,hostDigest:id(21),writerDirectoryDigest:id(22),proofDigest:id(23),legacyCaptureDigest:id(24),genesisDigest:id(25),legacyRevisionBase:1000,phase:'fenced',checkpoint:{seq:0,digest:id(25)}};
 const f=fixture({jwt:true,values:{TRANSPORT_SCOPE:scope,UNIFIED_JOURNAL_ENV:'production',UNIFIED_PRODUCTION_GATE:'true',UNIFIED_PRODUCTION_SCRIPT_ID:stage,UNIFIED_PRODUCTION_KEY:productionKey,UNIFIED_PRODUCTION_EXPECTED:JSON.stringify(expected),UNIFIED_PRODUCTION_WITNESS_JWK:JSON.stringify(witnessJwk)}});
 const auth={key:productionKey,owner:ownerId},challenge=()=>f.post('journal_production_challenge',{},auth);
 const payload=c=>({version:1,purpose:'cutover-admission',audience:'whiteboard-production',nonce:c.nonce,iat:Date.now(),exp:Date.now()+30000,...expected,
  legacyIngressClosed:true,legacyWriterStopped:true,mutationFenceInstalled:true,oldDeploymentsFenced:true,completeTombstones:true,completeQueues:true,completeDeviceDrafts:true,exclusiveOwner:true,independentHighWater:true,queues:{inFlight:0,legacyOutbox:0,gasPending:0,deviceDrafts:0,unifiedPending:0}});
 const jws=(payload,header={alg:'RS256',typ:'whiteboard-witness+jws',kid},privateKey=witness.privateKey)=>{
  const b64=o=>Buffer.from(JSON.stringify(o)).toString('base64url'),message=b64(header)+'.'+b64(payload);
  return message+'.'+sign('sha256',Buffer.from(message),privateKey).toString('base64url');
 };
 const admit=attestation=>f.post('journal_production_admission',{attestation},auth);
 return {f,expected,challenge,payload,jws,admit,auth};
}
test('authenticated transport mode exact schema, stable scope through token rotation, dormant legacy and isolated stage',()=>{
 const f=fixture({values:{UNIFIED_JOURNAL_ENABLED:'false'}});
 err(f.post('transport_mode',{}, {token}),'transport scope unavailable');err(f.post('transport_mode',{}, {token:'bad'}),'forbidden');
 f.values.TRANSPORT_SCOPE=scope;assert.deepEqual(ok(f.post('transport_mode',{}, {token})),{ok:true,mode:'legacy',generation:null,scope});
 f.values.VIEW_TOKEN='new-view-token'.repeat(3);
 err(f.post('transport_mode',{}, {token}),'forbidden');
 assert.deepEqual(ok(f.post('transport_mode',{}, {token:f.values.VIEW_TOKEN})),{ok:true,mode:'legacy',generation:null,scope});
 f.fault.busy=true;err(f.post('transport_mode',{}, {token:f.values.VIEW_TOKEN}),'busy');
 const g=fixture({values:{TRANSPORT_SCOPE:scope}});assert.deepEqual(ok(g.post('transport_mode',{}, {token})),{ok:true,mode:'frozen',generation:null,scope});
 ok(g.init());assert.deepEqual(ok(g.post('transport_mode',{}, {token})),{ok:true,mode:'unified',generation,scope});
 g.values.UNIFIED_JOURNAL_KEY='short';assert.equal(ok(g.post('transport_mode',{}, {token})).mode,'frozen');
 const h=cutoverFixture(fixture({values:{TRANSPORT_SCOPE:scope}}));ok(h.f.claim());assert.equal(ok(h.f.post('transport_mode',{}, {token})).mode,'frozen');
 ok(h.transition('legacy','prepared'));ok(h.transition('prepared','fenced'));ok(h.f.post('journal_init',{snapshot:h.snapshot}));ok(h.transition('fenced','active'));
 assert.equal(ok(h.f.post('transport_mode',{}, {token})).mode,'unified');
 delete h.f.values[claimKey];assert.equal(ok(h.f.post('transport_mode',{}, {token})).mode,'frozen');
 h.f.values.UNIFIED_CUTOVER_REHEARSAL='false';assert.equal(ok(h.f.post('transport_mode',{}, {token})).mode,'frozen');
});
test('real RSA witness validates only matching fresh production challenge, remains frozen',()=>{
 const {f,expected,challenge,payload,jws,admit,auth}=productionFixture();
 assert.deepEqual(ok(f.post('transport_mode',{}, {token})),{ok:true,mode:'frozen',generation:null,scope});
 err(f.post('write_view',{board:board('unsafe')},{token}),'legacy writer fenced');
 err(f.post('read_view',{}, {token}),'transport frozen');err(f.post('history_list',{}, {token}),'transport frozen');
 err(f.post('fallback_get',{}, {token}),'transport frozen');err(f.post('journal_pending_read',{}, {token}),'unified forbidden');
 err(f.post('journal_production_challenge',{}, {token,owner:ownerId}),'production admission forbidden');
 err(f.post('journal_production_challenge',{owner:otherOwner},auth),'production admission forbidden');
 err(admit('not signed'),'production challenge unavailable');
 const c=ok(challenge());assert.equal(c.activationAllowed,false);assert.match(c.nonce,/^[a-f0-9]{64}$/);
 const good=payload(c);
 for(const altered of [{nonce:id(9)},{purpose:'commit'},{audience:'other'},{version:2},{scope:id(33)},{phase:'active'},{owner:otherOwner},{checkpoint:{seq:1,digest:id(30)}},{legacyWriterStopped:false},{exclusiveOwner:false},{independentHighWater:false},{queues:{...good.queues,deviceDrafts:1}},{extra:true},{iat:Date.now()-100000},{iat:Date.now()+100000,exp:Date.now()+130000},{exp:Date.now()-1},{exp:good.iat+60001}]){
  err(admit(jws({...good,...altered})),'production attestation rejected');
 }
 err(admit(jws(good,{alg:'none',typ:'whiteboard-witness+jws',kid})),'production attestation rejected');
 err(admit(jws(good,{alg:'RS256',typ:'whiteboard-witness+jws',kid:id(8)})),'production attestation rejected');
 err(admit(jws(good,undefined,otherWitness.privateKey)),'production attestation rejected');
 const noncanonical=Buffer.from(JSON.stringify({alg:'RS256',typ:'whiteboard-witness+jws',kid})).toString('base64url')+'.'+Buffer.from(' '+JSON.stringify(good)).toString('base64url');
 err(admit(noncanonical+'.'+sign('sha256',Buffer.from(noncanonical),witness.privateKey).toString('base64url')),'production attestation rejected');
 const proof=ok(admit(jws(good)));assert.deepEqual(proof,{ok:true,verified:true,mode:'frozen',activationAllowed:false,generation,owner:ownerId,checkpoint:expected.checkpoint});
 err(admit(jws(good)),'production challenge unavailable');assert.equal(f.values[pointer],undefined);
 assert.equal(ok(f.post('transport_mode',{}, {token})).mode,'frozen');
});
test('production proof binding, pin, challenge write and config errors cannot open transport',()=>{
 const {f,expected,challenge,payload,jws,admit,auth}=productionFixture();
 f.fault.busy=true;err(challenge(),'busy');delete f.fault.busy;
 f.fault.uuid='bad';err(challenge(),'production admission unavailable');delete f.fault.uuid;
 f.fault.prodSet='before';err(challenge(),'production challenge unconfirmed');delete f.fault.prodSet;
 const c=ok(challenge()),good=payload(c);
 err(admit('x'),'production attestation rejected');err(admit(null),'production attestation rejected');err(admit('x'.repeat(12001)),'production attestation rejected');err(admit('abc.def.ghi'),'production attestation rejected');
 for(const sub of [{...expected,phase:'wrong'},{...expected,legacyRevisionBase:0},{...expected,scope:id(8)},{...expected,generation:id(7)},{...expected,checkpoint:{seq:1,digest:id(9)}}]){
  f.values.UNIFIED_PRODUCTION_EXPECTED=JSON.stringify(sub);err(challenge(),'production admission forbidden');
 }
 f.values.UNIFIED_PRODUCTION_EXPECTED=JSON.stringify({...expected,hostDigest:id(31)});err(admit(jws(good)),'production challenge unavailable');f.values.UNIFIED_PRODUCTION_EXPECTED=JSON.stringify(expected);
 for(const jwk of [{...witnessJwk,kty:'EC'},{...witnessJwk,e:'Aw'},{...witnessJwk,n:'short'},{...witnessJwk,n:'A'.repeat(342)},{...witnessJwk,n:witnessJwk.n.slice(0,-1)+'A'}]){
  f.values.UNIFIED_PRODUCTION_WITNESS_JWK=JSON.stringify(jwk);err(challenge(),'production admission forbidden');
 }
 f.values.UNIFIED_PRODUCTION_WITNESS_JWK=JSON.stringify(witnessJwk);
 f.fault.prodSet='before';err(admit(jws(good)),'production admission unconfirmed');f.fault.prodSet='after';ok(admit(jws(good)));
 f.values.whiteboard_pending_post=JSON.stringify({fileId:'pending'});err(challenge(),'production admission forbidden');delete f.values.whiteboard_pending_post;
 const saved=f.values.UNIFIED_PRODUCTION_KEY;f.values.UNIFIED_PRODUCTION_KEY=token;err(challenge(),'production admission forbidden');f.values.UNIFIED_PRODUCTION_KEY=saved;
 delete f.values.UNIFIED_PRODUCTION_GATE;err(challenge(),'production admission forbidden');assert.equal(ok(f.post('transport_mode',{}, {token})).mode,'frozen');
});

function projectionFixture(f=fixture({jwt:true})){
 const identity={scope,generation,owner:ownerId,hostDigest:id(40),writerDirectoryDigest:id(41),proofDigest:id(42)};
 const genesis=f.model.initialize(f.snapshot()).envelope;
 Object.assign(f.values,{TRANSPORT_SCOPE:scope,UNIFIED_PROJECTION_WITNESS_TEST:'true',UNIFIED_PROJECTION_WITNESS_IDENTITY:JSON.stringify(identity),
  UNIFIED_PROJECTION_WITNESS_JWK:JSON.stringify(witnessJwk),UNIFIED_PROJECTION_WITNESS_GENESIS:genesis.digest});
 const candidate=(head,op)=>{const r=f.model.apply(head,op);assert.equal(r.ok,true);return {op,receipt:r.receipt,digest:r.envelope.digest,envelope:r.envelope};};
 const fields=x=>({op:x.op,receipt:x.receipt,digest:x.digest});
 const challenge=(x,extra={})=>f.post('journal_projection_challenge',{...fields(x),...extra});
 const payload=c=>({version:1,purpose:'projection',audience:'whiteboard-production',nonce:c.nonce,iat:Date.now(),exp:Date.now()+30000,...identity,previous:c.previous,checkpoint:c.checkpoint,opId:c.opId});
 const jws=(value,header={alg:'RS256',typ:'whiteboard-witness+jws',kid},privateKey=witness.privateKey)=>{
  const message=Buffer.from(JSON.stringify(header)).toString('base64url')+'.'+Buffer.from(JSON.stringify(value)).toString('base64url');
  return message+'.'+sign('sha256',Buffer.from(message),privateKey).toString('base64url');
 };
 const project=(x,attestation)=>f.post('journal_project',{...fields(x),attestation});
 const attest=(x)=>jws(payload(ok(challenge(x))));
 return {f,identity,genesis,candidate,fields,challenge,payload,jws,project,attest};
}
test('synthetic witnessed projection requires a fresh independently signed exact accepted CAS row, even for duplicates',()=>{
 const x=projectionFixture(),{f,genesis,challenge,candidate,payload,jws,project,attest}=x;
 const initial=ok(f.init());assert.equal(initial.mode,'staging-synthetic-witnessed');assert.equal(initial.confirmed.digest,genesis.digest);
 assert.equal(ok(f.post('transport_mode',{}, {token})).mode,'unified');
 const op=f.publish(genesis,1,'first'),a=candidate(genesis,op);
 const p=ok(f.post('journal_pending_accept',{op,expectedRevision:0},{token}));assert.equal(p.pending,true);assert.equal(p.confirmed.digest,genesis.digest);
 err(project(a),'projection challenge unavailable');assert.equal(ok(f.post('journal_read')).confirmed.digest,genesis.digest);
 err(f.post('journal_projection_challenge',x.fields(a),{token}),'unified forbidden');
 err(challenge(a,{owner:otherOwner}),'writer claim required');
 err(challenge(a,{digest:id(9)}),'projection receipt mismatch');
 err(challenge(a,{op:{...op,expectedDigest:id(9)}}),'snapshot conflict');
 const c=ok(challenge(a));assert.deepEqual(c.previous,{seq:0,digest:genesis.digest});assert.deepEqual(c.checkpoint,{seq:1,digest:a.digest});assert.equal(c.opId,op.opId);
 const good=payload(c);
 for(const altered of [{nonce:id(7)},{purpose:'commit'},{scope:id(8)},{generation:id(8)},{owner:otherOwner},{hostDigest:id(8)},{previous:{seq:0,digest:id(8)}},{checkpoint:{seq:1,digest:id(8)}},{opId:opId(8)},{extra:true},{exp:Date.now()-1}]){
  err(project(a,jws({...good,...altered})),'projection attestation rejected');
  assert.equal(ok(f.post('journal_read')).confirmed.digest,genesis.digest);
 }
 err(project(a,jws(good,undefined,otherWitness.privateKey)),'projection attestation rejected');
 const signed=jws(good),first=ok(project(a,signed));assert.equal(first.confirmed.digest,a.digest);assert.equal(first.pendingCount,0);
 err(project(a,signed),'projection challenge unavailable');
 const b=candidate(a.envelope,f.publish(a.envelope,2,'second'));
 ok(project(b,attest(b)));
 // Independent projection signer may reattest an older accepted row. A
 // fresh nonce validates the original receipt without advancing head again.
 const duplicate=ok(project(a,attest(a)));assert.equal(duplicate.duplicate,true);assert.equal(duplicate.digest,a.digest);assert.equal(duplicate.confirmed.digest,b.digest);
 assert.equal(ok(f.post('journal_read')).confirmed.state.seq,2);
 err(f.post('journal_release',{expectedSeq:2,expectedDigest:b.digest}),'projection witness release forbidden');
});
test('witnessed projection handles one-use challenge and ambiguous writes without unsafe pointer advance',()=>{
 const x=projectionFixture(),{f,genesis,challenge,candidate,payload,jws,project}=x;ok(f.init());
 const a=candidate(genesis,f.publish(genesis,1,'first')),b=candidate(genesis,f.publish(genesis,2,'competing'));
 f.fault.projectionSet='before';err(challenge(a),'projection challenge unconfirmed');delete f.fault.projectionSet;
 f.fault.uuid='bad';err(challenge(a),'journal unavailable');delete f.fault.uuid;
 f.fault.projectionSet='after';const first=ok(challenge(a));delete f.fault.projectionSet;
 const replaced=ok(challenge(b));err(project(a,jws(payload(first))),'projection challenge unavailable');
 err(project(b,jws(payload(first))),'projection attestation rejected');
 const current=ok(challenge(a)),signed=jws(payload(current)),old=f.values[pointer];
 f.fault.projectionSet='before';err(project(a,signed),'projection challenge consume unconfirmed');assert.equal(f.values[pointer],old);
 f.fault.projectionSet='after';f.fault.set='before';err(project(a,signed),'journal commit unconfirmed');assert.equal(f.values[pointer],old);
 err(project(a,signed),'projection challenge unavailable');
 f.fault.set='after';const fresh=ok(challenge(a)),done=ok(project(a,jws(payload(fresh))));assert.equal(done.confirmed.digest,a.digest);
 err(project(b,jws(payload(replaced))),'snapshot conflict');
 delete f.fault.set;delete f.fault.projectionSet;
 const duplicate=ok(project(a,jws(payload(ok(challenge(a))))));assert.equal(duplicate.duplicate,true);
 assert.equal(duplicate.confirmed.digest,a.digest);
});
test('projection witness gate is synthetic-only, owner/genesis-bound and cannot adopt ordinary stage',()=>{
 const x=projectionFixture(),{f,genesis}=x;
 err(f.post('journal_read'),'projection witness owner required');err(f.claim(otherOwner),'projection witness owner required');
 const original=f.values.UNIFIED_PROJECTION_WITNESS_IDENTITY;
 for(const value of [null,{...x.identity,scope:id(8)},{...x.identity,owner:'bad'},{...x.identity,hostDigest:'bad'},{...x.identity,generation:id(8)}]){
  f.values.UNIFIED_PROJECTION_WITNESS_IDENTITY=JSON.stringify(value);err(f.claim(),'unified forbidden');assert.equal(ok(f.post('transport_mode',{}, {token})).mode,'frozen');
 }
 f.values.UNIFIED_PROJECTION_WITNESS_IDENTITY=original;
 f.values.UNIFIED_PROJECTION_WITNESS_TEST='false';err(f.claim(),'unified forbidden');f.values.UNIFIED_PROJECTION_WITNESS_TEST='true';
 const priorGenesis=f.values.UNIFIED_PROJECTION_WITNESS_GENESIS;f.values.UNIFIED_PROJECTION_WITNESS_GENESIS='invalid';err(f.claim(),'unified forbidden');f.values.UNIFIED_PROJECTION_WITNESS_GENESIS=priorGenesis;
 f.fault.project='some-real-script-id';f.values.UNIFIED_JOURNAL_STAGING_SCRIPT_ID=f.fault.project;err(f.claim(),'unified forbidden');delete f.fault.project;f.values.UNIFIED_JOURNAL_STAGING_SCRIPT_ID=stage;
 f.fault.bindingSet='before';err(f.claim(),'projection witness binding unconfirmed');assert.equal(f.values[claimKey],undefined);
 f.fault.bindingSet='after';ok(f.claim());delete f.fault.bindingSet;
 err(f.post('journal_init',{snapshot:f.snapshot([f.record(1,10)])}),'projection genesis mismatch');
 err(f.post('journal_bootstrap_begin',{expectedDigest:id(9),totalChars:10,totalChunks:1}),'projection genesis mismatch');
 const u=uploadFixture(f);ok(u.begin());ok(u.chunk(0));assert.equal(ok(u.seal()).mode,'staging-synthetic-witnessed');
 f.values.UNIFIED_PROJECTION_WITNESS_IDENTITY=JSON.stringify({...x.identity,proofDigest:id(77)});err(f.post('journal_read'),'unified forbidden');f.values.UNIFIED_PROJECTION_WITNESS_IDENTITY=original;
 const binding=f.values[projectionBinding];delete f.values[projectionBinding];err(f.post('journal_read'),'unified forbidden');f.values[projectionBinding]=binding;
 const g=fixture({jwt:true});ok(g.init());err(g.post('journal_projection_challenge'),'invalid unified action');projectionFixture(g);err(g.post('journal_read'),'unified forbidden');
 assert.equal(f.values[pointer]!==undefined,true);assert.equal(genesis.digest,ok(f.post('journal_read')).confirmed.digest);
});
test('projection witness refuses missing pins and corrupted original predecessor metadata',()=>{
 const x=projectionFixture(),{f,genesis,candidate,challenge,project,attest}=x;
 const savedIdentity=f.values.UNIFIED_PROJECTION_WITNESS_IDENTITY,savedJwk=f.values.UNIFIED_PROJECTION_WITNESS_JWK;
 delete f.values.UNIFIED_PROJECTION_WITNESS_IDENTITY;err(f.claim(),'unified forbidden');f.values.UNIFIED_PROJECTION_WITNESS_IDENTITY=savedIdentity;
 delete f.values.UNIFIED_PROJECTION_WITNESS_JWK;err(f.claim(),'unified forbidden');f.values.UNIFIED_PROJECTION_WITNESS_JWK=savedJwk;
 ok(f.init());const a=candidate(genesis,f.publish(genesis,1,'first'));ok(project(a,attest(a)));
 const b=candidate(a.envelope,f.publish(a.envelope,2,'second'));ok(project(b,attest(b)));
 const file=f.file(),raw=file.raw,ptr=JSON.parse(f.values[pointer]),manifest=JSON.parse(raw);
 manifest.genesisDigest=id(99);file.raw=JSON.stringify(manifest);f.values[pointer]=JSON.stringify({...ptr,digest:hash(manifest)});
 err(f.post('journal_read'),'projection genesis mismatch');assert.equal(ok(f.post('transport_mode',{}, {token})).mode,'frozen');
 manifest.genesisDigest=genesis.digest;manifest.projected[0].digest=id(98);file.raw=JSON.stringify(manifest);f.values[pointer]=JSON.stringify({...ptr,digest:hash(manifest)});
 err(challenge(b),'projection previous mismatch');
 file.raw=raw;f.values[pointer]=JSON.stringify(ptr);assert.equal(ok(f.post('journal_read')).confirmed.digest,b.digest);
});
test('read-only projection probe validates dedicated endpoint before claim without mutating anything',()=>{
 const ordinary=fixture();err(ordinary.post('journal_projection_probe'),'invalid unified action');
 assert.equal(ordinary.values[claimKey],undefined);assert.equal(ordinary.calls.allocated,0);
 const {f,genesis}=projectionFixture(),initial=structuredClone(f.values);
 err(f.post('journal_projection_probe',{}, {token}),'unified forbidden');
 err(f.post('journal_projection_probe',{owner:otherOwner}),'projection witness authority mismatch');
 const expected={ok:true,mode:'staging-synthetic-witnessed',generation,owner:ownerId,genesisDigest:genesis.digest};
 assert.deepEqual(ok(f.post('journal_projection_probe')),expected);
 assert.deepEqual(f.values,initial);assert.equal(f.calls.allocated,0);
 f.folder.getSharingAccess=()=> 'ANYONE';err(f.post('journal_projection_probe'),'journal unavailable');f.folder.getSharingAccess=()=> 'PRIVATE';
 ok(f.init());const snapshot=structuredClone(f.values),allocated=f.calls.allocated;
 assert.deepEqual(ok(f.post('journal_projection_probe')),expected);assert.deepEqual(f.values,snapshot);assert.equal(f.calls.allocated,allocated);
 delete f.values[claimKey];err(f.post('journal_projection_probe'),'projection witness authority mismatch');
 f.values[claimKey]=JSON.stringify({...JSON.parse(snapshot[claimKey]),owner:otherOwner});err(f.post('journal_projection_probe'),'projection witness authority mismatch');
 f.values[claimKey]=snapshot[claimKey];
 // A valid non-genesis head with mismatching historic genesis is refused by
 // the probe just as it would be by projection or mode discovery.
 const x=projectionFixture();ok(x.f.init());const row=x.candidate(x.genesis,x.f.publish(x.genesis,1,'first'));ok(x.project(row,x.attest(row)));
 const file=x.f.file(),old=JSON.parse(file.raw),oldPtr=JSON.parse(x.f.values[pointer]);
 old.genesisDigest=id(99);file.raw=JSON.stringify(old);x.f.values[pointer]=JSON.stringify({...oldPtr,digest:hash(old)});
 err(x.f.post('journal_projection_probe'),'projection witness authority mismatch');
});

test('two-system cutover requires exact scope and both checkpoints, never enables production',()=>{
 const {f,snapshot,envelope,proof}=cutoverFixture(),{externalCheckpoint,...base}=proof,scope=id(8000);
 const two={...base,policy:'two-system-async',scope,gasCheckpoint:externalCheckpoint};
 const set=p=>{f.values[cutoverProof]=JSON.stringify(p);};
 const read=()=>f.post('journal_cutover_read');
 const mode=()=>f.post('transport_mode',{}, {token});
 const transition=(expectedPhase,targetPhase)=>f.post('journal_cutover_transition',{expectedPhase,targetPhase,expectedProofDigest:hash(two)});
 f.values.TRANSPORT_SCOPE=scope;
 for(const broken of [{...two,policy:'other'},{...two,scope:'bad'},{...two,scope:id(5)},{...two,externalCheckpoint},{...two,gasCheckpoint:{...externalCheckpoint,digest:id(5)}}]){
  set(broken);err(f.claim(),'journal unavailable');assert.equal(ok(mode()).mode,'frozen');
 }
 set(two);ok(f.claim());assert.equal(ok(read()).policy,two.policy);assert.equal(ok(read()).scope,scope);assert.equal(Object.hasOwn(ok(read()),'externalCheckpoint'),false);
 ok(transition('legacy','prepared'));ok(transition('prepared','fenced'));ok(f.post('journal_init',{snapshot}));
 assert.equal(ok(mode()).mode,'frozen');ok(transition('fenced','active'));assert.equal(ok(mode()).mode,'unified');
 assert.equal(ok(f.post('journal_read')).confirmed.digest,envelope.digest);
 f.values.UNIFIED_JOURNAL_ENV='production';assert.equal(ok(mode()).mode,'frozen');err(f.post('journal_read'),'unified forbidden');
});

test('production-target configuration in VM is opt-in, exact project/deployment, exclusive policy and frozen until operator phase',()=>{
 const {f,snapshot,envelope,proof}=cutoverFixture(),{externalCheckpoint,...base}=proof,scope=id(8001),scriptId=stage,deploymentId='synthetic-deployment';
 const p={...base,policy:'two-system-async',scope,scriptId,deploymentId,gasCheckpoint:externalCheckpoint};
 delete f.values.UNIFIED_CUTOVER_REHEARSAL;delete f.values.UNIFIED_JOURNAL_STAGING_SCRIPT_ID;
 Object.assign(f.values,{TRANSPORT_SCOPE:scope,UNIFIED_JOURNAL_ENV:'production',UNIFIED_TWO_SYSTEM_PRODUCTION:'true',UNIFIED_TWO_SYSTEM_SCRIPT_ID:scriptId,UNIFIED_TWO_SYSTEM_DEPLOYMENT_ID:deploymentId,[cutoverProof]:JSON.stringify(p)});
 const mode=()=>f.post('transport_mode',{}, {token});const read=()=>f.post('journal_cutover_read');
 const tr=(expectedPhase,targetPhase)=>f.post('journal_cutover_transition',{expectedPhase,targetPhase,expectedProofDigest:hash(p)});
 for(const change of [{UNIFIED_TWO_SYSTEM_PRODUCTION:'false'},{UNIFIED_JOURNAL_ENV:'staging'},{UNIFIED_JOURNAL_ENABLED:'false'},{UNIFIED_PRODUCTION_GATE:'true'},{UNIFIED_PROJECTION_WITNESS_TEST:'true'},{UNIFIED_CUTOVER_REHEARSAL:'true'},{UNIFIED_JOURNAL_STAGING_SCRIPT_ID:'other'},{UNIFIED_TWO_SYSTEM_SCRIPT_ID:'wrong'},{UNIFIED_TWO_SYSTEM_SCRIPT_ID:'wrong-script'},{UNIFIED_TWO_SYSTEM_DEPLOYMENT_ID:'wrong'}]){
  const previous={};for(const k of Object.keys(change))previous[k]=f.values[k];Object.assign(f.values,change);
  assert.equal(ok(mode()).mode,'frozen');err(f.claim(),'unified forbidden');assert.equal(f.post('read_view',{}, {token}).ok,false);
  for(const k of Object.keys(previous))if(previous[k]===undefined)delete f.values[k];else f.values[k]=previous[k];
 }
 f.fault.deploymentUrl='https://script.google.com/macros/s/another/exec';err(f.claim(),'unified forbidden');delete f.fault.deploymentUrl;
 for(const broken of [{...p,scriptId:'wrong-script'},{...p,deploymentId:'wrong-deployment'},{...base,externalCheckpoint}]){f.values[cutoverProof]=JSON.stringify(broken);err(f.claim(),'journal unavailable');}
 f.values[cutoverProof]=JSON.stringify(p);ok(f.claim());const r=ok(read());assert.equal(r.mode,'production-two-system');assert.equal(r.scriptId,scriptId);assert.equal(r.deploymentId,deploymentId);assert.equal(r.activationAllowed,false);
 assert.equal(ok(mode()).mode,'frozen');err(f.post('read_view',{}, {token}),'transport frozen');
 err(f.post('journal_production_challenge'),'production admission forbidden');
 ok(tr('legacy','prepared'));ok(tr('prepared','fenced'));ok(f.post('journal_init',{snapshot}));err(f.post('read_view',{}, {token}),'transport frozen');
 ok(tr('fenced','active'));assert.equal(ok(mode()).mode,'unified');assert.equal(ok(f.post('journal_read')).confirmed.digest,envelope.digest);assert.equal(ok(f.post('journal_read')).mode,'production-two-system');assert.equal(ok(f.post('journal_pending_read',{}, {token})).mode,'unified');
 assert.equal(ok(f.post('read_view',{}, {token})).id,envelope.state.records.at(-1).id);assert.equal(ok(f.post('fallback_get',{}, {token})).pending,null);err(f.post('write_view',{board:f.record(1,10).board},{token}),'legacy writer fenced');
});

test('all retired board mutation shapes reject before touching lock, files or properties in every transport mode',()=>{
 const actions=[undefined,'legacy_raw','write_view','publish_view','history_put','history_update','history_delete','insert_history','history_prepare_edit','history_restore_info','history_restore_live','publish_fallback','fallback_ack'];
 for(const settings of [{UNIFIED_JOURNAL_ENABLED:'false'},{},{UNIFIED_JOURNAL_ENV:'production'}]){
  const f=fixture({values:settings}),before={...f.values},beforeCalls={...f.calls};
  f.fault.beforeLock=()=>assert.fail('retired route should not acquire the lock');
  for(const action of actions)for(const auth of [{token},{key:f.values.BOARD_WRITE_KEY},{key:f.values.MAGIC_TOKEN},{}]){
   err(f.post(action,{board:board('older payload'),rev:'123',id:id(1),postId:opId(1)},auth),'legacy writer fenced');
  }
  assert.deepEqual(f.values,before);assert.deepEqual(f.calls,beforeCalls);assert.equal(f.files.size,0);
 }
});

test('v2 pending/project/read round trip keeps cross-repository canonical digest, v1 record and security gates',()=>{
 const idle=JSON.parse(readFileSync(new URL('./fixtures/faceboard-idle-v2.json',import.meta.url),'utf8'));
 const f=fixture(),v1=f.record(1,1),initial=ok(f.init([v1]));
 const op={...f.publish(initial.confirmed,2,'ignored'),board:idle};
 err(f.post('journal_pending_accept',{op,expectedRevision:initial.revision},{token:'wrong'}),'unified forbidden');
 const queued=ok(f.post('journal_pending_accept',{op,expectedRevision:initial.revision},{token}));
 assert.equal(queued.pending,true);assert.equal(queued.confirmed.state.records.length,1);
 assert.deepEqual(ok(f.post('journal_read')).pending,[op]);
 const {r,response}=f.project(initial.confirmed,op),committed=ok(response);
 assert.deepEqual(committed.confirmed.state.records[0],v1);
 const record=committed.confirmed.state.records.at(-1);
 assert.equal(record.board.schema,2);assert.equal(record.board.objects.length,15);
 assert.equal(record.contentId,'aeeb05072d863f6663a522b940a871b7a87045a3d24e8e61fdde631933ccacdc');
 assert.equal(hash(record.board),record.contentId);
 assert.equal(ok(f.post('journal_read')).confirmed.digest,committed.confirmed.digest);
 assert.equal(ok(f.post('journal_project',{op,receipt:r.receipt,digest:r.envelope.digest})).duplicate,true);
 const prior=f.values[pointer],invalid=structuredClone(idle);
 invalid.objects[3].animation={durationMs:0,keyframes:[]};
 const bad={...f.publish(committed.confirmed,3,'ignored'),board:invalid};
 assert.equal(f.post('journal_pending_accept',{op:bad,expectedRevision:committed.revision},{token}).ok,false);
 assert.equal(f.values[pointer],prior);
});
