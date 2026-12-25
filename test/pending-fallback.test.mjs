import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createJournalModel,latestId} from '../prototype/unified-journal.mjs';
import {createPendingFallback} from '../prototype/pending-fallback.mjs';

const context=vm.createContext({});
new vm.Script(readFileSync(new URL('../Code.js',import.meta.url),'utf8')).runInContext(context);
const normalize=b=>JSON.parse(JSON.stringify(context.validate_(b)));
const journal=createJournalModel(normalize),fallback=createPendingFallback(journal,normalize);
const generation='a'.repeat(64),id=n=>n.toString(16).padStart(64,'0'),opId=n=>'00000000-0000-4000-8000-'+n.toString(16).padStart(12,'0');
const board=text=>({schema:1,demo:true,objects:[{id:'text',type:'text',x:0,y:0,w:100,h:20,text}]});
const hash=b=>createHash('sha256').update(JSON.stringify(b)).digest('hex');
const rec=(n,order)=>{const b=normalize(board('fixture'+n));return {id:id(n),contentId:hash(b),version:1,order,inserted:false,board:b};};
const genesis=(records=[],tombstones=[])=>journal.initialize({generation,records,tombstones,complete:true}).envelope;
const cmd=(head,type,n,number,extra)=>({generation:head.state.generation,opId:opId(number),expectedSeq:head.state.seq,expectedDigest:head.digest,type,id:id(n),...extra});
const publish=(head,n,number,text)=>cmd(head,'publish',n,number,{board:board(text),evictId:null});
const edit=(head,n,number,text,version=1)=>cmd(head,'edit',n,number,{board:board(text),expectedVersion:version});
const del=(head,n,number,version=1)=>cmd(head,'delete',n,number,{expectedVersion:version});
const state=r=>{assert.equal(r.ok,true,JSON.stringify(r));return r.state;};
const env=r=>{assert.equal(r.ok,true,JSON.stringify(r));return r.envelope;};
const error=(r,e)=>assert.deepEqual(r,{ok:false,error:e});
const create=head=>state(fallback.create(head));
const accept=(s,op)=>fallback.accept(s,op,s.revision);
const response=r=>({head:r.envelope,receipt:r.receipt,digest:r.envelope.digest});
function settle(s,head){
 const p=fallback.plan(s,head);assert.equal(p.kind,'send');
 const r=journal.apply(head,p.request),ack=fallback.acknowledge(p.state,p,response(r));
 return {s:state(ack),head:env(r)};
}

