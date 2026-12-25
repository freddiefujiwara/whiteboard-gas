import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createJournalModel} from '../prototype/unified-journal.mjs';
import {createCutoverContract} from '../prototype/unified-cutover.mjs';
const id=n=>n.toString(16).padStart(64,'0'),generation=id(9),owner='00000000-0000-4000-8000-000000000001',other='00000000-0000-4000-8000-000000000002';
const opId=n=>'00000000-0000-4000-8000-'+n.toString(16).padStart(12,'0');
const board=text=>({schema:1,demo:true,objects:[{id:'t',type:'text',x:0,y:0,w:100,h:20,color:'#214267',text}]});
const hash=b=>createHash('sha256').update(JSON.stringify(b)).digest('hex');
const journal=createJournalModel(b=>structuredClone(b)),contract=createCutoverContract(journal);
const normalize=text=>board(text);
const record=(text,order,stable=undefined,inserted=false)=>{const b=normalize(text),contentId=hash(b);return {id:stable??contentId,contentId,version:1,order,inserted,board:b};};
const first=record('first',20),second=record('second',30),deleted={id:id(7),kind:'legacy',marker:'1'};
const genesis=journal.initialize({generation,records:[first,second],tombstones:[deleted],complete:true}).envelope;
const empty=journal.initialize({generation,records:[],tombstones:[deleted],complete:true}).envelope;
const checkpoint={generation,owner,seq:0,digest:genesis.digest};
const legacyRevisionBase=1000;
const queues={inFlight:0,legacyOutbox:0,gasPending:0,deviceDrafts:0,unifiedPending:0};
const capture={complete:true,legacyDigest:id(8),canonicalDigest:genesis.digest};
const plan={mode:'synthetic-dry-run',phase:'fenced',generation,expectedOwner:owner,claimedOwner:owner,legacyIngressClosed:true,legacyWriterStopped:true,mutationFenceInstalled:true,queues,privateStorage:true,separateStorage:true,separateKey:true,legacyRevisionBase,confirmed:genesis,captures:[capture,capture],externalCheckpoint:checkpoint,distributorCheckpoint:checkpoint};
const active={mode:'synthetic-dry-run',phase:'active',authorized:true,stableIdAware:true,generation,expectedOwner:owner,claimedOwner:owner,legacyRevisionBase,confirmed:genesis,now:2000};
const dryErr=(x,error)=>assert.deepEqual(contract.dryRun(x),{ok:false,activationAllowed:false,error});
const readErr=(x,body,error)=>assert.deepEqual(contract.legacyRead(x,body),{ok:false,error});
test('exact synthetic cutover proof yields a read-only plan, never an activation authorization',()=>{
 const input=structuredClone(plan),before=structuredClone(input);
 assert.deepEqual(contract.dryRun(input),{ok:true,activationAllowed:false,phase:'fenced',proposedPhase:'active',checkpoint,legacyRevisionBase,latestId:second.id});
 assert.deepEqual(input,before);
 dryErr(undefined,'synthetic dry-run required');dryErr({...plan,mode:'production'},'synthetic dry-run required');
 dryErr({...plan,phase:'unknown'},'invalid phase');
 for(const phase of ['legacy','prepared','active'])dryErr({...plan,phase},'fenced phase required');
 for(const change of [{generation:'bad'},{expectedOwner:'bad'},{claimedOwner:other}])dryErr({...plan,...change},'generation or owner mismatch');
 for(const k of ['legacyIngressClosed','legacyWriterStopped','mutationFenceInstalled'])dryErr({...plan,[k]:false},'legacy writer not fenced');
 dryErr({...plan,legacyIngressClosed:'true'},'legacy writer not fenced');
 for(const k of Object.keys(queues))dryErr({...plan,queues:{...queues,[k]:1}},'unsettled work');
 dryErr({...plan,queues:null},'unsettled work');
 for(const k of ['privateStorage','separateStorage','separateKey'])dryErr({...plan,[k]:false},'isolated storage and key required');
 dryErr({...plan,privateStorage:'true'},'isolated storage and key required');
});
test('cutover refuses partial captures, different migration genesis, bad revision and unanchored owner',()=>{
 for(const change of [{legacyRevisionBase:0},{legacyRevisionBase:1e14},{legacyRevisionBase:29},{confirmed:{...genesis,digest:id(99)}},{generation:id(8)}])dryErr({...plan,...change},'invalid canonical genesis or revision base');
 const newer=journal.apply(genesis,{generation,opId:opId(1),expectedSeq:0,expectedDigest:genesis.digest,type:'delete',id:first.id,expectedVersion:1}).envelope;
 dryErr({...plan,confirmed:newer},'invalid canonical genesis or revision base');
 for(const captures of [null,[capture],[capture,null],[capture,{...capture,complete:false}],[capture,{...capture,legacyDigest:'bad'}],[capture,{...capture,canonicalDigest:id(4)}],[capture,{...capture,legacyDigest:id(4)}]])dryErr({...plan,captures},'complete repeated capture mismatch');
 for(const checkpointBad of [null,{...checkpoint,extra:true},{...checkpoint,generation:id(1)},{...checkpoint,owner:other},{...checkpoint,seq:1},{...checkpoint,digest:id(3)}]){
  dryErr({...plan,externalCheckpoint:checkpointBad},'checkpoint mismatch');dryErr({...plan,distributorCheckpoint:checkpointBad},'checkpoint mismatch');
 }
 const broken=createCutoverContract({verify(){throw Error('invalid');}});
 assert.equal(broken.dryRun(plan).error,'invalid canonical genesis or revision base');
});
test('legacy read projection is synthetic, authorized, authority-bound and revision-safe',()=>{
 const body={action:'read_view'};
 readErr(undefined,body,'synthetic active fixture required');readErr({...active,phase:'fenced'},body,'synthetic active fixture required');readErr({...active,mode:'production'},body,'synthetic active fixture required');
 readErr({...active,authorized:false},body,'forbidden');
 for(const change of [{claimedOwner:other},{legacyRevisionBase:0},{confirmed:null}])readErr({...active,...change},body,'invalid canonical authority or head');
 for(const change of [{legacyRevisionBase:9999999999999},{legacyRevisionBase:29},{now:-1}])readErr({...active,...change},body,'invalid compatibility revision');
 assert.deepEqual(contract.legacyRead(active,body),{ok:true,rev:'1001',board:second.board,id:second.id,contentId:second.contentId,serverTime:2000});
 assert.deepEqual(contract.legacyRead(active,{...body,after:'1001'}),{ok:true,rev:'1001',unchanged:true});
 assert.deepEqual(contract.legacyRead({...active,stableIdAware:false},{action:'read'}),{ok:true,rev:'1001',board:second.board,id:second.id,contentId:second.contentId});
 readErr(active,undefined,'unsupported legacy read');readErr(active,{action:'write_view'},'unsupported legacy read');
});
test('edited or random stable ID needs aware reader; deletion promotes tail, empty is explicit, monotonic rev survives edits',()=>{
 let head=genesis;
 const apply=(type,id,extra,n)=>{head=journal.apply(head,{generation,opId:opId(n),expectedSeq:head.state.seq,expectedDigest:head.digest,type,id,...extra}).envelope;};
 apply('edit',second.id,{expectedVersion:1,board:board('edited')},1);
 const r=contract.legacyRead({...active,confirmed:head},{action:'read_view'});
 assert.equal(r.rev,'1002');assert.equal(r.id,second.id);assert.notEqual(r.contentId,r.id);assert.equal(r.board.objects[0].text,'edited');
 readErr({...active,confirmed:head,stableIdAware:false},{action:'read_view'},'stable-id aware reader required');
 apply('delete',second.id,{expectedVersion:2},2);
 assert.equal(contract.legacyRead({...active,confirmed:head},{action:'read_view'}).id,first.id);
 apply('delete',first.id,{expectedVersion:1},3);
 const last=contract.legacyRead({...active,confirmed:head},{action:'read_view'});assert.equal(last.rev,'1004');assert.equal(last.board,null);assert.equal(last.id,null);assert.equal(last.contentId,null);
 readErr({...active,confirmed:empty,stableIdAware:false},{action:'read'},'stable-id aware reader required');
});
test('legacy history reads confirmed ordered stable IDs, tombstones and no obsolete edit capability or fallback preview',()=>{
 const changed=record('updated',30,id(3),true);
 const confirmed=journal.initialize({generation,records:[first,changed],tombstones:[deleted],complete:true}).envelope;
 const x={...active,confirmed,preview:{records:[record('do not disclose',40)]},pendingCount:1};
 assert.deepEqual(contract.legacyRead(x,{action:'history_list'}),{ok:true,entries:[{id:changed.id,rev:'30',inserted:true,contentId:changed.contentId},{id:first.id,rev:'20'}]});
 assert.deepEqual(contract.legacyRead(x,{action:'history_list',knownIds:[deleted.id,first.id]}).deletedIds,[deleted.id]);
 for(const knownIds of [null,['bad'],Array.from({length:21},()=>first.id)])readErr(x,{action:'history_list',knownIds},'invalid ids');
 const item=contract.legacyRead(x,{action:'history_get',id:changed.id,edit:true});assert.equal(item.entry.id,changed.id);assert.equal(item.entry.contentId,changed.contentId);assert.equal(item.entry.board.objects[0].text,'updated');assert.equal(item.editable,undefined);
 item.entry.board.objects[0].text='local change';assert.equal(confirmed.state.records[1].board.objects[0].text,'updated');
 readErr(x,{action:'history_get',id:'bad'},'invalid id');readErr(x,{action:'history_get',id:deleted.id},'not found');
 assert.deepEqual(contract.legacyRead(x,{action:'fallback_get'}),{ok:true,pending:null});
 assert.equal(contract.legacyRead(x,{action:'read_view'}).board.objects[0].text,'updated');
});

