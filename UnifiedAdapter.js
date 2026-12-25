// Opt-in isolated staging adapter. Existing production storage is not migrated.
// New immutable manifests include the full canonical history and pending FIFO.
const UNIFIED_POINTER_='UNIFIED_JOURNAL_POINTER';
const UNIFIED_CLAIM_='UNIFIED_JOURNAL_CLAIM';
const unifiedOwner_=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x);
const UNIFIED_MAX_MANIFEST_=8*1024*1024;
const unifiedId_=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const unifiedCounter_=x=>Number.isSafeInteger(x)&&x>=0;
const unifiedExact_=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.prototype.hasOwnProperty.call(x,k));
const unifiedSame_=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const unifiedError_=error=>json_({ok:false,error});

function unifiedFence_(p){
 return p.getProperty('UNIFIED_JOURNAL_ENABLED')==='true'&&p.getProperty('UNIFIED_JOURNAL_ENV')==='staging'&&
  Boolean(p.getProperty('UNIFIED_JOURNAL_STAGING_SCRIPT_ID'))&&ScriptApp.getScriptId()===p.getProperty('UNIFIED_JOURNAL_STAGING_SCRIPT_ID');
}
const unifiedDeploymentId_=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{8,256}$/.test(x);
function unifiedTwoSystemTarget_(p){
 if(p.getProperty('UNIFIED_TWO_SYSTEM_PRODUCTION')!=='true'||p.getProperty('UNIFIED_JOURNAL_ENV')!=='production'||p.getProperty('UNIFIED_JOURNAL_ENABLED')!=='true'||
    unifiedWitnessProductionConfigured_(p)||unifiedProjectionConfigured_(p)||p.getProperty('UNIFIED_CUTOVER_REHEARSAL')!=null||p.getProperty('UNIFIED_JOURNAL_STAGING_SCRIPT_ID')!=null)return null;
 const scriptId=p.getProperty('UNIFIED_TWO_SYSTEM_SCRIPT_ID'),deploymentId=p.getProperty('UNIFIED_TWO_SYSTEM_DEPLOYMENT_ID');
 if(!unifiedDeploymentId_(scriptId)||!unifiedDeploymentId_(deploymentId)||ScriptApp.getScriptId()!==scriptId||
    ScriptApp.getService().getUrl()!=='https://script.google.com/macros/s/'+deploymentId+'/exec')return null;
 return {scriptId,deploymentId};
}
function unifiedConfig_(p){
 const twoProduction=unifiedTwoSystemConfigured_(p),target=twoProduction?unifiedTwoSystemTarget_(p):null;
 if(twoProduction?!target:unifiedProductionConfigured_(p)||!unifiedFence_(p))return null;
 const generation=p.getProperty('UNIFIED_JOURNAL_GENERATION'),key=p.getProperty('UNIFIED_JOURNAL_KEY'),folderId=p.getProperty('UNIFIED_JOURNAL_FOLDER_ID');
 if(!unifiedId_(generation)||typeof key!=='string'||key.length<32||['VIEW_TOKEN','BOARD_WRITE_KEY','MAGIC_TOKEN','HISTORY_RESTORE_KEY','BOARD_TIMING_KEY'].some(k=>key===p.getProperty(k))||
    !folderId||folderId===p.getProperty(HISTORY_FOLDER_KEY_)||folderId===p.getProperty('BOARD_JSON_FILE_ID'))return null;
 if(target)return {generation,key,folderId,mode:'production-two-system',target};
 const c={generation,key,folderId,mode:unifiedCutoverConfigured_(p)?'staging-cutover-rehearsal':'staging-isolated'};
 if(unifiedProjectionConfigured_(p)){
  const witness=unifiedProjectionConfig_(p,c);
  if(!witness)return null;
  return {...c,mode:'staging-synthetic-witnessed',projectionWitness:witness};
 }
 return c;
}
function unifiedAuth_(p,c,body){
 if(!c||body.generation!==c.generation)return false;
 if(['journal_pending_accept','journal_pending_read'].includes(body.action)){
  const token=p.getProperty('VIEW_TOKEN');
  return typeof token==='string'&&token.length>=32&&body.token===token;
 }
 return typeof body.key==='string'&&body.key===c.key;
}

// Separate generation-scoped authority claim; no time-based expiry. The
// owner is a durable private process identity, not a browser credential.
function unifiedClaimLoad_(p,c){
 const raw=p.getProperty(UNIFIED_CLAIM_);
 if(raw===null||raw===undefined)return null;
 const claim=JSON.parse(raw);
 if(!unifiedExact_(claim,['generation','owner','release'])||claim.generation!==c.generation||
    (claim.owner!==null&&!unifiedOwner_(claim.owner))||
    (claim.release!==null&&(!unifiedExact_(claim.release,['owner','seq','digest'])||!unifiedOwner_(claim.release.owner)||!unifiedCounter_(claim.release.seq)||!unifiedId_(claim.release.digest)))||
    (claim.owner===null&&claim.release===null))throw Error('invalid unified writer claim');
 return claim;
}
function unifiedClaimSave_(p,claim){
 const raw=JSON.stringify(claim);
 try{p.setProperty(UNIFIED_CLAIM_,raw);}catch(_){}
 return p.getProperty(UNIFIED_CLAIM_)===raw;
}
function unifiedClaim_(p,c,body,m,claim){
 if(!unifiedOwner_(body.owner))return unifiedError_('invalid writer owner');
 if(claim?.owner){
  if(claim.owner!==body.owner)return unifiedError_('writer already claimed');
  return json_({ok:true,generation:c.generation,claimedOwner:body.owner,duplicate:true});
 }
 // A missing claim is safe only before any unified journal exists.
 if(!claim&&m)return unifiedError_('writer claim missing');
 // A previous clean release recorded the exact confirmed checkpoint. Pending
 // intents may have arrived later, but no confirmed write may have advanced.
 if(claim&&(!m||claim.release.seq!==m.ledger.confirmed.state.seq||claim.release.digest!==m.ledger.confirmed.digest))return unifiedError_('writer release checkpoint mismatch');
 unifiedFolder_(c);
 const next={generation:c.generation,owner:body.owner,release:claim?.release??null};
 return unifiedClaimSave_(p,next)?json_({ok:true,generation:c.generation,claimedOwner:body.owner,duplicate:false}):unifiedError_('writer claim unconfirmed');
}
function unifiedRelease_(p,c,body,m,claim){
 if(!unifiedOwner_(body.owner)||!unifiedCounter_(body.expectedSeq)||!unifiedId_(body.expectedDigest))return unifiedError_('invalid writer release');
 if(!claim)return unifiedError_('writer claim required');
 const released=claim.release;
 if(claim.owner===null){
  const duplicate=released.owner===body.owner&&released.seq===body.expectedSeq&&released.digest===body.expectedDigest;
  return duplicate?json_({ok:true,generation:c.generation,claimedOwner:null,duplicate:true}):unifiedError_('writer claim required');
 }
 if(claim.owner!==body.owner)return unifiedError_('writer claim required');
 if(!m||m.ledger.pending.length||m.ledger.confirmed.state.seq!==body.expectedSeq||m.ledger.confirmed.digest!==body.expectedDigest)return unifiedError_('writer release not settled');
 const next={generation:c.generation,owner:null,release:{owner:body.owner,seq:body.expectedSeq,digest:body.expectedDigest}};
 return unifiedClaimSave_(p,next)?json_({ok:true,generation:c.generation,claimedOwner:null,duplicate:false}):unifiedError_('writer release unconfirmed');
}

