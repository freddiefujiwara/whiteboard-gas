// Offline specification only: GAS accepts intents, never becomes writer.
// This module is excluded from Apps Script deployment.
const clone=structuredClone;
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const integer=n=>Number.isSafeInteger(n)&&n>=0;
const idOk=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const opOk=s=>typeof s==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(s);
const exact=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
const stable=x=>Array.isArray(x)?x.map(stable):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,stable(x[k])])):x;
const sameOp=(a,b)=>same(stable(a),stable(b));
const fail=error=>({ok:false,error});
const base=['generation','opId','expectedSeq','expectedDigest','type','id'];
const fields={publish:['board','evictId'],edit:['board','expectedVersion'],delete:['expectedVersion']};

export function createPendingFallback(journal,normalize,{limit=100}={}){
 if(!integer(limit)||limit===0)throw Error('invalid pending limit');
 function validOp(op,generation){
  if(!op||op.generation!==generation||!opOk(op.opId)||!idOk(op.id)||!integer(op.expectedSeq)||!idOk(op.expectedDigest)||
     !Object.hasOwn(fields,op.type)||!exact(op,[...base,...fields[op.type]]))return false;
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
