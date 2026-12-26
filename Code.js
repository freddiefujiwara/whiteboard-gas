// Public viewer for a dedicated, synthetic-only board. No auth or Drive ID in GET.
function json_(data) {return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);}
function config_() {
  const p=PropertiesService.getScriptProperties();
  if(p.getProperty('SYNTHETIC_DEMO_ENABLED')!=='true') throw Error('unconfigured');
  const id=p.getProperty('BOARD_JSON_FILE_ID');
  if(!id)throw Error('unconfigured');
  return {p,id};
}
function storage_(id) {
 const f=DriveApp.getFileById(id);
 if(f.isTrashed()||f.getName()!=='board.json') throw Error('not board');
 return f;
}
function version_(f) {return String(f.getLastUpdated().getTime());}
function validate_(s) {
 if(!s||s.demo!==true||s.schema!==1||!Array.isArray(s.objects)||s.objects.length>50)throw Error('invalid board');
 const orientation=s.orientation;
 if(orientation!==undefined&&orientation!=='landscape'&&orientation!=='portrait')throw Error('invalid orientation');
 const seen=new Set();
 return {schema:1,demo:true,...(orientation===undefined?{}:{orientation}),objects:s.objects.map(o=>{
  if(!o||typeof o.id!=='string'||!/^[\w-]{1,40}$/.test(o.id)||seen.has(o.id)||!['rect','text','line','image'].includes(o.type))throw Error('invalid object');
  seen.add(o.id);
  const {id,type,x,y,w,h,color='#214267',text='',src}=o;
  const ns=[x,y,w,h];if(ns.some(n=>typeof n!=='number'||!Number.isFinite(n)||n<0||n>1800)||w<=0||h<=0||!/^#[0-9a-f]{6}$/i.test(color)||typeof text!=='string'||text.length>200)throw Error('invalid geometry');
  if(type==='image'&&(typeof src!=='string'||src.length>120000||!/^data:image\/(png|jpeg|webp);base64,[0-9A-Za-z+/]+=*$/.test(src)))throw Error('invalid image');
  return {id,type,x,y,w,h,color,text,...(type==='image'?{src}:{})};
 })};
}

// The retired writer's persisted board remains available to compatibility readers.
function loadBoard_(p,id){
 const hit=cache_()?.get('board:current');
 if(hit)return JSON.parse(hit);
 const meta=p.getProperty('board_meta');
 if(meta){const m=JSON.parse(meta);let raw='';
  for(let i=0;i<m.chunks;i++)raw+=p.getProperty('board_chunk_'+i)??'';
  const cur={rev:m.rev,board:validate_(JSON.parse(raw))};
  try{cache_()?.put('board:current',JSON.stringify(cur),21600);}catch(_){}
  return cur;}
 const f=storage_(id),rev=version_(f),raw=f.getBlob().getDataAsString('UTF-8');
 if(raw.length>200000)throw Error('board too large');
 const cur={rev,board:validate_(JSON.parse(raw))};
 try{cache_()?.put('board:current',JSON.stringify(cur),21600);}catch(_){}
 return cur;
}
function cache_(){try{return CacheService.getScriptCache();}catch(_){return null;}}

// Google login gate: verify an ID token, then hand out the realtime
// endpoint and view token. Nothing private is in the public frontend.
function ownerCredential_(p,credential){
 const clientId=p.getProperty('GOOGLE_CLIENT_ID'), owners=(p.getProperty('OWNER_EMAILS')||p.getProperty('OWNER_EMAIL')||'').split(',').map(x=>x.trim()).filter(Boolean);
 if(!clientId||!owners.length||typeof credential!=='string'||!credential)return false;
 const res=UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token='+encodeURIComponent(credential),{muteHttpExceptions:true});
 if(res.getResponseCode()!==200)return false;
 const info=JSON.parse(res.getContentText());
 return info.aud===clientId&&owners.includes(info.email)&&info.email_verified==='true';
}
// One allowlist for viewing, posting, and key management. There is no
// separate deployer-only rule: every verified Google account on
// OWNER_EMAILS (personal and company accounts alike) can manage keys,
// and a magic link alone never can.
function allowedEmails_(p){
 return (p.getProperty('OWNER_EMAILS')||p.getProperty('OWNER_EMAIL')||'').split(',').map(x=>x.trim().toLowerCase()).filter(Boolean);
}
const ADMIN_ISSUERS=['accounts.google.com','https://accounts.google.com'];
const GOOGLE_KEYS='https://www.googleapis.com/oauth2/v3/certs';
function googleKeys_(){
 const cache=cache_(),id='google:openid:certs';
 const hit=cache?.get(id);
 if(hit)return JSON.parse(hit);
 const res=UrlFetchApp.fetch(GOOGLE_KEYS,{muteHttpExceptions:true});
 if(res.getResponseCode()!==200)throw Error('google auth unavailable');
 const keys=JSON.parse(res.getContentText()).keys;
 cache?.put(id,JSON.stringify(keys),300);
 return keys;
}
function verifiedGoogleAccount_(p,credential){
 const aud=p.getProperty('GOOGLE_CLIENT_ID');
 if(!aud||typeof credential!=='string'||credential.length>12000)return null;
 const parts=credential.split('.');
 if(parts.length!==3||!parts.every(x=>/^[A-Za-z0-9_-]+$/.test(x)))return null;
 let header,claims;
 try{header=JSON.parse(WhiteboardJwt.decode(parts[0]));claims=JSON.parse(WhiteboardJwt.decode(parts[1]));}catch(_){return null;}
 if(header?.alg!=='RS256'||typeof header.kid!=='string'||!claims||claims.aud!==aud||!ADMIN_ISSUERS.includes(claims.iss)||!Number.isSafeInteger(claims.exp)||claims.exp<=Date.now()/1000)return null;
 if(claims.email_verified!==true||typeof claims.email!=='string')return null;
 const email=claims.email.toLowerCase();
 const key=googleKeys_().find(key=>key.kid===header.kid&&key.kty==='RSA'&&key.alg==='RS256'&&key.use==='sig');
 if(!key)return null;
 try{return WhiteboardJwt.verify(key,parts[0]+'.'+parts[1],parts[2])?{email,exp:claims.exp}:null;}catch(_){return null;}
}
// One normal login session; owner permission is server-side. Only hashes
// are written to this deployment's private, automatically managed store.
const SESSION_PROPERTY_='whiteboard_login_sessions_v1';
const SESSION_TTL_=30*24*60*60*1000;
const SESSION_LIMIT_=24;
function sessionHash_(token){
 return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,token).map(byte=>(byte&255).toString(16).padStart(2,'0')).join('');
}
function liveSessions_(p,now){
 return JSON.parse(p.getProperty(SESSION_PROPERTY_)||'[]').filter(row=>row.expiresAt>now);
}
function issueLoginSession_(p,canManage){
 const lock=LockService.getScriptLock();
 if(!lock.tryLock(1500))return {ok:false,error:'busy'};
 try{
  const now=Date.now(),expiresAt=now+SESSION_TTL_;
  const sessionToken=(Utilities.getUuid()+Utilities.getUuid()).replace(/-/g,'');
  const records=liveSessions_(p,now);
  if(records.length>=SESSION_LIMIT_)return {ok:false,error:'too many sessions'};
  records.push({hash:sessionHash_(sessionToken),expiresAt,canManage});
  p.setProperties({[SESSION_PROPERTY_]:JSON.stringify(records)});
  return {sessionToken,expiresAt,canManage};
 }finally{lock.releaseLock();}
}
function loginSessionHash_(token){
 return typeof token==='string'&&/^[a-f0-9]{64}$/.test(token)?sessionHash_(token):null;
}
function logout_(p,token){
 const hash=loginSessionHash_(token);
 if(!hash)return json_({ok:false,error:'invalid request'});
 const lock=LockService.getScriptLock();
 if(!lock.tryLock(1500))return json_({ok:false,error:'busy'});
 try{
  const records=liveSessions_(p,Date.now()).filter(row=>row.hash!==hash);
  if(records.length)p.setProperties({[SESSION_PROPERTY_]:JSON.stringify(records)});
  else p.deleteProperty(SESSION_PROPERTY_);
  return json_({ok:true});
 }finally{lock.releaseLock();}
}
function auth_(p,id,body){
 const endpoint=p.getProperty('REALTIME_ENDPOINT'),viewToken=p.getProperty('VIEW_TOKEN');
 if(!endpoint||!viewToken)return json_({ok:false,error:'forbidden'});
 // Keep pre-update Pages builds working during the GAS-first rollout.
 if(body.sessionVersion!==1){
  if(!ownerCredential_(p,body.credential))return json_({ok:false,error:'forbidden'});
  return json_({ok:true,endpoint,viewToken,boardFileId:id});
 }
 const account=verifiedGoogleAccount_(p,body.credential);
 if(!account||!allowedEmails_(p).includes(account.email))return json_({ok:false,error:'forbidden'});
 const session=issueLoginSession_(p,true);
 return session.sessionToken?json_({ok:true,endpoint,viewToken,boardFileId:id,...session}):json_(session);
}