test('edit back to original content still projects edited history metadata; empty genesis derives null',()=>{
 const edited=journal.apply(genesis,{generation,opId:opId(1),expectedSeq:0,expectedDigest:genesis.digest,type:'edit',id:second.id,expectedVersion:1,board:board('changed')}).envelope;
 const back=journal.apply(edited,{generation,opId:opId(2),expectedSeq:1,expectedDigest:edited.digest,type:'edit',id:second.id,expectedVersion:2,board:second.board}).envelope;
 const list=contract.legacyRead({...active,confirmed:back},{action:'history_list'});
 assert.deepEqual(list.entries[0],{id:second.id,rev:'30',contentId:second.id});
 const emptyCheckpoint={generation,owner,seq:0,digest:empty.digest},emptyCapture={...capture,canonicalDigest:empty.digest};
 const ready=contract.dryRun({...plan,confirmed:empty,captures:[emptyCapture,emptyCapture],externalCheckpoint:emptyCheckpoint,distributorCheckpoint:emptyCheckpoint});
 assert.equal(ready.ok,true);assert.equal(ready.latestId,null);assert.equal(ready.activationAllowed,false);
});

test('two-system dry-run uses GAS checkpoint explicitly and remains non-activating',()=>{
 const {externalCheckpoint,...base}=plan;const two={...base,policy:'two-system-async',gasCheckpoint:externalCheckpoint};
 assert.equal(contract.dryRun(two).ok,true);assert.equal(contract.dryRun(two).activationAllowed,false);
 dryErr({...two,policy:'unknown'},'checkpoint mismatch');dryErr({...two,gasCheckpoint:null},'checkpoint mismatch');
 dryErr({...two,distributorCheckpoint:null},'checkpoint mismatch');dryErr({...two,mode:'production'},'synthetic dry-run required');
});
