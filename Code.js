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
 // V2 uses the exact common canonical validator; v1 bytes are unchanged.
 if(s?.schema===2)return WhiteboardBoardJsonV2.validateBoard(s);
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
// Legacy (pre-session) auth path: same local JWT verification as
// verifiedGoogleAccount_ below, plus the shared allowlist. Google
// ID tokens are verified locally (RS256 against Google's published
// keys; tokeninfo is never called), so sign-in keeps working while
// the account-wide UrlFetch quota is exhausted.
function ownerCredential_(p,credential){
 const account=verifiedGoogleAccount_(p,credential);
 return Boolean(account&&allowedEmails_(p).includes(account.email));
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
// Public keys only (fetched 2026-12-28 JST), so a fresh deploy can
// verify sign-ins before GOOGLE_JWKS_JSON is seeded and even while
// UrlFetch is exhausted. Rotation is handled by the fetch above.
const EMBEDDED_GOOGLE_JWKS_ = {
  keys: [
    {
      kid: '943a3a5d7d919625a454e489b75c29adab57acba',
      kty: 'RSA',
      alg: 'RS256',
      use: 'sig',
      e: 'AQAB',
      n: 'pIpnzA2ezyEERJSxiqpLBmMeIqATH-V6iuBtKIibXEyYovujrx8niqTeO6RIyXT6uDUUv0V2kJ8V_iWYFxzXY1BqK9IfcAmjg0XUDoyTVkoyLsF0gj299LH-zw5vCvy8jmamFIZKAbKcQ5hpHvSittM1vl-6vVL-i2GxyGbMA9aY6Hq15NylS1t7ELTYfQimlnvxcb7_DM0cuS5U1SfbCZMCpKhh0nrSlYds240oxpCJOV2rBahs_Ea5c7tezS1nwVC9W_E-bR9TF6BHkC_fv-E8DcWfkI_6geaJzBhINNxBfjx-w1-WUp2Jz3YYFWEfeQjxMqu-Fg6cGxwk7V16uQ',
    },
    {
      kid: '9e7b714e8bfb4ef03bac2570eb322bfb7d686ee9',
      kty: 'RSA',
      alg: 'RS256',
      use: 'sig',
      e: 'AQAB',
      n: '7O_xgke58DhpSDJRmIMm-u4fcgxyybcqhkKLHesjVvRuhcxYWFUDkb4elTCgEZGH35JXHK0BDZzA1IDuNdum6wnHFC9emCtE0j781ZPVdpK40qBB_tCk05iJrBaeL92Ep4AznwgCUI0ETQkZHnRcHDn2u-XDlABu1a9nfi3ZNL-JYZEBioielRWvIST64Q7EADp8VglvLQTTNcIYXYSoySBlI4YLipMwJYlw49Skac2IunodvJB6z8Z8VcZKvM87uC00CZMfi6ZuIN7Qjval66BIgamM4sJ6W6aUHDFfCiDOuEQtsXo5ItWg70fItLeTpss1_pJdxkM0nzfx6ccmQQ',
    },
  ],
};
function jwksKeys_(raw){
 try{const keys=(typeof raw==='string'?JSON.parse(raw):raw)?.keys;return Array.isArray(keys)?keys:[];}catch(_){return[];}
}
// UrlFetch consumption meter (2026-12-28): this GAS fetches only for
// an unknown JWKS kid and the manual authorize(), so each fetch is
// recorded immediately (flush minimum 1, like ai-gas #64) instead of
// batching. Counts live in Script Properties under
// urlfetch_count_YYYY-MM-DD per Pacific Time day (the quota reset),
// keeping the most recent 14 days. Metering never breaks the caller
// and uses no UrlFetch itself. Read counts back with
// action=urlfetch_stats behind the dedicated URLFETCH_STATS_TOKEN
// script property; while it is unset the readout fails closed.
function urlFetchPacificDate_(){
 try{
  const formatted=Utilities.formatDate(new Date(),'America/Los_Angeles','yyyy-MM-dd');
  if(/^\d{4}-\d{2}-\d{2}$/.test(formatted))return formatted;
 }catch(_){/* fall through to UTC */}
 return new Date().toISOString().slice(0,10);
}
function recordUrlFetch_(p){
 let acquired=false;
 try{
  const lock=LockService.getScriptLock();
  if(!lock.hasLock()){
   if(!lock.tryLock(500))return;
   acquired=true;
  }
  try{
   const today=urlFetchPacificDate_(),key='urlfetch_count_'+today;
   const current=parseInt(p.getProperty(key),10);
   p.setProperties({[key]:String((Number.isFinite(current)?current:0)+1)});
   const cutoff='urlfetch_count_'+new Date(Date.parse(today+'T00:00:00Z')-13*86400000).toISOString().slice(0,10);
   for(const k of Object.keys(p.getProperties()))
    if(/^urlfetch_count_\d{4}-\d{2}-\d{2}$/.test(k)&&k<cutoff)p.deleteProperty(k);
  }finally{if(acquired)lock.releaseLock();}
 }catch(_){/* metering must never break the caller */}
}
function meteredFetch_(p,url,options){
 recordUrlFetch_(p);
 return UrlFetchApp.fetch(url,options);
}
function urlFetchStats_(p){
 const all=p.getProperties(),counts={};
 for(const k of Object.keys(all).sort()){
  const match=/^urlfetch_count_(\d{4}-\d{2}-\d{2})$/.exec(k);
  if(match){
   const value=parseInt(all[k],10);
   counts[match[1]]=Number.isFinite(value)?value:0;
  }
 }
 return {ok:true,counts};
}
function urlFetchStatsTokenMatches_(p,provided){
 const expected=p.getProperty('URLFETCH_STATS_TOKEN');
 if(typeof provided!=='string'||typeof expected!=='string'||!expected||provided.length!==expected.length)return false;
 let diff=0;
 for(let i=0;i<provided.length;i++)diff|=provided.charCodeAt(i)^expected.charCodeAt(i);
 return diff===0;
}
// Key lookup order: GOOGLE_JWKS_JSON script property, embedded
// snapshot, CacheService, and only then one UrlFetch for an unknown
// kid (key rotation), whose fresh JWKS is cached back to the
// property and CacheService. A failed fetch throws, so verification
// fails closed; there is no tokeninfo fallback.
function googleKeys_(p,kid){
 const stored=jwksKeys_(p.getProperty('GOOGLE_JWKS_JSON'));
 if(stored.some(key=>key.kid===kid))return stored;
 const embedded=jwksKeys_(EMBEDDED_GOOGLE_JWKS_);
 if(embedded.some(key=>key.kid===kid))return embedded;
 const cache=cache_(),id='google:openid:certs';
 const cached=jwksKeys_(cache?.get(id));
 if(cached.some(key=>key.kid===kid))return cached;
 const res=meteredFetch_(p,GOOGLE_KEYS,{muteHttpExceptions:true});
 if(res.getResponseCode()!==200)throw Error('google auth unavailable');
 const text=res.getContentText(),keys=jwksKeys_(text);
 if(!keys.length)throw Error('google auth unavailable');
 p.setProperties({GOOGLE_JWKS_JSON:text});
 cache?.put(id,text,300);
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
 if(claims.nbf!==undefined&&(!Number.isSafeInteger(claims.nbf)||claims.nbf>Date.now()/1000+60))return null;
 if(claims.iat!==undefined&&(!Number.isSafeInteger(claims.iat)||claims.iat>Date.now()/1000+300))return null;
 if(claims.email_verified!==true||typeof claims.email!=='string')return null;
 const email=claims.email.toLowerCase();
 const key=googleKeys_(p,header.kid).find(key=>key.kid===header.kid&&key.kty==='RSA'&&key.alg==='RS256'&&key.use==='sig');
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
  if(e?.parameter?.action==='urlfetch_stats')return urlFetchStatsTokenMatches_(p,e.parameter.token)?json_(urlFetchStats_(p)):json_({ok:false,error:'forbidden'});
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
  if(body?.action==='urlfetch_stats')return urlFetchStatsTokenMatches_(p,body.token)?json_(urlFetchStats_(p)):json_({ok:false,error:'forbidden'});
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

// Run manually in the Apps Script editor to grant the
// script.external_request scope declared in appsscript.json.
// Fetching Google's public JWKS exercises UrlFetch without sending
// any credential; it is not part of sign-in verification.
function authorize(){meteredFetch_(PropertiesService.getScriptProperties(),GOOGLE_KEYS,{muteHttpExceptions:true});}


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