function unifiedModels_(){
 const journal=WhiteboardUnified.createJournalModel(validate_);
 return {journal,fallback:WhiteboardUnified.createPendingFallback(journal,validate_)};
}
function unifiedFolder_(c){
 const f=DriveApp.getFolderById(c.folderId);
 if(!historyPrivate_(f))throw Error('unified folder not private');
 return f;
}
function unifiedParent_(file,folderId){
 const parents=file.getParents();
 while(parents.hasNext())if(parents.next().getId()===folderId)return true;
 return false;
}
function unifiedValid_(m,models,c){
 if(!unifiedExact_(m,['schema','genesisDigest','ledger','projected'])||m.schema!==1||!unifiedId_(m.genesisDigest)||!Array.isArray(m.projected))return false;
 const preview=models.fallback.preview(m.ledger);
 if(!preview.ok||m.ledger.confirmed.state.generation!==c.generation||m.projected.length!==m.ledger.confirmed.state.seq)return false;
 return m.projected.every((r,i)=>unifiedExact_(r,['opId','seq','digest'])&&r.opId===m.ledger.confirmed.state.receipts[i].opId&&r.seq===i+1&&unifiedId_(r.digest))&&
  (m.projected.length?m.projected[m.projected.length-1].digest===m.ledger.confirmed.digest:m.genesisDigest===m.ledger.confirmed.digest);
}
function unifiedLoad_(p,c,models){
 const pointerRaw=p.getProperty(UNIFIED_POINTER_);
 if(pointerRaw===null||pointerRaw===undefined)return null;
 const pointer=JSON.parse(pointerRaw);
 if(!unifiedExact_(pointer,['fileId','name','digest','generation','revision'])||typeof pointer.fileId!=='string'||!pointer.fileId||
    typeof pointer.name!=='string'||!/^unified-journal-[a-f0-9-]{36}\.json$/.test(pointer.name)||!unifiedId_(pointer.digest)||pointer.generation!==c.generation||!unifiedCounter_(pointer.revision))throw Error('invalid unified pointer');
 unifiedFolder_(c);
 const file=DriveApp.getFileById(pointer.fileId);
 if(!historyPrivate_(file)||file.getName()!==pointer.name||!unifiedParent_(file,c.folderId))throw Error('invalid unified file');
 const raw=file.getBlob().getDataAsString('UTF-8');
 if(raw.length>UNIFIED_MAX_MANIFEST_)throw Error('unified manifest too large');
 const m=JSON.parse(raw);
 if(historyId_(m)!==pointer.digest||!unifiedValid_(m,models,c)||m.ledger.revision!==pointer.revision)throw Error('invalid unified manifest');
 return m;
}
// Never trash the old reference or an uncertain candidate. Future reachability
// cleanup is separate. All calls hold the ScriptLock, including readback.
function unifiedSave_(p,c,models,m){
 if(!unifiedValid_(m,models,c))return false;
 const raw=JSON.stringify(m);
 if(raw.length>UNIFIED_MAX_MANIFEST_)return false;
 const folder=unifiedFolder_(c),name='unified-journal-'+Utilities.getUuid()+'.json';
 const file=folder.createFile(name,raw,'application/json');
 if(!historyPrivate_(file)||file.getName()!==name||!unifiedParent_(file,c.folderId)||file.getBlob().getDataAsString('UTF-8')!==raw)return false;
 const pointer=JSON.stringify({fileId:file.getId(),name,digest:historyId_(m),generation:c.generation,revision:m.ledger.revision});
 // An ambiguous error may have committed. Only exact pointer readback proves it.
 try{p.setProperty(UNIFIED_POINTER_,pointer);}catch(_){}
 return p.getProperty(UNIFIED_POINTER_)===pointer;
}
function unifiedDisplay_(m,models){
 const d=models.fallback.preview(m.ledger);
 return {confirmed:d.confirmed,latestId:WhiteboardUnified.latestId(d.confirmed),revision:m.ledger.revision,pendingCount:d.pending,blocked:d.blocked,
  preview:{records:d.preview.state.records,latestId:WhiteboardUnified.latestId(d.preview),expectedSeq:d.preview.state.seq,expectedDigest:d.preview.digest,provisional:d.provisional}};
}
function unifiedRead_(m,models,c,internal,claim,owner){
 const d=unifiedDisplay_(m,models);
 return json_({ok:true,generation:c.generation,authority:'distributor',mode:(!internal&&c.target)?'unified':c.mode,...d,...(internal?{pending:m.ledger.pending,claimed:Boolean(claim?.owner),claimedOwner:claim?.owner&&claim.owner===owner?owner:null}:{})});
}
function unifiedInit_(p,c,models,body,existing,claim){
 const r=models.journal.initialize(body.snapshot);
 if(!r.ok||r.envelope.state.generation!==c.generation)return unifiedError_('invalid bootstrap snapshot');
 if(existing)return existing.genesisDigest===r.envelope.digest?unifiedRead_(existing,models,c,true,claim,body.owner):unifiedError_('journal already initialized');
 const ledger=models.fallback.create(r.envelope).state,m={schema:1,genesisDigest:r.envelope.digest,ledger,projected:[]};
 return unifiedSave_(p,c,models,m)?unifiedRead_(m,models,c,true,claim,body.owner):unifiedError_('journal commit unconfirmed');
}
function unifiedProject_(p,c,models,body,m){
 const r=models.journal.apply(m.ledger.confirmed,body.op);
 if(!r.ok)return unifiedError_(r.error);
 const original=r.duplicate?m.projected[r.receipt.seq-1].digest:r.envelope.digest;
 if(!unifiedSame_(r.receipt,body.receipt)||original!==body.digest)return unifiedError_('projection receipt mismatch');
 const first=m.ledger.pending[0];
 // New projections advance confirmed state. Duplicate projections only
 // settle the exact queued head, never skip blocked dependent operations.
 if(!r.duplicate||first&&first.opId===r.receipt.opId){
  const plan=models.fallback.plan(m.ledger,r.envelope);
  if(!plan.ok)return unifiedError_(plan.error);
  const projected=r.duplicate?m.projected:[...m.projected,{opId:r.receipt.opId,seq:r.receipt.seq,digest:original}];
  const next={...m,ledger:plan.state,projected};
  if(!r.duplicate||next.ledger.revision!==m.ledger.revision){
   if(!unifiedSave_(p,c,models,next))return unifiedError_('journal commit unconfirmed');
   m=next;
  }
 }
 return json_({ok:true,duplicate:r.duplicate,generation:c.generation,receipt:r.receipt,digest:original,
  confirmed:m.ledger.confirmed,revision:m.ledger.revision,pendingCount:m.ledger.pending.length});
}
function unifiedAccept_(p,c,models,body,m){
 const r=models.fallback.accept(m.ledger,body.op,body.expectedRevision);
 if(!r.ok)return unifiedError_(r.error);
 if(!r.duplicate){
  const next={...m,ledger:r.state};
  if(!unifiedSave_(p,c,models,next))return unifiedError_('journal commit unconfirmed');
  m=next;
 }
 return json_({ok:true,generation:c.generation,pending:r.pending,duplicate:r.duplicate,...unifiedDisplay_(m,models),
  ...(r.receipt?{receipt:r.receipt,digest:m.projected[r.receipt.seq-1].digest}:{})});
}
// Durable upload reservation contains only an immutable private index pointer;
// each accepted chunk is immutable, and the canonical pointer is written only at seal.
const UNIFIED_BOOTSTRAP_='UNIFIED_JOURNAL_BOOTSTRAP';
const UNIFIED_CHUNK_MAX_=60000;
const unifiedBootstrapAction_=action=>['journal_bootstrap_begin','journal_bootstrap_chunk','journal_bootstrap_seal'].includes(action);
function unifiedUploadFile_(c,kind,data){
 const name='unified-bootstrap-'+kind+'-'+Utilities.getUuid()+'.json';
 const file=unifiedFolder_(c).createFile(name,data,'application/json');
 if(!historyPrivate_(file)||file.getName()!==name||!unifiedParent_(file,c.folderId)||file.getBlob().getDataAsString('UTF-8')!==data)throw Error('upload file unconfirmed');
 return {fileId:file.getId(),name,digest:historyId_(data)};
}
function unifiedUploadRead_(c,kind,ref){
 if(!unifiedExact_(ref,['fileId','name','digest'])||typeof ref.fileId!=='string'||!ref.fileId||typeof ref.name!=='string'||!new RegExp('^unified-bootstrap-'+kind+'-[a-f0-9-]{36}\\.json$').test(ref.name)||!unifiedId_(ref.digest))throw Error('invalid upload reference');
 unifiedFolder_(c);
 const file=DriveApp.getFileById(ref.fileId);
 if(!historyPrivate_(file)||file.getName()!==ref.name||!unifiedParent_(file,c.folderId))throw Error('invalid upload file');
 const data=file.getBlob().getDataAsString('UTF-8');
 if(historyId_(data)!==ref.digest)throw Error('invalid upload digest');
 return data;
}
function unifiedUploadBounds_(totalChunks,totalChars){
 return Number.isSafeInteger(totalChunks)&&totalChunks>=1&&totalChunks<=256&&Number.isSafeInteger(totalChars)&&totalChars>=totalChunks&&totalChars<=UNIFIED_MAX_MANIFEST_&&totalChars<=totalChunks*UNIFIED_CHUNK_MAX_;
}
function unifiedUploadLoad_(p,c){
 const raw=p.getProperty(UNIFIED_BOOTSTRAP_);
 if(raw===null||raw===undefined)return null;
 const u=JSON.parse(unifiedUploadRead_(c,'index',JSON.parse(raw)));
 if(!unifiedExact_(u,['generation','owner','expectedDigest','totalChunks','totalChars','receivedChars','chunks'])||u.generation!==c.generation||!unifiedOwner_(u.owner)||!unifiedId_(u.expectedDigest)||!unifiedUploadBounds_(u.totalChunks,u.totalChars)||!Array.isArray(u.chunks)||u.chunks.length>u.totalChunks||!unifiedCounter_(u.receivedChars)||u.receivedChars>u.totalChars||u.chunks.reduce((sum,r)=>sum+r.chars,0)!==u.receivedChars||!u.chunks.every(r=>unifiedExact_(r,['ref','chars'])&&Number.isSafeInteger(r.chars)&&r.chars>=1&&r.chars<=UNIFIED_CHUNK_MAX_))throw Error('invalid upload index');
 return u;
}
function unifiedUploadSave_(p,c,u){
 const raw=JSON.stringify(unifiedUploadFile_(c,'index',JSON.stringify(u)));
 try{p.setProperty(UNIFIED_BOOTSTRAP_,raw);}catch(_){}
 return p.getProperty(UNIFIED_BOOTSTRAP_)===raw;
}
function unifiedUploadProgress_(c,u,duplicate,sealed=false){
 return json_({ok:true,generation:c.generation,expectedDigest:u.expectedDigest,nextIndex:sealed?u.totalChunks:u.chunks.length,receivedChars:sealed?u.totalChars:u.receivedChars,duplicate,sealed});
}
function unifiedUpload_(p,c,models,body,m,claim){
 const {action,owner,expectedDigest}=body;
 if(!unifiedId_(expectedDigest))return unifiedError_('invalid bootstrap digest');
 const u=unifiedUploadLoad_(p,c);
 if(action==='journal_bootstrap_begin'){
  const {totalChunks,totalChars}=body;
  if(!unifiedUploadBounds_(totalChunks,totalChars))return unifiedError_('invalid bootstrap size');
  if(u&&(u.owner!==owner||u.expectedDigest!==expectedDigest||u.totalChunks!==totalChunks||u.totalChars!==totalChars))return unifiedError_('bootstrap reservation conflict');
  if(m)return m.genesisDigest===expectedDigest?unifiedUploadProgress_(c,{expectedDigest,totalChunks,totalChars},true,true):unifiedError_('journal already initialized');
  if(u)return unifiedUploadProgress_(c,u,true);
  const next={generation:c.generation,owner,expectedDigest,totalChunks,totalChars,receivedChars:0,chunks:[]};
  return unifiedUploadSave_(p,c,next)?unifiedUploadProgress_(c,next,false):unifiedError_('bootstrap commit unconfirmed');
 }
 if(m)return action==='journal_bootstrap_seal'&&m.genesisDigest===expectedDigest?unifiedRead_(m,models,c,true,claim,owner):unifiedError_('journal already initialized');
 if(!u||u.owner!==owner||u.expectedDigest!==expectedDigest)return unifiedError_('bootstrap reservation conflict');
 if(action==='journal_bootstrap_chunk'){
  const {index,data}=body;
  if(!unifiedCounter_(index)||index>=u.totalChunks||typeof data!=='string'||!data.length||data.length>UNIFIED_CHUNK_MAX_||/[\uD800-\uDBFF]$|^[\uDC00-\uDFFF]/.test(data))return unifiedError_('invalid bootstrap chunk');
  if(index<u.chunks.length)return unifiedUploadRead_(c,'chunk',u.chunks[index].ref)===data?unifiedUploadProgress_(c,u,true):unifiedError_('bootstrap chunk conflict');
  if(index!==u.chunks.length)return unifiedError_('bootstrap chunk out of order');
  const receivedChars=u.receivedChars+data.length,remaining=u.totalChunks-index-1;
  if(receivedChars+remaining>u.totalChars||receivedChars+remaining*UNIFIED_CHUNK_MAX_<u.totalChars)return unifiedError_('invalid bootstrap length');
  const next={...u,receivedChars,chunks:[...u.chunks,{ref:unifiedUploadFile_(c,'chunk',data),chars:data.length}]};
  return unifiedUploadSave_(p,c,next)?unifiedUploadProgress_(c,next,false):unifiedError_('bootstrap commit unconfirmed');
 }
 if(u.chunks.length!==u.totalChunks||u.receivedChars!==u.totalChars)return unifiedError_('bootstrap incomplete');
 const data=u.chunks.map(r=>unifiedUploadRead_(c,'chunk',r.ref)).join('');
 if(data.length!==u.totalChars)return unifiedError_('invalid bootstrap length');
 let snapshot;try{snapshot=JSON.parse(data);}catch(_){return unifiedError_('invalid bootstrap snapshot');}
 const r=models.journal.initialize(snapshot);
 if(!r.ok||r.envelope.state.generation!==c.generation||r.envelope.digest!==expectedDigest)return unifiedError_('invalid bootstrap snapshot');
 return unifiedInit_(p,c,models,{snapshot,owner},null,claim);
}
// Executable isolated-stage cutover rehearsal. Production authorization is
// intentionally impossible here; management proofs are synthetic trusted
// configuration, not evidence that an actual production writer stopped.
const UNIFIED_CUTOVER_STATE_='UNIFIED_CUTOVER_STATE';
const UNIFIED_CUTOVER_ENABLE_='UNIFIED_CUTOVER_REHEARSAL';
const UNIFIED_CUTOVER_PROOF_='UNIFIED_CUTOVER_PROOF';
const unifiedCutoverPhases_=['legacy','prepared','fenced','active'];
const unifiedCutoverFlags_=['privateStorage','separateStorage','separateKey','legacyIngressClosed','legacyWriterStopped','mutationFenceInstalled','oldDeploymentsFenced','completeTombstones','completeQueues','completeDeviceDrafts'];
const unifiedCutoverQueues_=['inFlight','legacyOutbox','gasPending','deviceDrafts','unifiedPending'];
function unifiedCutoverContext_(p,c){
 if(!c||(!c.target&&p.getProperty(UNIFIED_CUTOVER_ENABLE_)!=='true'))throw Error('cutover forbidden');
 const proof=JSON.parse(p.getProperty(UNIFIED_CUTOVER_PROOF_));
 const two=proof?.policy==='two-system-async';
 const checkpointFields=two?['policy','scope','gasCheckpoint',...(c.target?['scriptId','deploymentId']:[])]:['externalCheckpoint'];
 if(!unifiedExact_(proof,['generation','owner','legacyRevisionBase','stableIdAware','writerDirectoryDigest','captures',...checkpointFields,'distributorCheckpoint','queues',...unifiedCutoverFlags_])||
   (c.target&&(!two||proof.scriptId!==c.target.scriptId||proof.deploymentId!==c.target.deploymentId))||
   (two&&(!unifiedId_(proof.scope)||proof.scope!==p.getProperty('TRANSPORT_SCOPE')))||proof.generation!==c.generation||!unifiedOwner_(proof.owner)||!unifiedCounter_(proof.legacyRevisionBase)||proof.legacyRevisionBase<1||proof.legacyRevisionBase>=9999999999999||proof.stableIdAware!==true||!unifiedId_(proof.writerDirectoryDigest)||
   !unifiedCutoverFlags_.every(k=>proof[k]===true)||!unifiedExact_(proof.queues,unifiedCutoverQueues_)||!unifiedCutoverQueues_.every(k=>proof.queues[k]===0))throw Error('cutover proof invalid');
 const head=two?proof.gasCheckpoint:proof.externalCheckpoint;
 if(!unifiedExact_(head,['generation','owner','seq','digest'])||head.generation!==c.generation||head.owner!==proof.owner||head.seq!==0||!unifiedId_(head.digest)||
   !unifiedSame_(head,proof.distributorCheckpoint)||!Array.isArray(proof.captures)||proof.captures.length!==2||
   !proof.captures.every(x=>unifiedExact_(x,['complete','legacyDigest','canonicalDigest'])&&x.complete===true&&unifiedId_(x.legacyDigest)&&x.canonicalDigest===head.digest)||proof.captures[0].legacyDigest!==proof.captures[1].legacyDigest)throw Error('cutover proof invalid');
 const proofDigest=historyId_(proof),raw=p.getProperty(UNIFIED_CUTOVER_STATE_);
 if(raw==null&&p.getProperty(UNIFIED_POINTER_)!=null)throw Error('cutover state missing');
 const state=raw==null?{generation:c.generation,owner:proof.owner,proofDigest,phase:'legacy'}:JSON.parse(raw);
 if(!unifiedExact_(state,['generation','owner','proofDigest','phase'])||state.generation!==c.generation||state.owner!==proof.owner||state.proofDigest!==proofDigest||!unifiedCutoverPhases_.includes(state.phase))throw Error('cutover state invalid');
 unifiedFolder_(c);
 // Actual GAS pending must also be empty, beyond the configured rehearsal proof.
 const oldPending=JSON.parse(p.getProperty(FALLBACK_KEY_)||'null');
 if(oldPending?.fileId)throw Error('legacy pending not drained');
 return {proof,proofDigest,state,genesis:head.digest};
}
function unifiedCutoverHead_(x,c,m,claim,models,genesisOnly=false){
 if(claim?.owner!==x.proof.owner||!m||m.genesisDigest!==x.genesis)throw Error('cutover authority mismatch');
 if(genesisOnly){
  const plan=WhiteboardUnified.createCutoverContract(models.journal).dryRun({...x.proof,mode:'synthetic-dry-run',phase:'fenced',generation:c.generation,expectedOwner:x.proof.owner,claimedOwner:claim.owner,confirmed:m.ledger.confirmed});
  if(!plan.ok||m.ledger.pending.length)throw Error('cutover genesis mismatch');
 }
}
function unifiedCutoverResponse_(c,x,claim){
 const {proof,proofDigest,state}=x;
 return json_({ok:true,mode:c.mode,activationAllowed:false,phase:state.phase,generation:c.generation,expectedOwner:proof.owner,claimedOwner:claim.owner,
  legacyCaptureDigest:proof.captures[0].legacyDigest,genesisDigest:x.genesis,legacyRevisionBase:proof.legacyRevisionBase,writerDirectoryDigest:proof.writerDirectoryDigest,proofDigest,
  ...Object.fromEntries(unifiedCutoverFlags_.map(k=>[k,proof[k]])),queues:proof.queues,...(proof.policy==='two-system-async'?{policy:proof.policy,scope:proof.scope,gasCheckpoint:proof.gasCheckpoint,...(c.target?c.target:{})}:{externalCheckpoint:proof.externalCheckpoint}),distributorCheckpoint:proof.distributorCheckpoint});
}
function unifiedCutoverAction_(p,c,x,body,m,claim,models){
 if(body.owner!==x.proof.owner||claim?.owner!==body.owner)return unifiedError_('cutover owner required');
 if(x.state.phase==='active')unifiedCutoverHead_(x,c,m,claim,models);
 if(body.action==='journal_cutover_read')return unifiedCutoverResponse_(c,x,claim);
 const {expectedPhase,targetPhase,expectedProofDigest}=body;
 if(expectedProofDigest!==x.proofDigest)return unifiedError_('cutover proof conflict');
 const index=unifiedCutoverPhases_.indexOf(expectedPhase);
 if(index<0||index===unifiedCutoverPhases_.length-1||unifiedCutoverPhases_[index+1]!==targetPhase)return unifiedError_('invalid cutover transition');
 // Exact retry is harmless, but no rewind, phase skipping or different proof.
 if(x.state.phase===targetPhase)return unifiedCutoverResponse_(c,x,claim);
 if(x.state.phase!==expectedPhase)return unifiedError_('cutover phase conflict');
 if(targetPhase==='active')unifiedCutoverHead_(x,c,m,claim,models,true);
 const state={...x.state,phase:targetPhase},raw=JSON.stringify(state);
 try{p.setProperty(UNIFIED_CUTOVER_STATE_,raw);}catch(_){}
 return p.getProperty(UNIFIED_CUTOVER_STATE_)===raw?unifiedCutoverResponse_(c,{...x,state},claim):unifiedError_('cutover commit unconfirmed');
}
function unifiedCutoverReadLocked_(p,body,legacy,anonymous=false){
 try{
  // The caller already checked auth, but a queued read must not retain an
  // expired credential across the lock boundary. Anonymous is only doGet.
  if(anonymous){if(p.getProperty('REQUIRE_LOGIN')==='true')return unifiedError_('login required');}
  else{const token=p.getProperty(body.action==='read'?'MAGIC_TOKEN':'VIEW_TOKEN');if(!token||(body.action!=='read'&&token.length<32)||body.token!==token)return unifiedError_('forbidden');}
  const c=unifiedConfig_(p),x=unifiedCutoverContext_(p,c);
  if(x.state.phase!=='active')return c.target?unifiedError_('transport frozen'):legacy();
  const models=unifiedModels_(),m=unifiedLoad_(p,c,models),claim=unifiedClaimLoad_(p,c);
  unifiedCutoverHead_(x,c,m,claim,models);
  const proof=x.proof;
  return json_(WhiteboardUnified.createCutoverContract(models.journal).legacyRead({mode:'synthetic-dry-run',phase:'active',authorized:true,stableIdAware:proof.stableIdAware,generation:c.generation,expectedOwner:proof.owner,claimedOwner:claim.owner,legacyRevisionBase:proof.legacyRevisionBase,confirmed:m.ledger.confirmed,now:Date.now()},body));
 }catch(_){return unifiedError_('cutover read unavailable');}
}
function unifiedCutoverRead_(p,body,legacy,anonymous){
 const lock=LockService.getScriptLock();if(!lock.tryLock(1500))return unifiedError_('busy');
 try{return unifiedCutoverReadLocked_(p,body,legacy,anonymous);}finally{lock.releaseLock();}
}
function unifiedCutoverGate_(p,c,body,m,claim,models){
 const x=unifiedCutoverContext_(p,c),action=body.action,phase=x.state.phase;
 if(action==='journal_cutover_read'||action==='journal_cutover_transition')return unifiedCutoverAction_(p,c,x,body,m,claim,models);
 if(action==='journal_release')return unifiedError_('cutover release forbidden');
 if(action==='journal_claim'&&body.owner!==x.proof.owner)return unifiedError_('cutover owner required');
 if((action==='journal_init'||unifiedBootstrapAction_(action))&&phase!=='fenced')return unifiedError_('cutover bootstrap requires fenced phase');
 if(action==='journal_init'||unifiedBootstrapAction_(action)){
  const digest=action==='journal_init'?models.journal.initialize(body.snapshot).envelope?.digest:body.expectedDigest;
  if(digest!==x.genesis)return unifiedError_('cutover genesis mismatch');
 }
 if(['journal_project','journal_pending_accept','journal_pending_read'].includes(action)&&phase!=='active')return unifiedError_('cutover not active');
 if(phase==='active')unifiedCutoverHead_(x,c,m,claim,models);
 return null;
}
function unifiedJournal_(p,body){
 const c=unifiedConfig_(p);
 if(!unifiedAuth_(p,c,body))return unifiedError_('unified forbidden');
 const lock=LockService.getScriptLock();
 if(!lock.tryLock(1500))return unifiedError_('busy');
 function execute(){
  // Recheck owner-controlled fence, generation and credentials under lock.
  const live=unifiedConfig_(p);
  if(!unifiedSame_(live,c)||!unifiedAuth_(p,live,body))return unifiedError_('unified forbidden');
  const models=unifiedModels_(),m=unifiedLoad_(p,c,models),claim=unifiedClaimLoad_(p,c);
  if(body.action==='journal_projection_probe')return unifiedProjectionProbe_(c,body,m,claim);
  if(c.target||unifiedCutoverConfigured_(p)){const refused=unifiedCutoverGate_(p,c,body,m,claim,models);if(refused)return refused;}
  if(c.projectionWitness){const refused=unifiedProjectionGate_(p,c,body,m,claim,models);if(refused)return unifiedError_(refused);}
  if(body.action==='journal_claim')return unifiedClaim_(p,c,body,m,claim);
  if(body.action==='journal_release')return unifiedRelease_(p,c,body,m,claim);
  if(m&&!claim)return unifiedError_('writer claim missing');
  if((['journal_init','journal_project'].includes(body.action)||unifiedBootstrapAction_(body.action))&&(!unifiedOwner_(body.owner)||claim?.owner!==body.owner))return unifiedError_('writer claim required');
  if(unifiedBootstrapAction_(body.action))return unifiedUpload_(p,c,models,body,m,claim);
  if(body.action==='journal_init'){
   if(!m&&p.getProperty(UNIFIED_BOOTSTRAP_))return unifiedError_('bootstrap in progress');
   return unifiedInit_(p,c,models,body,m,claim);
  }
  if(!m)return unifiedError_('journal not initialized');
  if(body.action==='journal_read'||body.action==='journal_pending_read')return unifiedRead_(m,models,c,body.action==='journal_read',claim,body.owner);
  if(body.action==='journal_projection_challenge'&&c.projectionWitness)return unifiedProjectionChallenge_(p,c,models,body,m,claim);
  if(body.action==='journal_project'){
   if(c.projectionWitness){
    const error=unifiedProjectionVerify_(p,c,models,body,m);
    if(error)return unifiedError_(error);
   }
   return unifiedProject_(p,c,models,body,m);
  }
  if(body.action==='journal_pending_accept')return unifiedAccept_(p,c,models,body,m);
  return unifiedError_('invalid unified action');
 }
 let response;
 try{response=execute();}catch(_){response=unifiedError_('journal unavailable');}
 finally{lock.releaseLock();}
 return response;
}