function magicAdmin_(p,body){
 const lock=LockService.getScriptLock();
 if(!lock.tryLock(1500))return json_({ok:false,error:'busy'});
 try{return authenticatedMagicAdmin_(p,body);}finally{lock.releaseLock();}
}
function authenticatedMagicAdmin_(p,body){
 let expiresAt;
 if(Object.prototype.hasOwnProperty.call(body,'sessionToken')){
  const hash=loginSessionHash_(body.sessionToken);
  if(!hash)return json_({ok:false,error:'forbidden'});
  expiresAt=liveSessions_(p,Date.now()).find(row=>row.hash===hash&&row.canManage===true)?.expiresAt;
 }else{
  // Temporary backwards compatibility for the old Pages deployment: a
  // currently valid Google proof still works, never a legacy admin token.
  let account;
  try{account=verifiedGoogleAccount_(p,body.credential);if(account&&allowedEmails_(p).includes(account.email))expiresAt=account.exp;}
  catch(_){return json_({ok:false,error:'google auth unavailable'});}
 }
 if(!expiresAt)return json_({ok:false,error:'forbidden'});
 const current=()=>p.getProperty('MAGIC_TOKEN')||'';
 const state=()=>{const token=current();return json_({ok:true,active:token.length>=32,token:token.length>=32?token:null,expiresAt});};
 if(body.action==='magic_admin_status')return state();
 const old=current(),active=old.length>=32;
 if(body.expectedToken!==(active?old:null))return json_({ok:false,error:'conflict'});
 if(body.action==='magic_admin_revoke'){
  if(active)p.deleteProperty('MAGIC_TOKEN');
  return state();
 }
 if(body.action==='magic_admin_issue'&&active)return json_({ok:false,error:'conflict'});
 if(body.action==='magic_admin_rotate'&&!active)return json_({ok:false,error:'conflict'});
 // 32 random bytes, generated using Web Crypto by the authenticated admin UI.
 const token=body.newToken;
 if(typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token)||token===old)return json_({ok:false,error:'invalid token'});
 p.setProperties({MAGIC_TOKEN:token});
 return state();
}

