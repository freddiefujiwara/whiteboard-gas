// Non-deployed synthetic specification. No Properties, Drive, ScriptLock,
// credential or service access; this can never authorize a real transition.
import {latestId} from './unified-journal.mjs';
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
export function createCutoverContract(journal){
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
   const last=s.records.at(-1),rev=String(revN);
   // A pre-unified viewer derives the live URL from the content hash.
   // Do not give it an edited/random stable ID or empty-board state that
   // it cannot faithfully represent. A new reader must opt in explicitly.
   if(x.stableIdAware!==true&&(!last||last.id!==last.contentId))return readFail('stable-id aware reader required');
   if(action==='read_view'&&body.after===rev)return {ok:true,rev,unchanged:true};
   return {ok:true,rev,board:last?structuredClone(last.board):null,id:last?.id??null,contentId:last?.contentId??null,...(action==='read_view'?{serverTime:x.now}:{})};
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
   return {ok:true,entry:{...meta(record),board:structuredClone(record.board)}};
  }
  if(action==='fallback_get')return {ok:true,pending:null};
  return readFail('unsupported legacy read');
 }
 return {dryRun,legacyRead};
}