// Board-viewer role scope is owner provisioned, never derived from a rotating
// token. Existing clients do not call this discovery endpoint.
function transportMode_(p,body){
 const lock=LockService.getScriptLock();
 if(!lock.tryLock(1500))return unifiedError_('busy');
 try{
  const token=p.getProperty('VIEW_TOKEN'),scope=p.getProperty('TRANSPORT_SCOPE');
  if(!token||token.length<32||body.token!==token)return unifiedError_('forbidden');
  if(!unifiedId_(scope))return unifiedError_('transport scope unavailable');
  const result=(mode,generation=null)=>json_({ok:true,mode,generation,scope});
  if(unifiedProductionConfigured_(p)&&!unifiedTwoSystemConfigured_(p))return result('frozen');
  if(!unifiedTwoSystemConfigured_(p)&&!unifiedCutoverConfigured_(p)&&!unifiedProjectionConfigured_(p)&&!unifiedFence_(p))return result('legacy');
  try{
   const c=unifiedConfig_(p);
   if(!c)return result('frozen');
   const models=unifiedModels_(),m=unifiedLoad_(p,c,models),claim=unifiedClaimLoad_(p,c);
   if(c.target||unifiedCutoverConfigured_(p)){
    const x=unifiedCutoverContext_(p,c);
    if(x.state.phase!=='active')return result('frozen');
    unifiedCutoverHead_(x,c,m,claim,models);
   }
   if(!m||!claim?.owner||c.projectionWitness&&(claim.owner!==c.projectionWitness.identity.owner||m.genesisDigest!==c.projectionWitness.genesis))return result('frozen');
   return result('unified',c.generation);
  }catch(_){return result('frozen');}
 }finally{lock.releaseLock();}
}

