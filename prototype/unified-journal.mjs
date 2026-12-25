// Local-only journal reference model. Not included by .claspignore, not an
// Apps Script handler, never authorized to read/write real storage.
import {createHash} from 'node:crypto';
const LIMIT=20;
const idOk=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const opOk=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
const counter=x=>Number.isSafeInteger(x)&&x>=0;
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const sorted=(a,b)=>b.order-a.order||a.id.localeCompare(b.id);
const fail=error=>({ok:false,error});
const unique=a=>new Set(a).size===a.length;
const keys=(x,expected)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===expected.length&&expected.every(k=>Object.hasOwn(x,k));
// Semantically identical command field ordering does not change its receipt.
// Board content hashes still use exact legacy normalized JSON serialization.
const stable=x=>Array.isArray(x)?x.map(stable):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,stable(x[k])])):x;
const fingerprint=x=>hash(stable(x));
const copy=structuredClone;

// The caller supplies the same canonical validator as legacy GAS validate_.
// The model has no adapter, credential, HTTP, Drive or Properties access.
export function createJournalModel(normalize){
 function boardValid(board,contentId){
  try{return JSON.stringify(normalize(board))===JSON.stringify(board)&&hash(board)===contentId;}catch{return false;}
 }
 function valid(s){
  if(!keys(s,['generation','seq','liveId','records','tombstones','receipts'])||!idOk(s.generation)||!counter(s.seq)||
     !Array.isArray(s.records)||s.records.length>LIMIT||!Array.isArray(s.tombstones)||!Array.isArray(s.receipts))return false;
  if(!s.records.every(r=>keys(r,['id','contentId','version','order','inserted','board'])&&idOk(r.id)&&idOk(r.contentId)&&counter(r.version)&&r.version>0&&counter(r.order)&&r.order>0&&typeof r.inserted==='boolean'&&boardValid(r.board,r.contentId)))return false;
  if(!s.tombstones.every(t=>keys(t,['id','kind','marker'])&&idOk(t.id)&&['legacy','deleted','evicted'].includes(t.kind)&&typeof t.marker==='string'&&t.marker.length>0))return false;
  if(!unique([...s.records,...s.tombstones].map(r=>r.id))||s.records.some((r,i)=>i>0&&sorted(s.records[i-1],r)>0))return false;
  if(s.liveId!==null&&!s.records.some(r=>r.id===s.liveId))return false;
  // Never discard receipts silently. Compact only under a future proved
  // checkpoint/fencing protocol; absent one, stop before storage exhaustion.
  if(s.receipts.length!==s.seq||!unique(s.receipts.map(r=>r?.opId))||
     !s.receipts.every((r,i)=>keys(r,['opId','fingerprint','seq','id','liveId','evictedId'])&&opOk(r.opId)&&idOk(r.fingerprint)&&r.seq===i+1&&idOk(r.id)&&
       (r.liveId===null||idOk(r.liveId))&&(r.evictedId===null||idOk(r.evictedId))))return false;
  return true;
 }
 function seal(s){return {state:copy(s),digest:hash(s)};}
 function verify(envelope){return Boolean(envelope&&idOk(envelope.digest)&&valid(envelope.state)&&hash(envelope.state)===envelope.digest);}
 function initialize({generation,liveId,records,tombstones,complete}={}){
  // Admission requires a separately approved, consistent shadow snapshot.
  // No guessing, sorting, eviction, restoration or live-pointer selection.
  const state={generation,seq:0,liveId,records,tombstones,receipts:[]};
  if(complete!==true||!valid(state))return fail('invalid migration snapshot');
  return {ok:true,envelope:seal(state)};
 }
 function apply(envelope,op){
  if(!verify(envelope))return fail('invalid snapshot');
  const s=envelope.state;
  if(!op||op.generation!==s.generation)return fail('generation mismatch');
  if(!opOk(op.opId)||!counter(op.expectedSeq)||!idOk(op.expectedDigest)||!idOk(op.id))return fail('invalid operation');
  const base=['generation','opId','expectedSeq','expectedDigest','type','id'];
  const fields={publish:['board','evictId'],insert:['board'],edit:['board','expectedVersion'],delete:['expectedVersion']};
  if(!Object.hasOwn(fields,op.type)||!keys(op,[...base,...fields[op.type]]))return fail('invalid operation');
  const prior=s.receipts.find(r=>r.opId===op.opId),fp=fingerprint(op);
  if(prior)return prior.fingerprint===fp?{ok:true,duplicate:true,receipt:copy(prior),envelope:seal(s)}:fail('operation id conflict');
  if(op.expectedSeq!==s.seq||op.expectedDigest!==envelope.digest||s.seq===Number.MAX_SAFE_INTEGER)return fail('snapshot conflict');
  const next=copy(s),record=next.records.find(r=>r.id===op.id);
  let evictedId=null;
  if(op.type==='publish'||op.type==='insert'){
   if(record||next.tombstones.some(t=>t.id===op.id))return fail('id unavailable');
   let board;try{board=normalize(op.board);}catch{return fail('invalid board');}
   const maxOrder=Math.max(0,...next.records.map(r=>r.order));
   if(maxOrder===Number.MAX_SAFE_INTEGER)return fail('order exhausted');
   if(next.records.length===LIMIT){
    const oldest=next.records.at(-1);
    // Only ordinary new publication may evict, and only the exact oldest
    // ID explicitly selected under the same snapshot CAS. Insert/migration
    // never evicts. A future queue adapter also verifies no protected work.
    if(op.type!=='publish'||op.evictId!==oldest.id)return fail('history capacity');
    evictedId=oldest.id;next.records.pop();
    next.tombstones.push({id:evictedId,kind:'evicted',marker:op.opId});
   }else if(op.type==='publish'&&op.evictId!==null)return fail('unexpected eviction');
   next.records.unshift({id:op.id,contentId:hash(board),version:1,order:maxOrder+1,inserted:op.type==='insert',board});
   if(op.type==='publish')next.liveId=op.id;
  }else {
   if(!record)return fail('not found');
   if(!counter(op.expectedVersion)||op.expectedVersion!==record.version)return fail('record conflict');
   if(op.type==='edit'){
    let board;try{board=normalize(op.board);}catch{return fail('invalid board');}
    const contentId=hash(board);
    if(contentId!==record.contentId){
     if(record.version===Number.MAX_SAFE_INTEGER)return fail('version exhausted');
     record.contentId=contentId;record.board=board;record.version++;
    }
   }else{
    if(next.liveId===record.id){
     // Previous arrow: preserve position, exclude new inserted future slides.
     const previous=next.records.slice(next.records.indexOf(record)+1)[0];
     if(!previous)return fail('no previous figure');
     next.liveId=previous.id;
    }
    next.records=next.records.filter(r=>r.id!==record.id);
    next.tombstones.push({id:record.id,kind:'deleted',marker:op.opId});
   }
  }
  next.seq++;
  const receipt={opId:op.opId,fingerprint:fp,seq:next.seq,id:op.id,liveId:next.liveId,evictedId};
  next.receipts.push(receipt);
  if(!valid(next))return fail('invalid next snapshot');
  return {ok:true,duplicate:false,receipt:copy(receipt),envelope:seal(next)};
 }
 return {initialize,verify,apply};
}
