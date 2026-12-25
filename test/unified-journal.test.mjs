import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createJournalModel} from '../prototype/unified-journal.mjs';

// Exact existing GAS validator, without app services. No network/storage.
const context=vm.createContext({});
new vm.Script(readFileSync(new URL('../Code.js',import.meta.url),'utf8'),{filename:new URL('../Code.js',import.meta.url).pathname}).runInContext(context);
const normalize=b=>JSON.parse(JSON.stringify(context.validate_(b)));
const model=createJournalModel(normalize);
const hash=b=>createHash('sha256').update(JSON.stringify(b)).digest('hex');
const board=text=>({schema:1,demo:true,objects:[{id:'text',type:'text',x:0,y:0,w:100,h:20,text}]});
const record=(text,order,extra={})=>{const b=normalize(board(text)),id=hash(b);return {id,contentId:id,version:1,order,inserted:false,board:b,...extra};};
const generation='a'.repeat(64),id=n=>n.toString(16).padStart(64,'0'),opId=n=>'00000000-0000-4000-8000-'+n.toString(16).padStart(12,'0');
const init=(records=[],liveId=null,tombstones=[],extra={})=>model.initialize({generation,records,liveId,tombstones,complete:true,...extra});
const cmd=(env,type,id,n,extra)=>({generation:env.state.generation,opId:opId(n),expectedSeq:env.state.seq,expectedDigest:env.digest,type,id,...extra});
const apply=(env,type,id,n,extra)=>model.apply(env,cmd(env,type,id,n,extra));
const ok=r=>{assert.equal(r.ok,true,JSON.stringify(r));return r.envelope;};
const error=(r,e)=>assert.deepEqual(r,{ok:false,error:e});