// Independent production attestation ingress: deliberately no activation.
// It verifies fresh signed evidence, not a caller's boolean assertions.
// The eventual commit witness/rollback fence must be enabled separately.
const PRODUCTION_CHALLENGE_='UNIFIED_PRODUCTION_CHALLENGE';
const productionIdentityKeys_=['scope','generation','owner','hostDigest','writerDirectoryDigest','proofDigest','legacyCaptureDigest','genesisDigest','legacyRevisionBase','phase','checkpoint'];
const productionProofFlags_=['legacyIngressClosed','legacyWriterStopped','mutationFenceInstalled','oldDeploymentsFenced','completeTombstones','completeQueues','completeDeviceDrafts','exclusiveOwner','independentHighWater'];
const productionProofKeys_=['version','purpose','audience','nonce','iat','exp',...productionIdentityKeys_,...productionProofFlags_,'queues'];
const productionMaxAge_=60000;
function productionCheckpoint_(x){
 return unifiedExact_(x,['seq','digest'])&&unifiedCounter_(x.seq)&&unifiedId_(x.digest);
}
function productionExpected_(x,scope){
 return unifiedExact_(x,productionIdentityKeys_)&&x.scope===scope&&unifiedId_(x.scope)&&unifiedId_(x.generation)&&unifiedOwner_(x.owner)&&
  ['hostDigest','writerDirectoryDigest','proofDigest','legacyCaptureDigest','genesisDigest'].every(k=>unifiedId_(x[k]))&&
  unifiedCounter_(x.legacyRevisionBase)&&x.legacyRevisionBase>0&&x.legacyRevisionBase<9999999999999&&['fenced','active'].includes(x.phase)&&productionCheckpoint_(x.checkpoint)&&
  (x.phase!=='fenced'||x.checkpoint.seq===0&&x.checkpoint.digest===x.genesisDigest)&&
  (x.checkpoint.seq!==0||x.checkpoint.digest===x.genesisDigest);
}
function productionWitnessKey_(key){
 if(!unifiedExact_(key,['e','kty','n'])||key.kty!=='RSA'||key.e!=='AQAB'||typeof key.n!=='string'||!/^[A-Za-z0-9_-]+$/.test(key.n)||key.n.length<342||key.n.length>683)return null;
 const bytes=Utilities.base64DecodeWebSafe(key.n);
 if(bytes.length<256||bytes.length>512||(bytes[0]&255)<128||!(bytes[bytes.length-1]&1)||Utilities.base64EncodeWebSafe(bytes).replace(/=+$/,'')!==key.n)return null;
 const jwk={e:key.e,kty:'RSA',n:key.n};
 return {jwk,kid:historyId_(jwk)};
}
function productionConfig_(p){
 if(unifiedTwoSystemConfigured_(p)||p.getProperty('UNIFIED_PRODUCTION_GATE')!=='true'||p.getProperty('UNIFIED_JOURNAL_ENV')!=='production'||p.getProperty('UNIFIED_JOURNAL_ENABLED')!=='true'||
    !p.getProperty('UNIFIED_PRODUCTION_SCRIPT_ID')||p.getProperty('UNIFIED_PRODUCTION_SCRIPT_ID')!==ScriptApp.getScriptId()||unifiedCutoverConfigured_(p))return null;
 const key=p.getProperty('UNIFIED_PRODUCTION_KEY'),scope=p.getProperty('TRANSPORT_SCOPE');
 if(typeof key!=='string'||key.length<32||['VIEW_TOKEN','BOARD_WRITE_KEY','MAGIC_TOKEN','HISTORY_RESTORE_KEY','BOARD_TIMING_KEY','UNIFIED_JOURNAL_KEY'].some(k=>key===p.getProperty(k)))return null;
 const expected=JSON.parse(p.getProperty('UNIFIED_PRODUCTION_EXPECTED')),witness=productionWitnessKey_(JSON.parse(p.getProperty('UNIFIED_PRODUCTION_WITNESS_JWK')));
 if(!productionExpected_(expected,scope)||expected.generation!==p.getProperty('UNIFIED_JOURNAL_GENERATION')||!witness||JSON.parse(p.getProperty(FALLBACK_KEY_)||'null')?.fileId)return null;
 return {key,expected,witness,binding:historyId_({expected,witness,keyDigest:historyId_(key),scriptId:ScriptApp.getScriptId()})};
}
const productionAuthorized_=(c,body)=>Boolean(c&&body.key===c.key&&body.owner===c.expected.owner&&body.generation===c.expected.generation);
function productionChallenge_(p,c){
 const nonce=(Utilities.getUuid()+Utilities.getUuid()).replace(/-/g,'');
 if(!unifiedId_(nonce))throw Error('invalid challenge nonce');
 const issuedAt=Date.now(),challenge={nonce,issuedAt,binding:c.binding,used:false},raw=JSON.stringify(challenge);
 try{p.setProperty(PRODUCTION_CHALLENGE_,raw);}catch(_){}
 return p.getProperty(PRODUCTION_CHALLENGE_)===raw?json_({ok:true,nonce,issuedAt,generation:c.expected.generation,owner:c.expected.owner,activationAllowed:false}):unifiedError_('production challenge unconfirmed');
}
// Both purposes share one canonical signed envelope, pinned-key and
// freshness check. Purpose-specific predicates must match all payload fields.
function witnessAttestation_(witness,challenge,compact,now,purpose,accept){
 try{
  if(typeof compact!=='string'||compact.length>12000)return false;
  const parts=compact.split('.');
  if(parts.length!==3||!parts.every(x=>/^[A-Za-z0-9_-]+$/.test(x)&&Utilities.base64EncodeWebSafe(Utilities.base64DecodeWebSafe(x)).replace(/=+$/,'')===x))return false;
  const headerRaw=WhiteboardJwt.decode(parts[0]),payloadRaw=WhiteboardJwt.decode(parts[1]),header=JSON.parse(headerRaw),payload=JSON.parse(payloadRaw);
  if(JSON.stringify(header)!==headerRaw||JSON.stringify(payload)!==payloadRaw)return false;
  if(!unifiedExact_(header,['alg','typ','kid'])||header.alg!=='RS256'||header.typ!=='whiteboard-witness+jws'||header.kid!==witness.kid)return false;
  if(payload?.version!==1||payload.purpose!==purpose||payload.audience!=='whiteboard-production'||payload.nonce!==challenge.nonce||
   !unifiedCounter_(payload.iat)||!unifiedCounter_(payload.exp)||payload.exp<=now||payload.exp<=payload.iat||payload.exp-payload.iat>productionMaxAge_||payload.iat<challenge.issuedAt-5000||payload.iat>now+5000||!accept(payload))return false;
  return WhiteboardJwt.verify(witness.jwk,parts[0]+'.'+parts[1],parts[2])===true;
 }catch(_){return false;}
}
function productionAttestation_(c,challenge,compact,now){
 return witnessAttestation_(c.witness,challenge,compact,now,'cutover-admission',payload=>
  unifiedExact_(payload,productionProofKeys_)&&productionProofFlags_.every(k=>payload[k]===true)&&unifiedExact_(payload.queues,unifiedCutoverQueues_)&&unifiedCutoverQueues_.every(k=>payload.queues[k]===0)&&
  productionIdentityKeys_.every(k=>k==='checkpoint'?productionCheckpoint_(payload.checkpoint)&&payload.checkpoint.seq===c.expected.checkpoint.seq&&payload.checkpoint.digest===c.expected.checkpoint.digest:payload[k]===c.expected[k]));
}
function productionAdmit_(p,c,body){
 const challenge=JSON.parse(p.getProperty(PRODUCTION_CHALLENGE_)||'null'),now=Date.now();
 if(!unifiedExact_(challenge,['nonce','issuedAt','binding','used'])||!unifiedId_(challenge.nonce)||!unifiedCounter_(challenge.issuedAt)||challenge.issuedAt>now||now-challenge.issuedAt>=productionMaxAge_||challenge.binding!==c.binding||challenge.used!==false)return unifiedError_('production challenge unavailable');
 if(!productionAttestation_(c,challenge,body.attestation,now))return unifiedError_('production attestation rejected');
 const used=JSON.stringify({...challenge,used:true});
 try{p.setProperty(PRODUCTION_CHALLENGE_,used);}catch(_){}
 if(p.getProperty(PRODUCTION_CHALLENGE_)!==used)return unifiedError_('production admission unconfirmed');
 return json_({ok:true,verified:true,mode:'frozen',activationAllowed:false,generation:c.expected.generation,owner:c.expected.owner,checkpoint:c.expected.checkpoint});
}
function unifiedProductionAdmission_(p,body){
 const lock=LockService.getScriptLock();
 if(!lock.tryLock(1500))return unifiedError_('busy');
 let response;
 try{
  const c=productionConfig_(p);
  response=!productionAuthorized_(c,body)?unifiedError_('production admission forbidden'):body.action==='journal_production_challenge'?productionChallenge_(p,c):productionAdmit_(p,c,body);
 }catch(_){response=unifiedError_('production admission unavailable');}
 finally{lock.releaseLock();}
 return response;
}

