// Generated from reviewed prototype sources by scripts/build-unified.mjs. Do not edit.
var WhiteboardUnified=(()=>{
const journal=(()=>{
// Local-only journal reference model. Not included by .claspignore, not an
// Apps Script handler, never authorized to read/write real storage.

const LIMIT=20;
const idOk=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const opOk=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
const counter=x=>Number.isSafeInteger(x)&&x>=0;
const hash=x=>historyId_(x);
// Chronological order; reversing preserves the legacy newest-first tie-break.
const sorted=(a,b)=>a.order-b.order||b.id.localeCompare(a.id);
const latestId=envelope=>envelope.state.records[envelope.state.records.length-1]?.id??null;
const fail=error=>({ok:false,error});
const unique=a=>new Set(a).size===a.length;
const keys=(x,expected)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===expected.length&&expected.every(k=>Object.prototype.hasOwnProperty.call(x,k));
// Semantically identical command field ordering does not change its receipt.
// Board content hashes still use exact legacy normalized JSON serialization.
const stable=x=>Array.isArray(x)?x.map(stable):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,stable(x[k])])):x;
const fingerprint=x=>hash(stable(x));
const copy=x=>JSON.parse(JSON.stringify(x));

// The caller supplies the same canonical validator as legacy GAS validate_.
// The model has no adapter, credential, HTTP, Drive or Properties access.
function createJournalModel(normalize){
 function boardValid(board,contentId){
  try{return JSON.stringify(normalize(board))===JSON.stringify(board)&&hash(board)===contentId;}catch{return false;}
 }
 function valid(s){
  if(!keys(s,['generation','seq','records','tombstones','receipts'])||!idOk(s.generation)||!counter(s.seq)||
     !Array.isArray(s.records)||s.records.length>LIMIT||!Array.isArray(s.tombstones)||!Array.isArray(s.receipts))return false;
  if(!s.records.every(r=>keys(r,['id','contentId','version','order','inserted','board'])&&idOk(r.id)&&idOk(r.contentId)&&counter(r.version)&&r.version>0&&counter(r.order)&&r.order>0&&typeof r.inserted==='boolean'&&boardValid(r.board,r.contentId)))return false;
  if(!s.tombstones.every(t=>keys(t,['id','kind','marker'])&&idOk(t.id)&&['legacy','deleted','evicted'].includes(t.kind)&&typeof t.marker==='string'&&t.marker.length>0))return false;
  if(!unique([...s.records,...s.tombstones].map(r=>r.id))||s.records.some((r,i)=>i>0&&sorted(s.records[i-1],r)>0))return false;
  // Never discard receipts silently. Compact only under a future proved
  // checkpoint/fencing protocol; absent one, stop before storage exhaustion.
  if(s.receipts.length!==s.seq||!unique(s.receipts.map(r=>r?.opId))||
     !s.receipts.every((r,i)=>keys(r,['opId','fingerprint','seq','id','evictedId'])&&opOk(r.opId)&&idOk(r.fingerprint)&&r.seq===i+1&&idOk(r.id)&&
       (r.evictedId===null||idOk(r.evictedId))))return false;
  return true;
 }
 function seal(s){return {state:copy(s),digest:hash(s)};}
 function verify(envelope){return Boolean(keys(envelope,['state','digest'])&&idOk(envelope.digest)&&valid(envelope.state)&&hash(envelope.state)===envelope.digest);}
 function initialize({generation,records,tombstones,complete,...extra}={}){
  // Admission requires a separately approved, consistent shadow snapshot.
  // No guessing, sorting, eviction, restoration or live-pointer selection.
  const state={generation,seq:0,records,tombstones,receipts:[]};
  if(complete!==true||Object.keys(extra).length||!valid(state))return fail('invalid migration snapshot');
  return {ok:true,envelope:seal(state)};
 }
 function apply(envelope,op){
  if(!verify(envelope))return fail('invalid snapshot');
  const s=envelope.state;
  if(!op||op.generation!==s.generation)return fail('generation mismatch');
  if(!opOk(op.opId)||!counter(op.expectedSeq)||!idOk(op.expectedDigest)||!idOk(op.id))return fail('invalid operation');
  const base=['generation','opId','expectedSeq','expectedDigest','type','id'];
  const fields={publish:['board','evictId'],insert:['board'],edit:['board','expectedVersion'],delete:['expectedVersion']};
  if(!Object.prototype.hasOwnProperty.call(fields,op.type)||!keys(op,[...base,...fields[op.type]]))return fail('invalid operation');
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
    const oldest=next.records[0];
    // Only ordinary new publication may evict, and only the exact oldest
    // ID explicitly selected under the same snapshot CAS. Insert/migration
    // never evicts. A future queue adapter also verifies no protected work.
    if(op.type!=='publish'||op.evictId!==oldest.id)return fail('history capacity');
    evictedId=oldest.id;next.records.shift();
    next.tombstones.push({id:evictedId,kind:'evicted',marker:op.opId});
   }else if(op.type==='publish'&&op.evictId!==null)return fail('unexpected eviction');
   next.records.push({id:op.id,contentId:hash(board),version:1,order:maxOrder+1,inserted:op.type==='insert',board});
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
    // No separate pointer to update. Removing any record derives the new
    // latest from the remaining tail, or null if the timeline is empty.
    next.records=next.records.filter(r=>r.id!==record.id);
    next.tombstones.push({id:record.id,kind:'deleted',marker:op.opId});
   }
  }
  next.seq++;
  const receipt={opId:op.opId,fingerprint:fp,seq:next.seq,id:op.id,evictedId};
  next.receipts.push(receipt);
  if(!valid(next))return fail('invalid next snapshot');
  return {ok:true,duplicate:false,receipt:copy(receipt),envelope:seal(next)};
 }
 return {initialize,verify,apply};
}