function magic_(p,id,body){
 const token=p.getProperty('MAGIC_TOKEN'), endpoint=p.getProperty('REALTIME_ENDPOINT'), viewToken=p.getProperty('VIEW_TOKEN');
 if(!token||token.length<32||typeof body.token!=='string'||body.token!==token||!endpoint||!viewToken)return json_({ok:false,error:'forbidden'});
 return json_({ok:true,endpoint,viewToken,boardFileId:id});
}

// Explicit rehearsal configuration is fail-closed; completely absent
// settings preserve the ordinary legacy and staging runtime.
const unifiedWitnessProductionConfigured_=p=>['UNIFIED_PRODUCTION_GATE','UNIFIED_PRODUCTION_SCRIPT_ID','UNIFIED_PRODUCTION_KEY','UNIFIED_PRODUCTION_EXPECTED','UNIFIED_PRODUCTION_WITNESS_JWK','UNIFIED_PRODUCTION_CHALLENGE'].some(k=>p.getProperty(k)!=null);
const unifiedTwoSystemConfigured_=p=>['UNIFIED_TWO_SYSTEM_PRODUCTION','UNIFIED_TWO_SYSTEM_SCRIPT_ID','UNIFIED_TWO_SYSTEM_DEPLOYMENT_ID'].some(k=>p.getProperty(k)!=null);
const unifiedProductionConfigured_=p=>unifiedWitnessProductionConfigured_(p)||unifiedTwoSystemConfigured_(p)||(p.getProperty('UNIFIED_JOURNAL_ENV')==='production'&&p.getProperty('UNIFIED_JOURNAL_ENABLED')==='true');
const unifiedCutoverConfigured_=p=>['UNIFIED_CUTOVER_REHEARSAL','UNIFIED_CUTOVER_STATE','UNIFIED_CUTOVER_PROOF'].some(k=>p.getProperty(k)!=null);
const legacyCutoverRead_=(p,body,old,anonymous=false)=>unifiedTwoSystemConfigured_(p)?unifiedCutoverRead_(p,body,old,anonymous):unifiedProductionConfigured_(p)?json_({ok:false,error:'transport frozen'}):unifiedCutoverConfigured_(p)?unifiedCutoverRead_(p,body,old,anonymous):old();
const legacyCutoverReadLocked_=(p,body,old)=>unifiedTwoSystemConfigured_(p)?unifiedCutoverReadLocked_(p,body,old):unifiedProductionConfigured_(p)?json_({ok:false,error:'transport frozen'}):unifiedCutoverConfigured_(p)?unifiedCutoverReadLocked_(p,body,old):old();
function doGet(e) {
 try {
  const {p,id}=config_();
  // The retired management page must not fall through to the board GET.
  if(e?.parameter?.page==='magic')return json_({ok:false,error:'not found'});
  if(p.getProperty('REQUIRE_LOGIN')==='true')return json_({ok:false,error:'login required'});
  return legacyCutoverRead_(p,{action:'read_view',after:e?.parameter?.after},()=>{
   const cur=loadBoard_(p,id);
   if(e?.parameter?.after===cur.rev)return json_({ok:true,rev:cur.rev,unchanged:true});
   return json_({ok:true,rev:cur.rev,board:cur.board,serverTime:Date.now()});
  },true);
 } catch (_) {return json_({ok:false,error:'試作ボードを読み込めません。'});}
}
function doPost(e) {
 try {
  const {p,id}=config_(), raw=e?.postData?.contents;
  if(!raw||raw.length>220000)return json_({ok:false,error:'invalid request'});
  const body=JSON.parse(raw);
  if(['journal_production_challenge','journal_production_admission'].includes(body?.action))return unifiedProductionAdmission_(p,body);
  if(typeof body?.action==='string'&&body.action.startsWith('journal_'))return unifiedJournal_(p,body);
  if(body?.action==='transport_mode')return transportMode_(p,body);
  if(body?.action==='magic')return magic_(p,id,body);
  if(body?.action==='logout_session')return logout_(p,body.sessionToken);
  if(['magic_admin_status','magic_admin_issue','magic_admin_rotate','magic_admin_revoke'].includes(body?.action))return magicAdmin_(p,body);
  if(body?.action==='read'){const m=p.getProperty('MAGIC_TOKEN');if(!m||body.token!==m)return json_({ok:false,error:'forbidden'});return legacyCutoverRead_(p,body,()=>{const cur=loadBoard_(p,id);return json_({ok:true,rev:cur.rev,board:cur.board});});}
  if(body?.action==='auth'){try{return auth_(p,id,body);}catch(err){return json_({ok:false,error:String(err&&err.message||err)});}}
  if(body?.action==='read_view'){
   const viewToken=p.getProperty('VIEW_TOKEN');
   if(!viewToken||viewToken.length<32||body.token!==viewToken)return json_({ok:false,error:'forbidden'});
   return legacyCutoverRead_(p,body,()=>{
    const cur=loadBoard_(p,id);
    if(body.after===cur.rev)return json_({ok:true,rev:cur.rev,unchanged:true});
    return json_({ok:true,rev:cur.rev,board:cur.board,serverTime:Date.now()});
   });
  }
  // Reject retired mutations even if the old keys or transport flags remain configured.
  if(body?.action==='render_timing')return json_({ok:false,error:'render timing retired'});
  if(['history_list','history_get'].includes(body?.action))return history_(p,body);
  if(body?.action==='fallback_get')return fallback_(p,body);
  return json_({ok:false,error:'legacy writer fenced'});
 } catch (_) {return json_({ok:false,error:'invalid request'});}
}