test('migration verifies original stable ID, edited content, ordering, future inserts and tombstones without writes',()=>{
 const a=record('original',20),updated={...a,board:normalize(board('edited'))};updated.contentId=hash(updated.board);
 const old=record('older',10),future=record('insert',30,{inserted:true}),tombstone={id:id(9),kind:'legacy',marker:'1'};
 const input={generation,complete:true,records:[future,updated,old],liveId:a.id,tombstones:[tombstone]},before=structuredClone(input);
 const r=model.initialize(input),e=ok(r);
 assert.equal(model.verify(e),true);assert.deepEqual(e.state.records,input.records);assert.equal(e.state.liveId,a.id);
 assert.deepEqual(e.state.tombstones,[tombstone]);assert.deepEqual(input,before);
 // Returned objects do not alias caller's data.
 e.state.records[1].board.objects[0].text='tampered';assert.deepEqual(input,before);assert.equal(model.verify(e),false);
});
test('migration refuses incomplete, full+1, tombstone overlap, missing live, wrong order, invalid IDs/hashes',()=>{
 const a=record('a',20),b=record('b',10);
 for(const [records,liveId,tombstones,extra] of [
  [[a],a.id,[],{complete:false}],[[a],a.id,[],{generation:'bad'}],
  [[a,a],a.id,[],{}],[[b,a],a.id,[],{}],[[a],b.id,[],{}],
  [[a],a.id,[{id:a.id,kind:'legacy',marker:'1'}],{}],
  [[{...a,contentId:id(1)}],a.id,[],{}],
  [[{...a,board:board('a')}],a.id,[],{}],
  [[{...a,board:{demo:false}}],a.id,[],{}],
  [[{...a,id:'bad'}],null,[],{}],
  [[a],a.id,[{id:id(3),kind:'invalid',marker:'1'}],{}],
  [Array.from({length:21},(_,i)=>record('f'+i,100-i)),null,[],{}]
 ])error(init(records,liveId,tombstones,extra),'invalid migration snapshot');
 error(model.initialize(),'invalid migration snapshot');
});
test('publish / edit / delete operate on stable IDs; old URL and order survive current edits',()=>{
 const a=record('one',10),e0=ok(init([a],a.id));
 const e1=ok(apply(e0,'publish',id(2),1,{board:board('two'),evictId:null}));
 const e2=ok(apply(e1,'edit',id(2),2,{board:board('updated'),expectedVersion:1}));
 assert.equal(e2.state.liveId,id(2));assert.equal(e2.state.records[0].version,2);
 assert.equal(e2.state.records[0].order,e1.state.records[0].order);
 assert.equal(e2.state.records[0].id,e1.state.records[0].id);
 const e3=ok(apply(e2,'edit',a.id,3,{board:board('older edit'),expectedVersion:1}));
 assert.equal(e3.state.liveId,id(2));assert.equal(e3.state.records[1].version,2);
 const e4=ok(apply(e3,'delete',id(2),4,{expectedVersion:2}));
 assert.equal(e4.state.liveId,a.id);
 assert.equal(e4.state.records.length,1);
 assert.deepEqual(e4.state.tombstones,[{id:id(2),kind:'deleted',marker:opId(4)}]);
 error(apply(e4,'delete',a.id,5,{expectedVersion:2}),'no previous figure');
 error(apply(e4,'edit',id(2),5,{expectedVersion:2,board:board('old draft')}),'not found');
 error(apply(e4,'publish',id(2),5,{board:board('new'),evictId:null}),'id unavailable');
 // The prior state remains valid/unmodified.
 assert.equal(model.verify(e2),true);assert.equal(e2.state.records.length,2);
});
test('same content can have independent new IDs; idempotence is operation-based',()=>{
 const e0=ok(init()),op=cmd(e0,'publish',id(1),1,{board:board('same'),evictId:null});
 const r=model.apply(e0,op),e1=ok(r);
 const e2=ok(apply(e1,'publish',id(2),2,{board:board('same'),evictId:null}));
 assert.equal(e2.state.records[0].contentId,e2.state.records[1].contentId);
 const replay=model.apply(e2,op);
 assert.equal(replay.duplicate,true);assert.deepEqual(replay.receipt,r.receipt);assert.deepEqual(replay.envelope,e2);
 assert.equal(model.apply(e2,Object.fromEntries(Object.entries(op).reverse())).duplicate,true);
 error(model.apply(e2,{...op,board:board('different')}),'operation id conflict');
 // Same-content edit records the operation without creating a new revision.
 const e3=ok(apply(e2,'edit',id(2),3,{board:board('same'),expectedVersion:1}));
 assert.equal(e3.state.records[0].version,1);assert.equal(e3.state.seq,3);
});
test('CAS conflicts and stale generations fail closed; lost response retries settled operation after restart',()=>{
 const a=record('a',10),e0=ok(init([a],a.id));
 const first=cmd(e0,'edit',a.id,1,{board:board('first'),expectedVersion:1});
 const second=cmd(e0,'edit',a.id,2,{board:board('second'),expectedVersion:1});
 const e1=ok(model.apply(e0,first));
 const restarted=JSON.parse(JSON.stringify(e1));
 assert.equal(model.apply(restarted,first).duplicate,true);
 error(model.apply(restarted,second),'snapshot conflict');
 error(apply(restarted,'edit',a.id,3,{board:board('second'),expectedVersion:1}),'record conflict');
 error(model.apply(restarted,{...first,generation:id(8)}),'generation mismatch');
 error(model.apply(restarted,{...cmd(restarted,'edit',a.id,4,{board:board('second'),expectedVersion:2}),expectedDigest:id(8)}),'snapshot conflict');
 const oldReceipt=apply(restarted,'delete',a.id,5,{expectedVersion:2});error(oldReceipt,'no previous figure');
 const tampered=structuredClone(restarted);tampered.state.seq=0;
 error(model.apply(tampered,first),'invalid snapshot');
 assert.equal(model.verify(null),false);
});
test('20 cap: migration and inserts never evict; normal publish needs exact oldest ID under same CAS',()=>{
 const entries=Array.from({length:20},(_,i)=>record('old'+i,100-i)),oldest=entries.at(-1);
 const e0=ok(init(entries,entries[0].id));
 error(apply(e0,'insert',id(2),1,{board:board('insert')}),'history capacity');
 error(apply(e0,'publish',id(2),1,{board:board('publish'),evictId:null}),'history capacity');
 error(apply(e0,'publish',id(2),1,{board:board('publish'),evictId:entries[0].id}),'history capacity');
 const op=cmd(e0,'publish',id(2),1,{board:board('publish'),evictId:oldest.id}),r=model.apply(e0,op),e1=ok(r);
 assert.equal(e1.state.records.length,20);assert.equal(e1.state.liveId,id(2));assert.equal(r.receipt.evictedId,oldest.id);
 assert.deepEqual(e1.state.records.slice(1),entries.slice(0,19));assert.equal(e1.state.tombstones[0].kind,'evicted');
 assert.equal(model.apply(e1,op).duplicate,true);
 error(apply(e1,'publish',oldest.id,2,{board:board('again'),evictId:entries[18].id}),'id unavailable');
 error(apply(ok(init()),'publish',id(3),1,{board:board('new'),evictId:oldest.id}),'unexpected eviction');
});
test('insert stays in timeline without advancing live; live deletion chooses previous not newer inserts',()=>{
 const older=record('old',10),live=record('live',20),e0=ok(init([live,older],live.id));
 const e1=ok(apply(e0,'insert',id(3),1,{board:board('future')}));
 assert.equal(e1.state.liveId,live.id);assert.equal(e1.state.records[0].inserted,true);
 const e2=ok(apply(e1,'delete',live.id,2,{expectedVersion:1}));
 assert.equal(e2.state.liveId,older.id);assert.deepEqual(e2.state.records.map(r=>r.id),[id(3),older.id]);
 const e3=ok(apply(e2,'delete',id(3),3,{expectedVersion:1}));
 assert.equal(e3.state.liveId,older.id);
});
test('malformed actions, invalid boards, counter exhaustion and absent IDs are rejected',()=>{
 const e0=ok(init()),op=cmd(e0,'publish',id(1),1,{board:board('a'),evictId:null});
 for(const bad of [{...op,opId:'bad'},{...op,id:'bad'},{...op,expectedSeq:-1},{...op,expectedDigest:'bad'},{...op,type:'write_view'},{...op,extra:true}])error(model.apply(e0,bad),'invalid operation');
 error(model.apply(e0,null),'generation mismatch');
 error(model.apply(e0,{...op,board:{demo:false}}),'invalid board');
 const a=record('a',Number.MAX_SAFE_INTEGER),e1=ok(init([a],a.id));
 error(apply(e1,'publish',id(2),1,{board:board('b'),evictId:null}),'order exhausted');
 const e2=ok(init([{...a,version:Number.MAX_SAFE_INTEGER}],a.id));
 error(apply(e2,'edit',a.id,1,{board:board('b'),expectedVersion:Number.MAX_SAFE_INTEGER}),'version exhausted');
 error(apply(e1,'edit',a.id,1,{board:{demo:false},expectedVersion:1}),'invalid board');
 error(apply(e1,'delete',id(2),1,{expectedVersion:1}),'not found');
});
test('equal legacy order uses existing ID tie-break and a bad validator cannot produce an invalid next snapshot',()=>{
 const entries=[record('tie1',10),record('tie2',10)].sort((a,b)=>a.id.localeCompare(b.id));
 assert.equal(init(entries,entries[0].id).ok,true);
 error(init([...entries].reverse(),entries[0].id),'invalid migration snapshot');
 let calls=0;
 const unstable=createJournalModel(b=>({...normalize(b),unexpected:++calls}));
 const start=ok(unstable.initialize({generation,records:[],liveId:null,tombstones:[],complete:true}));
 error(unstable.apply(start,cmd(start,'publish',id(1),1,{board:board('a'),evictId:null})),'invalid next snapshot');
});