return {createJournalModel,latestId};
})();
const fallback=(()=>{
// Offline specification only: GAS accepts intents, never becomes writer.
// This module is excluded from Apps Script deployment.
const clone=x=>JSON.parse(JSON.stringify(x));
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const integer=n=>Number.isSafeInteger(n)&&n>=0;
const idOk=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const opOk=s=>typeof s==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(s);
const exact=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.prototype.hasOwnProperty.call(o,k));
const stable=x=>Array.isArray(x)?x.map(stable):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,stable(x[k])])):x;
const sameOp=(a,b)=>same(stable(a),stable(b));
const fail=error=>({ok:false,error});
const base=['generation','opId','expectedSeq','expectedDigest','type','id'];
const fields={publish:['board','evictId'],edit:['board','expectedVersion'],delete:['expectedVersion']};

function createPendingFallback(journal,normalize,{limit=100}={}){
 if(!integer(limit)||limit===0)throw Error('invalid pending limit');
 function validOp(op,generation){
  if(!op||op.generation!==generation||!opOk(op.opId)||!idOk(op.id)||!integer(op.expectedSeq)||!idOk(op.expectedDigest)||
     !Object.prototype.hasOwnProperty.call(fields,op.type)||!exact(op,[...base,...fields[op.type]]))return false;
  if(op.type==='publish'){if(op.evictId!==null&&!idOk(op.evictId))return false;}
  else if(!integer(op.expectedVersion)||op.expectedVersion===0)return false;
  if(op.type!=='delete'){try{normalize(op.board);}catch{return false;}}
  // Do not normalize away request bytes; the exact original request is replayed.
  return true;
 }
 function valid(s){
  return exact(s,['confirmed','revision','pending'])&&journal.verify(s.confirmed)&&integer(s.revision)&&Array.isArray(s.pending)&&s.pending.length<=limit&&
   s.pending.every(op=>validOp(op,s.confirmed.state.generation))&&new Set(s.pending.map(op=>op.opId)).size===s.pending.length;
 }
 function create(confirmed){
  if(!journal.verify(confirmed))return fail('invalid confirmed snapshot');
  return {ok:true,state:{confirmed:clone(confirmed),revision:0,pending:[]}};
 }
 function preview(s){
  if(!valid(s))return fail('invalid fallback state');
  let head=s.confirmed,blocked=null;
  for(const op of s.pending){
   const r=journal.apply(head,op);
   if(!r.ok){blocked={opId:op.opId,error:r.error};break;}
   head=r.envelope;
  }
  // A hypothetical envelope is NEVER an authoritative snapshot nor a receipt.
  return {ok:true,confirmed:clone(s.confirmed),preview:clone(head),pending:s.pending.length,blocked,provisional:s.pending.length>0};
 }
 function accept(s,op,expectedRevision){
  if(!valid(s))return fail('invalid fallback state');
  if(!validOp(op,s.confirmed.state.generation))return fail('invalid pending operation');
  const existing=s.pending.find(x=>x.opId===op.opId);
  if(existing)return sameOp(existing,op)?{ok:true,duplicate:true,pending:true,state:clone(s),display:preview(s)}:fail('operation id conflict');
  // A lost response may already be in the last confirmed projection.
  const settled=s.confirmed.state.receipts.find(r=>r.opId===op.opId);
  if(settled){
   const r=journal.apply(s.confirmed,op);
   return r.ok&&r.duplicate?{ok:true,duplicate:true,pending:false,state:clone(s),receipt:r.receipt}:fail('operation id conflict');
  }
  if(expectedRevision!==s.revision||s.revision===Number.MAX_SAFE_INTEGER)return fail('fallback queue conflict');
  if(s.pending.length>=limit)return fail('fallback queue full');
  // Even an unknown/stale base is retained as a pending draft. It may be a
  // distributor-accepted request with a lost response. Preview stops at it.
  const state={confirmed:clone(s.confirmed),revision:s.revision+1,pending:[...clone(s.pending),clone(op)]};
  return {ok:true,duplicate:false,pending:true,state,display:preview(state)};
 }

 function descendant(old,head){
  if(!journal.verify(head)||head.state.generation!==old.state.generation||head.state.seq<old.state.seq)return false;
  if(head.state.seq===old.state.seq)return head.digest===old.digest;
  // An authenticated distributor snapshot must preserve already known receipts.
  // Future adapter also verifies an externally anchored manifest chain;
  // checksum and receipt prefix alone are NOT authentication.
  return old.state.receipts.every((r,i)=>same(r,head.state.receipts[i]));
 }
 function advance(s,head,remove){
  if(s.revision===Number.MAX_SAFE_INTEGER)return fail('fallback queue exhausted');
  return {ok:true,state:{confirmed:clone(head),revision:s.revision+1,pending:clone(remove?s.pending.slice(1):s.pending)}};
 }
 function plan(s,head){
  if(!valid(s))return fail('invalid fallback state');
  if(!descendant(s.confirmed,head))return fail('authoritative fence mismatch');
  if(!s.pending.length){
   if(head.digest===s.confirmed.digest)return {ok:true,kind:'empty',state:clone(s)};
   const r=advance(s,head,false);return r.ok?{...r,kind:'empty'}:r;
  }
  const op=s.pending[0],r=journal.apply(head,op);
  if(r.ok&&r.duplicate){
   // The actual trusted distributor receipt proves this was already accepted.
   const a=advance(s,head,true);return a.ok?{...a,kind:'settled',receipt:r.receipt}:a;
  }
  if(!r.ok){
   // Never rewrite CAS, auto-rebase or skip a conflicting ID. Keep all drafts.
   const a=head.digest===s.confirmed.digest?{ok:true,state:clone(s)}:advance(s,head,false);
   return a.ok?{...a,kind:'blocked',opId:op.opId,error:r.error}:a;
  }
  // This predicts the result only. The actual writer must durably commit.
  const a=head.digest===s.confirmed.digest?{ok:true,state:clone(s)}:advance(s,head,false);
  return a.ok?{...a,kind:'send',request:clone(op),expectedReceipt:r.receipt,expectedDigest:r.envelope.digest}:a;
 }
 function acknowledge(s,planned,reply){
  if(!valid(s))return fail('invalid fallback state');
  // Recompute the intended transition from the actual state. Even old or
  // modified plan objects cannot mark a queued operation confirmed.
  if(planned?.kind!=='send'||planned.state?.revision!==s.revision||!s.pending.length||!sameOp(planned.request,s.pending[0]))return fail('fallback queue conflict');
  const expected=journal.apply(s.confirmed,s.pending[0]);
  if(!expected.ok||expected.duplicate||!same(planned.expectedReceipt,expected.receipt)||planned.expectedDigest!==expected.envelope.digest)return fail('invalid reconciliation plan');
  if(!reply||!descendant(s.confirmed,reply.head)||reply.digest!==expected.envelope.digest||!same(reply.receipt,expected.receipt)||(reply.head.state.seq===expected.envelope.state.seq&&reply.head.digest!==expected.envelope.digest))return fail('unconfirmed distributor response');
  const actual=journal.apply(reply.head,s.pending[0]);
  if(!actual.ok||!actual.duplicate||!same(actual.receipt,reply.receipt))return fail('unconfirmed distributor response');
  const a=advance(s,reply.head,true);return a.ok?{...a,receipt:actual.receipt}:a;
 }
 return {create,preview,accept,plan,acknowledge};
}