function authorize(){UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=invalid',{muteHttpExceptions:true});}


// History is independent of the live board. Only authenticated viewers can
// exchange snapshots. A small property holds the index, never the diagrams.
// Files live in an app-created private folder; no Drive IDs leave this API.
const HISTORY_LIMIT_=20;
const HISTORY_INDEX_KEY_='whiteboard_history_index';
const HISTORY_FOLDER_KEY_='whiteboard_history_folder';
const HISTORY_DELETED_PREFIX_='whiteboard_history_deleted_';
const validHistoryId_=id=>typeof id==='string'&&/^[0-9a-f]{64}$/.test(id);
const historyDeleted_=(p,id)=>Boolean(p.getProperty(HISTORY_DELETED_PREFIX_+id));
function historyId_(board){
 const digest=Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,JSON.stringify(board),Utilities.Charset.UTF_8);
 return digest.map(b=>(b&255).toString(16).padStart(2,'0')).join('');
}
function historyIndex_(p){return JSON.parse(p.getProperty(HISTORY_INDEX_KEY_)||'[]');}
function historyMeta_(e){return {id:e.id,rev:e.rev,...(e.inserted?{inserted:true}:{}),...(e.contentId?{contentId:e.contentId}:{})};}
function historySnapshot_(entry){
 const file=DriveApp.getFileById(entry.fileId);
 if(!historyPrivate_(file))return {ok:false,error:'not found'};
 const board=validate_(JSON.parse(file.getBlob().getDataAsString('UTF-8')));
 if(historyId_(board)!==(entry.contentId??entry.id))return {ok:false,error:'invalid snapshot'};
 return {ok:true,entry:{...historyMeta_(entry),board}};
}
// A read can overlap a Drive swap without holding the writers' script lock.
// Re-read only this entry after I/O; a changed reference gets one fresh attempt.
function historyCurrentEntry_(p,id){
 const entry=historyIndex_(p).find(e=>e.id===id);
 return historyDeleted_(p,id)?undefined:entry;
}
function historyRead_(p,body){
 for(let attempt=0;attempt<2;attempt++){
  const entry=historyCurrentEntry_(p,body.id);
  if(!entry)return json_({ok:false,error:'not found'});
  let snapshot;
  try{snapshot=historySnapshot_(entry);}catch(_){snapshot={ok:false,error:'invalid request'};}
  const current=historyCurrentEntry_(p,body.id);
  if(!current)return json_({ok:false,error:'not found'});
  if(JSON.stringify(current)!==JSON.stringify(entry))continue;
  return json_(snapshot);
 }
 return json_({ok:false,error:'busy'});
}
function historyPrivate_(resource){
 if(resource.isTrashed()||resource.getSharingAccess()!==DriveApp.Access.PRIVATE)return false;
 const owner=resource.getOwner().getEmail();
 return ![...resource.getViewers(),...resource.getEditors()].some(user=>user.getEmail()!==owner);
}
function history_(p,body){
 const token=p.getProperty('VIEW_TOKEN');
 if(!token||token.length<32||body.token!==token)return json_({ok:false,error:'forbidden'});
 if(body.action==='history_list')return legacyCutoverRead_(p,body,()=>{
  const entries=historyIndex_(p).map(historyMeta_);
  if(body.knownIds===undefined)return json_({ok:true,entries});
  if(!Array.isArray(body.knownIds)||body.knownIds.length>HISTORY_LIMIT_||!body.knownIds.every(validHistoryId_))return json_({ok:false,error:'invalid ids'});
  return json_({ok:true,entries,deletedIds:body.knownIds.filter(id=>historyDeleted_(p,id))});
 });
 if(!validHistoryId_(body.id))return json_({ok:false,error:'invalid id'});
 return legacyCutoverRead_(p,body,()=>historyRead_(p,body));
}

// Compatibility read of pre-existing pending data. Do not enqueue or acknowledge it here.
const FALLBACK_KEY_='whiteboard_pending_post';
function fallback_(p,body){
 const token=p.getProperty('VIEW_TOKEN');
 if(!token||token.length<32||body.token!==token)return json_({ok:false,error:'forbidden'});
 const lock=LockService.getScriptLock();if(!lock.tryLock(1500))return json_({ok:false,error:'busy'});
 try{
  return legacyCutoverReadLocked_(p,body,()=>{
   const existing=JSON.parse(p.getProperty(FALLBACK_KEY_)||'null');
   if(!existing||!existing.fileId)return json_({ok:true,pending:null});
   const f=DriveApp.getFileById(existing.fileId);
   if(!historyPrivate_(f))throw Error('pending not private');
   const board=validate_(JSON.parse(f.getBlob().getDataAsString('UTF-8')));
   if(historyId_(board)!==existing.hash)throw Error('invalid pending');
   return json_({ok:true,pending:{postId:existing.postId,submittedAt:existing.submittedAt,board}});
  });
 }finally{lock.releaseLock();}
}