// Synthetic VM only: this exact fake script ID is not a live GAS project.
// Explicitly configured but malformed witness mode never falls back to ordinary
// staging. Production remains blocked by the separate production gate.
const PROJECTION_CHALLENGE_='UNIFIED_PROJECTION_WITNESS_CHALLENGE';
const PROJECTION_BINDING_='UNIFIED_PROJECTION_WITNESS_BINDING';
const projectionIdentityKeys_=['scope','generation','owner','hostDigest','writerDirectoryDigest','proofDigest'];
const projectionProofKeys_=['version','purpose','audience','nonce','iat','exp',...projectionIdentityKeys_,'previous','checkpoint','opId'];
const unifiedProjectionConfigured_=p=>['UNIFIED_PROJECTION_WITNESS_TEST','UNIFIED_PROJECTION_WITNESS_IDENTITY','UNIFIED_PROJECTION_WITNESS_JWK','UNIFIED_PROJECTION_WITNESS_GENESIS',PROJECTION_CHALLENGE_,PROJECTION_BINDING_].some(k=>p.getProperty(k)!=null);
function unifiedProjectionConfig_(p,c){
 if(p.getProperty('UNIFIED_PROJECTION_WITNESS_TEST')!=='true'||ScriptApp.getScriptId()!=='synthetic-stage'||unifiedCutoverConfigured_(p))return null;
 const identity=JSON.parse(p.getProperty('UNIFIED_PROJECTION_WITNESS_IDENTITY')||'null'),witness=productionWitnessKey_(JSON.parse(p.getProperty('UNIFIED_PROJECTION_WITNESS_JWK')||'null')),genesis=p.getProperty('UNIFIED_PROJECTION_WITNESS_GENESIS');
 if(!unifiedExact_(identity,projectionIdentityKeys_)||!unifiedOwner_(identity.owner)||identity.generation!==c.generation||identity.scope!==p.getProperty('TRANSPORT_SCOPE')||
  !['scope','generation','hostDigest','writerDirectoryDigest','proofDigest'].every(k=>unifiedId_(identity[k]))||!witness||!unifiedId_(genesis))return null;
 const binding=historyId_({identity,witness,genesis,keyDigest:historyId_(c.key),folderId:c.folderId,scriptId:ScriptApp.getScriptId()}),saved=p.getProperty(PROJECTION_BINDING_);
 if(saved==null){
  if([UNIFIED_POINTER_,UNIFIED_CLAIM_,UNIFIED_BOOTSTRAP_,PROJECTION_CHALLENGE_].some(k=>p.getProperty(k)!=null))return null;
 }else if(saved!==binding)return null;
 return {identity,witness,genesis,binding};
}
// Read-only preclaim discovery prevents an accidentally targeted ordinary
// stage from receiving a claim or any initialization mutation.
function unifiedProjectionProbe_(c,body,m,claim){
 const w=c.projectionWitness;
 if(!w)return unifiedError_('invalid unified action');
 if(body.owner!==w.identity.owner||claim&&claim.owner!==w.identity.owner||m&&(!claim||m.genesisDigest!==w.genesis))return unifiedError_('projection witness authority mismatch');
 unifiedFolder_(c);
 return json_({ok:true,mode:'staging-synthetic-witnessed',generation:c.generation,owner:w.identity.owner,genesisDigest:w.genesis});
}
function unifiedProjectionGate_(p,c,body,m,claim,models){
 const w=c.projectionWitness;
 if(body.action==='journal_release')return 'projection witness release forbidden';
 if(body.action==='journal_claim'){
  if(body.owner!==w.identity.owner)return 'projection witness owner required';
  if(p.getProperty(PROJECTION_BINDING_)==null){
   try{p.setProperty(PROJECTION_BINDING_,w.binding);}catch(_){}
   if(p.getProperty(PROJECTION_BINDING_)!==w.binding)return 'projection witness binding unconfirmed';
  }
 }else if(claim?.owner!==w.identity.owner)return 'projection witness owner required';
 if(m&&m.genesisDigest!==w.genesis)return 'projection genesis mismatch';
 if(body.action==='journal_init'||unifiedBootstrapAction_(body.action)){
  const digest=body.action==='journal_init'?models.journal.initialize(body.snapshot).envelope?.digest:body.expectedDigest;
  if(digest!==w.genesis)return 'projection genesis mismatch';
 }
 return null;
}
function unifiedProjectionRow_(models,body,m){
 const r=models.journal.apply(m.ledger.confirmed,body.op);
 if(!r.ok)return {error:r.error};
 const seq=r.receipt.seq,original=r.duplicate?m.projected[seq-1].digest:r.envelope.digest;
 if(!unifiedSame_(r.receipt,body.receipt)||original!==body.digest)return {error:'projection receipt mismatch'};
 const previous={seq:seq-1,digest:seq===1?m.genesisDigest:m.projected[seq-2].digest},checkpoint={seq,digest:original};
 if(body.op.expectedSeq!==previous.seq||body.op.expectedDigest!==previous.digest)return {error:'projection previous mismatch'};
 return {row:{previous,checkpoint,opId:r.receipt.opId}};
}
function unifiedProjectionChallenge_(p,c,models,body,m,claim){
 if(body.owner!==claim.owner)return unifiedError_('writer claim required');
 const result=unifiedProjectionRow_(models,body,m);
 if(result.error)return unifiedError_(result.error);
 const nonce=(Utilities.getUuid()+Utilities.getUuid()).replace(/-/g,'');
 if(!unifiedId_(nonce))throw Error('invalid projection nonce');
 const issuedAt=Date.now(),challenge={nonce,issuedAt,binding:c.projectionWitness.binding,row:result.row,used:false},raw=JSON.stringify(challenge);
 try{p.setProperty(PROJECTION_CHALLENGE_,raw);}catch(_){}
 return p.getProperty(PROJECTION_CHALLENGE_)===raw?json_({ok:true,nonce,issuedAt,...result.row}):unifiedError_('projection challenge unconfirmed');
}
function unifiedProjectionVerify_(p,c,models,body,m){
 const result=unifiedProjectionRow_(models,body,m);
 if(result.error)return result.error;
 const challenge=JSON.parse(p.getProperty(PROJECTION_CHALLENGE_)||'null'),now=Date.now(),w=c.projectionWitness;
 if(!unifiedExact_(challenge,['nonce','issuedAt','binding','row','used'])||!unifiedId_(challenge.nonce)||!unifiedCounter_(challenge.issuedAt)||challenge.issuedAt>now||now-challenge.issuedAt>=productionMaxAge_||challenge.binding!==w.binding||challenge.used!==false||!unifiedSame_(challenge.row,result.row))return 'projection challenge unavailable';
 const sameCheckpoint=(a,b)=>productionCheckpoint_(a)&&a.seq===b.seq&&a.digest===b.digest;
 if(!witnessAttestation_(w.witness,challenge,body.attestation,now,'projection',payload=>
  unifiedExact_(payload,projectionProofKeys_)&&projectionIdentityKeys_.every(k=>payload[k]===w.identity[k])&&
  sameCheckpoint(payload.previous,result.row.previous)&&sameCheckpoint(payload.checkpoint,result.row.checkpoint)&&payload.opId===result.row.opId))return 'projection attestation rejected';
 // Consume before performing pointer CAS, under the same ScriptLock. A lost
 // acknowledgement/crash may require a FRESH signed nonce for the same row;
 // the existing immutable receipt makes a post-commit retry idempotent.
 const used=JSON.stringify({...challenge,used:true});
 try{p.setProperty(PROJECTION_CHALLENGE_,used);}catch(_){}
 return p.getProperty(PROJECTION_CHALLENGE_)===used?null:'projection challenge consume unconfirmed';
}