return {createPendingFallback};
})();
const cutover=(()=>{
const clone=x=>JSON.parse(JSON.stringify(x));const {latestId}=journal;
// Non-deployed synthetic specification. No Properties, Drive, ScriptLock,
// credential or service access; this can never authorize a real transition.

const ID=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const OWNER=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x);
const counter=x=>Number.isSafeInteger(x)&&x>=0;
const MAX_REV=9999999999999;
const phases=['legacy','prepared','fenced','active'];
const queues=['inFlight','legacyOutbox','gasPending','deviceDrafts','unifiedPending'];
const dryFail=error=>({ok:false,activationAllowed:false,error});
const readFail=error=>({ok:false,error});
const authority=x=>ID(x.generation)&&OWNER(x.expectedOwner)&&x.claimedOwner===x.expectedOwner;
const baseOK=x=>counter(x.legacyRevisionBase)&&x.legacyRevisionBase>0&&x.legacyRevisionBase<=MAX_REV;
const meta=r=>({id:r.id,rev:String(r.order),...(r.inserted?{inserted:true}:{}),...(r.contentId===r.id&&r.version===1?{}:{contentId:r.contentId})});
const checkpoint=x=>({generation:x.generation,owner:x.expectedOwner,seq:x.confirmed.state.seq,digest:x.confirmed.digest});
function checkpointMatches(x,expected){
 return Boolean(x&&Object.keys(x).length===4&&x.generation===expected.generation&&x.owner===expected.owner&&x.seq===expected.seq&&x.digest===expected.digest);
}
function createCutoverContract(journal){
 function verifiedHead(x){
  try{return journal.verify(x.confirmed)&&x.confirmed.state.generation===x.generation;}
  catch{return false;}
 }
 // An explicit synthetic fenced-phase fixture may demonstrate the shape of
 // a future handover plan. Even a fully matching result is not authorization.
 function dryRun(x){
  if(x?.mode!=='synthetic-dry-run')return dryFail('synthetic dry-run required');
  if(!phases.includes(x.phase))return dryFail('invalid phase');
  if(x.phase!=='fenced')return dryFail('fenced phase required');
  if(!authority(x))return dryFail('generation or owner mismatch');
  if(x.legacyIngressClosed!==true||x.legacyWriterStopped!==true||x.mutationFenceInstalled!==true)return dryFail('legacy writer not fenced');
  if(!queues.every(k=>x.queues?.[k]===0))return dryFail('unsettled work');
  if(x.privateStorage!==true||x.separateStorage!==true||x.separateKey!==true)return dryFail('isolated storage and key required');
  if(!baseOK(x)||!verifiedHead(x)||x.confirmed.state.seq!==0||x.confirmed.state.records.some(r=>r.order>x.legacyRevisionBase))return dryFail('invalid canonical genesis or revision base');
  const captures=x.captures;
  if(!Array.isArray(captures)||captures.length!==2||!captures.every(c=>c?.complete===true&&ID(c.legacyDigest)&&c.canonicalDigest===x.confirmed.digest)||captures[0].legacyDigest!==captures[1].legacyDigest)return dryFail('complete repeated capture mismatch');
  const head=checkpoint(x);
  // Two-system rehearsal compares the GAS and distributor genesis, not a third witness.
  const two=x.policy==='two-system-async';
  if((x.policy!==undefined&&!two)||!checkpointMatches(two?x.gasCheckpoint:x.externalCheckpoint,head)||!checkpointMatches(x.distributorCheckpoint,head))return dryFail('checkpoint mismatch');
  return {ok:true,activationAllowed:false,phase:'fenced',proposedPhase:'active',checkpoint:head,legacyRevisionBase:x.legacyRevisionBase,latestId:latestId(x.confirmed)};
 }
 // Future read adapter's contract only. A caller must first verify actual
 // auth, mode and authority under the lock; these booleans are test fixtures.
 // Never expose a fallback preview, pending op, physical Drive ID or key.
 function legacyRead(x,body){
  if(x?.mode!=='synthetic-dry-run'||x.phase!=='active')return readFail('synthetic active fixture required');
  if(x.authorized!==true)return readFail('forbidden');
  if(!authority(x)||!baseOK(x)||!verifiedHead(x))return readFail('invalid canonical authority or head');
  const {state:s}=x.confirmed,revN=x.legacyRevisionBase+s.seq+1;
  if(!counter(revN)||revN>MAX_REV||s.records.some(r=>r.order>=revN)||!counter(x.now))return readFail('invalid compatibility revision');
  const action=body?.action;
  if(action==='read_view'||action==='read'){
   const last=s.records[s.records.length-1],rev=String(revN);
   // A pre-unified viewer derives the live URL from the content hash.
   // Do not give it an edited/random stable ID or empty-board state that
   // it cannot faithfully represent. A new reader must opt in explicitly.
   if(x.stableIdAware!==true&&(!last||last.id!==last.contentId))return readFail('stable-id aware reader required');
   if(action==='read_view'&&body.after===rev)return {ok:true,rev,unchanged:true};
   return {ok:true,rev,board:last?clone(last.board):null,id:last?.id??null,contentId:last?.contentId??null,...(action==='read_view'?{serverTime:x.now}:{})};
  }
  if(action==='history_list'){
   const entries=[...s.records].reverse().map(meta);
   if(body.knownIds===undefined)return {ok:true,entries};
   if(!Array.isArray(body.knownIds)||body.knownIds.length>20||!body.knownIds.every(ID))return readFail('invalid ids');
   return {ok:true,entries,deletedIds:body.knownIds.filter(id=>s.tombstones.some(t=>t.id===id))};
  }
  if(action==='history_get'){
   if(!ID(body.id))return readFail('invalid id');
   const record=s.records.find(r=>r.id===body.id);
   if(!record)return readFail('not found');
   // Legacy writes remain fenced. Do not advertise the legacy editable
   // capability, even when the old client explicitly asks for it.
   return {ok:true,entry:{...meta(record),board:clone(record.board)}};
  }
  if(action==='fallback_get')return {ok:true,pending:null};
  return readFail('unsupported legacy read');
 }
 return {dryRun,legacyRead};
}

return {createCutoverContract};
})();
return {...journal,...fallback,...cutover};
})();