test('all three operation types queued during outage with provisional preview, same IDs, exact ordered replay',()=>{
 const a=rec(1,10),initial=genesis([a]),s0=create(initial);
 const p=publish(initial,2,1,'new'),r1=accept(s0,p),s1=state(r1);
 assert.equal(r1.pending,true);assert.equal(r1.display.provisional,true);assert.equal(latestId(r1.display.confirmed),a.id);
 assert.equal(latestId(r1.display.preview),id(2));assert.equal(s1.confirmed.digest,initial.digest);
 const e=edit(r1.display.preview,2,2,'updated'),r2=accept(s1,e),s2=state(r2);
 const d=del(r2.display.preview,2,3,2),r3=accept(s2,d),s3=state(r3);
 assert.equal(latestId(r3.display.preview),a.id);
 assert.equal(r3.display.preview.state.tombstones[0].id,id(2));
 assert.deepEqual(s3.confirmed.state.tombstones,[]);assert.deepEqual(s0.pending,[]);
 // Simulate restart of durable queue, then recover distributor and drain.
 let s=JSON.parse(JSON.stringify(s3)),head=initial;
 for(const op of [p,e,d]){
  assert.deepEqual(s.pending[0],op);({s,head}=settle(s,head));
 }
 assert.equal(s.confirmed.digest,r3.display.preview.digest);
 assert.equal(s.pending.length,0);assert.equal(fallback.preview(s).provisional,false);
 assert.equal(fallback.plan(s,head).kind,'empty');
});
test('lost original response before fallback: authoritative receipt resolves duplicate without new publish',()=>{
 const initial=genesis(),s0=create(initial),op=publish(initial,1,1,'once');
 const accepted=journal.apply(initial,op),head=env(accepted);
 const queued=state(accept(s0,op));
 const r=fallback.plan(queued,head);
 assert.equal(r.kind,'settled');assert.deepEqual(r.receipt,accepted.receipt);
 assert.equal(r.state.pending.length,0);assert.equal(r.state.confirmed.state.records.length,1);
 const retry=accept(r.state,op);assert.equal(retry.pending,false);assert.equal(retry.duplicate,true);
 error(accept(r.state,{...op,board:board('different')}),'operation id conflict');
});
test('pending duplicates are idempotent and cannot change operation payload; queue CAS prevents concurrent loss',()=>{
 const initial=genesis(),s0=create(initial),op=publish(initial,1,1,'once'),s1=state(accept(s0,op));
 const duplicate=fallback.accept(s1,Object.fromEntries(Object.entries(op).reverse()),0);
 assert.equal(duplicate.duplicate,true);assert.equal(duplicate.state.revision,s1.revision);
 error(accept(s1,{...op,board:board('different')}),'operation id conflict');
 error(fallback.accept(s1,publish(initial,2,2,'stale queue'),0),'fallback queue conflict');
 const tiny=createPendingFallback(journal,normalize,{limit:1});
 const q=state(tiny.accept(state(tiny.create(initial)),op,0));
 error(tiny.accept(q,publish(initial,2,2,'full'),q.revision),'fallback queue full');
});
test('GAS lag: unknown base is accepted as pending unverified and resolves when authoritative head arrives',()=>{
 const initial=genesis(),s0=create(initial),head=env(journal.apply(initial,publish(initial,1,1,'already sent')));
 const op=edit(head,1,2,'offline edit'),r=accept(s0,op);
 assert.equal(r.pending,true);assert.equal(r.display.blocked.error,'snapshot conflict');
 assert.equal(r.display.preview.digest,initial.digest);
 const p=fallback.plan(r.state,head);
 assert.equal(p.kind,'send');assert.deepEqual(p.request,op);
 const actual=journal.apply(head,op),done=fallback.acknowledge(p.state,p,response(actual));
 assert.equal(done.ok,true);assert.equal(done.state.confirmed.state.records[0].board.objects[0].text,'offline edit');
});
test('conflicting original request stops dependent drafts without rebasing, skipping or resurrecting',()=>{
 const a=rec(1,10),b=rec(2,20),initial=genesis([a,b]);
 const s0=create(initial),r1=accept(s0,edit(initial,2,1,'offline'));
 const s2=state(accept(r1.state,del(r1.display.preview,2,2,2)));
 const other=env(journal.apply(initial,del(initial,2,8)));
 const p=fallback.plan(s2,other);
 assert.equal(p.kind,'blocked');assert.equal(p.error,'snapshot conflict');
 assert.deepEqual(p.state.pending,s2.pending);
 assert.equal(latestId(p.state.confirmed),a.id);
 assert.equal(p.state.confirmed.state.tombstones[0].id,b.id);
 const r=accept(p.state,edit(other,2,3,'revive'));
 assert.equal(r.pending,true);assert.equal(r.display.blocked.opId,opId(1));
 assert.equal(r.display.preview.state.records.length,1);
 assert.equal(fallback.plan(r.state,other).kind,'blocked');
});
test('capacity and tombstones remain only provisional until exact authorized oldest eviction is committed',()=>{
 const records=Array.from({length:20},(_,i)=>rec(i+1,i+1)),oldest=records[0],dead={id:id(99),kind:'legacy',marker:'1'},initial=genesis(records,[dead]);
 const s0=create(initial),op={...publish(initial,21,1,'new'),evictId:oldest.id};
 const r=accept(s0,op);
 assert.equal(r.display.preview.state.records.length,20);
 assert.equal(r.display.preview.state.tombstones.at(-1).id,oldest.id);
 assert.deepEqual(r.state.confirmed.state.tombstones,[dead]);assert.equal(r.state.confirmed.state.records.length,20);
 const done=settle(r.state,initial);
 assert.equal(done.head.state.tombstones.at(-1).kind,'evicted');
 const bad=accept(done.s,publish(done.head,99,2,'revive'));
 assert.equal(bad.pending,true);assert.equal(bad.display.blocked.error,'id unavailable');
 const full=accept(s0,publish(initial,22,2,'no eviction'));
 assert.equal(full.display.blocked.error,'history capacity');
 assert.deepEqual(full.display.preview.state.records,records);
});
test('delete derives remaining tail and permits empty preview and empty confirmed timeline',()=>{
 const old=rec(1,10),newer=rec(2,20),inserted={...rec(3,30),inserted:true},initial=genesis([old,newer,inserted]);
 const r=accept(create(initial),del(initial,3,1));
 assert.equal(latestId(r.display.preview),newer.id);
 assert.equal(latestId(r.state.confirmed),inserted.id);
 const r2=accept(r.state,del(r.display.preview,2,2));
 const r3=accept(r2.state,del(r2.display.preview,1,3));
 assert.equal(latestId(r3.display.preview),null);
 assert.equal(latestId(r3.state.confirmed),inserted.id);
 let s=JSON.parse(JSON.stringify(r3.state)),head=initial;
 for(let i=0;i<3;i++)({s,head}=settle(s,head));
 assert.equal(latestId(head),null);assert.equal(s.pending.length,0);
 assert.equal(latestId(JSON.parse(JSON.stringify(s)).confirmed),null);
 assert.equal(Object.hasOwn(head.state,'liveId'),false);
 assert.equal(head.state.receipts.some(r=>Object.hasOwn(r,'liveId')),false);
});
test('ambiguous recovery reply keeps queue unchanged; next trusted read proves accepted operation',()=>{
 const initial=genesis(),op=publish(initial,1,1,'once'),s=state(accept(create(initial),op)),p=fallback.plan(s,initial);
 const r=journal.apply(initial,op),head=env(r);
 error(fallback.acknowledge(p.state,p,null),'unconfirmed distributor response');
 error(fallback.acknowledge(p.state,p,{...response(r),digest:id(99)}),'unconfirmed distributor response');
 assert.equal(p.state.pending.length,1);
 assert.equal(fallback.plan(p.state,head).kind,'settled');
 // A concurrent append changes the queue CAS, so stale ack is not applied.
 const appended=state(accept(p.state,edit(head,1,2,'next')));
 error(fallback.acknowledge(appended,p,response(r)),'fallback queue conflict');
 const first=fallback.plan(appended,head);
 assert.equal(first.kind,'settled');assert.equal(first.state.pending.length,1);
 assert.equal(settle(first.state,head).s.pending.length,0);
});
test('authoritative generation and high-water prefix fence reject stale/forked heads',()=>{
 const initial=genesis(),first=env(journal.apply(initial,publish(initial,1,1,'one'))),s=create(first);
 error(fallback.plan(s,initial),'authoritative fence mismatch');
 const wrong=journal.initialize({generation:id(9),records:[],tombstones:[],complete:true}).envelope;
 error(fallback.plan(s,wrong),'authoritative fence mismatch');
 const alternative=env(journal.apply(initial,publish(initial,2,2,'fork')));
 error(fallback.plan(s,alternative),'authoritative fence mismatch');
 const fork=env(journal.apply(alternative,publish(alternative,3,3,'fork2')));
 error(fallback.plan(s,fork),'authoritative fence mismatch');
 const later=env(journal.apply(first,edit(first,1,3,'later')));
 const r=fallback.plan(s,later);assert.equal(r.kind,'empty');assert.equal(r.state.confirmed.digest,later.digest);
});
test('malformed ops, plans and snapshots fail closed without losing pending draft',()=>{
 const initial=genesis(),s=create(initial),op=publish(initial,1,1,'a');
 assert.throws(()=>createPendingFallback(journal,normalize,{limit:0}),/invalid pending limit/);
 error(fallback.create(null),'invalid confirmed snapshot');
 error(fallback.preview(null),'invalid fallback state');
 error(fallback.accept(null,op,0),'invalid fallback state');
 error(fallback.plan(null,initial),'invalid fallback state');
 error(fallback.acknowledge(null,null,null),'invalid fallback state');
 for(const bad of [null,{...op,generation:id(8)},{...op,opId:'bad'},{...op,expectedDigest:'bad'},{...op,type:'insert'},{...op,evictId:'bad'},{...op,board:{demo:false}},{...del(initial,1,3),expectedVersion:0}])error(accept(s,bad),'invalid pending operation');
 const queued=state(accept(s,op)),p=fallback.plan(queued,initial),actual=journal.apply(initial,op);
 error(fallback.acknowledge(p.state,{...p,expectedDigest:id(9)},response(actual)),'invalid reconciliation plan');
 error(fallback.acknowledge(p.state,null,response(actual)),'fallback queue conflict');
 error(fallback.acknowledge(p.state,p,{...response(actual),head:initial}),'unconfirmed distributor response');
 assert.equal(p.state.pending.length,1);
});
test('queue revision exhaustion stops each durable transition; no implicit wrap or write',()=>{
 const initial=genesis(),s=create(initial),op=publish(initial,1,1,'one'),committed=env(journal.apply(initial,op));
 const max=x=>({...x,revision:Number.MAX_SAFE_INTEGER});
 error(accept(max(s),op),'fallback queue conflict');
 error(fallback.plan(max(s),committed),'fallback queue exhausted');
 const queued=state(accept(s,op));
 error(fallback.plan(max(queued),committed),'fallback queue exhausted');
 const other=env(journal.apply(initial,publish(initial,2,2,'other')));
 error(fallback.plan(max(queued),other),'fallback queue exhausted');
 const unknown=state(accept(s,edit(committed,1,3,'later')));
 error(fallback.plan(max(unknown),committed),'fallback queue exhausted');
 const exhausted=max(queued),p=fallback.plan(exhausted,initial);
 assert.equal(p.kind,'send');
 error(fallback.acknowledge(exhausted,p,response(journal.apply(initial,op))),'fallback queue exhausted');
});
test('same sequence with altered canonical contents cannot be acknowledged using original receipt',()=>{
 const initial=genesis(),op=publish(initial,1,1,'a'),s=state(accept(create(initial),op)),p=fallback.plan(s,initial);
 const actual=journal.apply(initial,op),forged=structuredClone(actual.envelope),b=normalize(board('other'));
 forged.state.records[0].board=b;forged.state.records[0].contentId=hash(b);forged.digest=hash(forged.state);
 assert.equal(journal.verify(forged),true);
 error(fallback.acknowledge(p.state,p,{...response(actual),head:forged}),'unconfirmed distributor response');
});
