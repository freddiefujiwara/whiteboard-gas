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
function unifiedConfig_(p){
 if(!unifiedFence_(p))return null;
 const generation=p.getProperty('UNIFIED_JOURNAL_GENERATION'),key=p.getProperty('UNIFIED_JOURNAL_KEY'),folderId=p.getProperty('UNIFIED_JOURNAL_FOLDER_ID');
 if(!unifiedId_(generation)||typeof key!=='string'||key.length<32||['VIEW_TOKEN','BOARD_WRITE_KEY','MAGIC_TOKEN','HISTORY_RESTORE_KEY','BOARD_TIMING_KEY'].some(k=>key===p.getProperty(k))||
    !folderId||folderId===p.getProperty(HISTORY_FOLDER_KEY_)||folderId===p.getProperty('BOARD_JSON_FILE_ID'))return null;
 return {generation,key,folderId};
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
 return json_({ok:true,generation:c.generation,authority:'distributor',mode:'staging-isolated',...d,...(internal?{pending:m.ledger.pending,claimed:Boolean(claim?.owner),claimedOwner:claim?.owner&&claim.owner===owner?owner:null}:{})});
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
  if(body.action==='journal_project')return unifiedProject_(p,c,models,body,m);
  if(body.action==='journal_pending_accept')return unifiedAccept_(p,c,models,body,m);
  return unifiedError_('invalid unified action');
 }
 let response;
 try{response=execute();}catch(_){response=unifiedError_('journal unavailable');}
 finally{lock.releaseLock();}
 return response;
}
