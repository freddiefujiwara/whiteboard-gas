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

// Direct storage: POST saves to cache + chunked script properties, no Drive
// write on the hot path. Drive board.json is only the initial seed/fallback.
function saveBoard_(p,rev,board){
 const raw=JSON.stringify(board),props={board_meta:JSON.stringify({rev,chunks:Math.ceil(raw.length/8000)})};
 for(let i=0;i*8000<raw.length;i++)props['board_chunk_'+i]=raw.slice(i*8000,(i+1)*8000);
 p.setProperties(props);
 try{cache_()?.put('board:current',JSON.stringify({rev,board}),21600);}catch(_){}
}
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

// The key-management screen itself is served from GAS. The Pages
// /whiteboard/magic/ route only hands over the shared login session
// (in the fragment, which is never sent to the server) and redirects
// here, so moving from viewing/posting to the key screen needs no
// second login. All management calls still go through magicAdmin_,
// which requires a canManage session or an allowlisted Google proof;
// a magic link alone is rejected there.
function keyPage_(p){
 const configured=p.getProperty('BOARD_PAGE_URL')||'';
 const boardUrl=/^https:\/\/[^\s"'<>]+$/.test(configured)?configured:'https://freddiefujiwara.com/whiteboard/';
 const endpoint=ScriptApp.getService().getUrl()||'';
 const html='<!doctype html><html lang="ja"><head><meta charset="UTF-8">'
 +'<meta name="viewport" content="width=device-width,initial-scale=1">'
 +'<meta name="referrer" content="no-referrer"><title>ホワイトボード マジックリンク管理</title>'
 +'<style>*{box-sizing:border-box}html,body{margin:0;background:#eef3f8;color:#142e4d;font:16px system-ui,sans-serif}'
 +'.wb-header{display:flex;justify-content:space-between;align-items:center;gap:6px;height:42px;padding:4px 8px;background:#fff;border-bottom:1px solid #c9d7e7;flex-wrap:nowrap;overflow:hidden}'
 +'.wb-head-left,.wb-head-right{display:flex;align-items:center;gap:4px;flex-wrap:nowrap;min-width:0}.wb-head-left{flex-shrink:0}.wb-head-right{justify-content:flex-end;flex:1}'
 +'.wb-header strong{font-size:14px;white-space:nowrap}.wb-tabs{display:flex;gap:3px;flex-shrink:0}'
 +'.hb{font:inherit;font-size:11px;line-height:1;color:#184d74;background:#fff;border:1px solid #a7c9e6;border-radius:4px;padding:0 6px;height:30px;min-width:30px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;white-space:nowrap;touch-action:manipulation;flex-shrink:0;text-decoration:none}'
 +'.tab{width:38px;padding:0}.tab[aria-current="page"]{background:#184d74;color:#fff;border-color:#184d74}'
 +'#status{font-size:12px;color:#47627f;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:right}'
 +'@media(max-width:600px){.wb-header{padding:4px}.wb-head-left,.wb-head-right{gap:3px}.wb-header strong{display:none}.tab{width:32px}.hb{min-width:26px;padding:0 4px}}'
 +'@media(max-width:360px){#status{display:none}}main{max-width:840px;margin:auto;padding:16px}h1{font-size:1.25rem;margin:8px 0}'
 +'section{background:#fff;border:1px solid #c9d7e7;border-radius:8px;padding:16px;margin:12px 0}'
 +'button{font:inherit;margin:5px 5px 5px 0;padding:10px 16px;border-radius:4px;border:1px solid #184d74;background:#184d74;color:#fff;cursor:pointer}'
 +'button:disabled{opacity:.35;cursor:default}button.danger{background:#9e3232;border-color:#9e3232}[hidden]{display:none!important}p{line-height:1.6}</style></head><body>'
 +'<header class="wb-header"><div class="wb-head-left"><strong aria-label="ホワイトボード">板</strong>'
 +'<nav class="wb-tabs" aria-label="画面"><a class="hb tab" href="'+boardUrl+'">表示</a>'
 +'<a class="hb tab" href="'+boardUrl+'post/">投稿</a>'
 +'<a class="hb tab" href="#" aria-current="page" title="マジックリンク管理" aria-label="マジックリンク管理">鍵</a></nav></div>'
 +'<div class="wb-head-right"><span id="status" role="status">準備中</span></div></header>'
 +'<main><h1>マジックリンク管理</h1>'
 +'<p>表示・投稿と同じ許可リストのGoogleアカウントでログインした人だけが管理できます。共有リンクだけでは管理できません。</p>'
 +'<section id="management" hidden><h2 id="state"></h2><button id="copy-link">マジックリンクをコピー</button>'
 +'<p>1つのリンクで表示と投稿ができます。</p>'
 +'<button id="issue">発行</button><button id="rotate" class="danger">再発行</button><button id="revoke" class="danger">無効化</button>'
 +'<p>再発行・無効化すると以前のリンクでは新たにログインできなくなります。すでにログイン中の端末のセッションは引き続き有効です。</p></section></main>'
 +'<script>var ENDPOINT='+JSON.stringify(endpoint)+',BOARD_URL='+JSON.stringify(boardUrl)+';'
 +'var session=new URLSearchParams(location.hash.slice(1)).get("session");'
 +'history.replaceState(null,"",location.pathname+location.search);'
 +'var token=null,busy=false;'
 +'function el(id){return document.getElementById(id)}'
 +'function refresh(){el("management").hidden=!session;el("state").textContent=token?"発行済み":"未発行";'
 +'el("copy-link").disabled=busy||!token;el("issue").disabled=busy||!!token;'
 +'el("rotate").disabled=busy||!token;el("revoke").disabled=busy||!token}'
 +'function accept(r){if(r.active===true&&typeof r.token==="string"&&r.token.length>=32)token=r.token;'
 +'else if(r.active===false&&r.token===null)token=null;else throw Error("invalid")}'
 +'function request(action,fields){var body={action:action,sessionToken:session};'
 +'for(var k in fields||{})body[k]=fields[k];'
 +'return fetch(ENDPOINT||location.href.split("?")[0],{method:"POST",headers:{"Content-Type":"text/plain"},body:JSON.stringify(body)})'
 +'.then(function(r){return r.json()}).then(function(d){if(!d||d.ok!==true)throw Error(d&&d.error||"failed");return d})}'
 +'function lock(msg){session=null;token=null;busy=false;el("status").textContent=msg;refresh()}'
 +'function load(){if(!session){lock("鍵の管理にはGoogleログインが必要です。表示画面からログインしてください。");return}'
 +'el("status").textContent="セッション確認中";refresh();'
 +'request("magic_admin_status").then(function(r){accept(r);el("status").textContent="認証済み";refresh()})'
 +'.catch(function(){lock("管理できません。表示画面でGoogleログインしてから開いてください。")})}'
 +'function mutate(action){if(busy||(action==="issue"?!!token:!token))return;'
 +'if(action!=="issue"&&!confirm(action==="rotate"?"旧リンクを無効にして再発行しますか？":"既存リンクを無効化しますか？"))return;'
 +'busy=true;refresh();el("status").textContent="処理中…";'
 +'var fields={expectedToken:token};'
 +'if(action!=="revoke")fields.newToken=Array.from(crypto.getRandomValues(new Uint8Array(32)),function(v){return v.toString(16).padStart(2,"0")}).join("");'
 +'request("magic_admin_"+action,fields).then(function(r){accept(r);busy=false;'
 +'el("status").textContent=action==="revoke"?"リンクを無効化しました":"リンクを発行しました";refresh()})'
 +'.catch(function(){request("magic_admin_status").then(function(r){accept(r);busy=false;'
 +'el("status").textContent="操作結果を確認できませんでした。現在の状態を表示しています。";refresh()})'
 +'.catch(function(){lock("操作結果を確認できません。表示画面でGoogleログインして状態を確認してください。")})})}'
 +'el("copy-link").addEventListener("click",function(){if(!token||busy)return;'
 +'navigator.clipboard.writeText(BOARD_URL+"#magic="+token).then(function(){el("status").textContent="リンクをコピーしました"})'
 +'.catch(function(){el("status").textContent="リンクをコピーできませんでした"})});'
 +'["issue","rotate","revoke"].forEach(function(a){el(a).addEventListener("click",function(){mutate(a)})});'
 +'load();<\/script></body></html>';
 return HtmlService.createHtmlOutput(html).setTitle('ホワイトボード マジックリンク管理')
  .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function doGet(e) {
 try {
  const {p,id}=config_();
  if(e?.parameter?.page==='magic')return keyPage_(p);
  if(p.getProperty('REQUIRE_LOGIN')==='true')return json_({ok:false,error:'login required'});
  const cur=loadBoard_(p,id);
  if(e?.parameter?.after===cur.rev)return json_({ok:true,rev:cur.rev,unchanged:true});
  return json_({ok:true,rev:cur.rev,board:cur.board,serverTime:Date.now()});
 } catch (_) {return json_({ok:false,error:'試作ボードを読み込めません。'});}
}
function doPost(e) {
 let lock; try {
  const {p,id}=config_(), raw=e?.postData?.contents;
  if(!raw||raw.length>220000)return json_({ok:false,error:'invalid request'});
  const body=JSON.parse(raw);
  if(typeof body?.action==='string'&&body.action.startsWith('journal_'))return unifiedJournal_(p,body);
  if(body?.action==='magic')return magic_(p,id,body);
  if(body?.action==='logout_session')return logout_(p,body.sessionToken);
  if(['magic_admin_status','magic_admin_issue','magic_admin_rotate','magic_admin_revoke'].includes(body?.action))return magicAdmin_(p,body);
  if(body?.action==='read'){const m=p.getProperty('MAGIC_TOKEN');if(!m||body.token!==m)return json_({ok:false,error:'forbidden'});const cur=loadBoard_(p,id);return json_({ok:true,rev:cur.rev,board:cur.board});}
  if(body?.action==='auth'){try{return auth_(p,id,body);}catch(err){return json_({ok:false,error:String(err&&err.message||err)});}}
  if(body?.action==='read_view'){
   const viewToken=p.getProperty('VIEW_TOKEN');
   if(!viewToken||viewToken.length<32||body.token!==viewToken)return json_({ok:false,error:'forbidden'});
   const cur=loadBoard_(p,id);
   if(body.after===cur.rev)return json_({ok:true,rev:cur.rev,unchanged:true});
   return json_({ok:true,rev:cur.rev,board:cur.board,serverTime:Date.now()});
  }
  // Isolated staging fence: old board mutation routes must not compete.
  // Disabled deployments preserve their existing API exactly.
  if(p.getProperty('UNIFIED_JOURNAL_ENABLED')==='true'&&unifiedFence_(p)&&!['history_list','history_get','fallback_get','render_timing'].includes(body?.action))return json_({ok:false,error:'legacy writer fenced'});
  if(body?.action==='write_view'){
   const viewToken=p.getProperty('VIEW_TOKEN');
   if(!viewToken||viewToken.length<32||body.token!==viewToken)return json_({ok:false,error:'forbidden'});
   const board=validate_(body.board);
   lock=LockService.getScriptLock();if(!lock.tryLock(1500))return json_({ok:false,error:'busy'});
   const rev=String(Date.now());
   saveBoard_(p,rev,board);
   return json_({ok:true,rev});
  }
  if(['history_list','history_get','history_put','history_delete','history_update','history_prepare_edit','history_restore_info','history_restore_live','insert_history'].includes(body?.action))return history_(p,body);
  if(['publish_fallback','fallback_get','fallback_ack'].includes(body?.action))return fallback_(p,body);
  if(body?.action==='render_timing')return renderTiming_(p,id,body,raw.length);
  const key=p.getProperty('BOARD_WRITE_KEY'), magic=p.getProperty('MAGIC_TOKEN');
  if(typeof body.key!=='string'||!((key&&key.length>=32&&body.key===key)||(magic&&magic.length>=32&&body.key===magic)))return json_({ok:false,error:'forbidden'});
  const board=validate_(body.board);
  lock=LockService.getScriptLock();if(!lock.tryLock(1500))return json_({ok:false,error:'busy'});
  const cur=loadBoard_(p,id);
  if(body.rev!==undefined&&(typeof body.rev!=='string'||body.rev!==cur.rev))return json_({ok:false,error:'conflict'});
  const rev=String(Date.now());
  saveBoard_(p,rev,board);
  return json_({ok:true,rev});
 } catch (_) {return json_({ok:false,error:'invalid request'});}finally{if(lock?.hasLock())lock.releaseLock();}
}

const RENDER_TIMING_COLUMNS_=['revision','json_saved_at','request_started_at','received_at','rendered_at','save_to_receive_ms','receive_to_render_ms','request_to_receive_ms'];
function renderTiming_(p,id,body,len) {
 const key=p.getProperty('BOARD_TIMING_KEY'), viewToken=p.getProperty('VIEW_TOKEN');
 const okKey=(key&&key.length>=32&&key!==p.getProperty('BOARD_WRITE_KEY')&&body.key===key)||(viewToken&&viewToken.length>=32&&body.key===viewToken);
 if(typeof body.key!=='string'||!okKey)return json_({ok:false,error:'forbidden'});
 const sheetId=p.getProperty('BOARD_TIMING_LOG_SHEET_ID');
 if(!sheetId)return json_({ok:false,error:'unconfigured'});
 const now=Date.now(), {rev,requestedAtMs,receivedAtMs,renderedAtMs}=body;
 if(len>1024||typeof rev!=='string'||!/^[0-9]{13}$/.test(rev)||[requestedAtMs,receivedAtMs,renderedAtMs].some(n=>!Number.isSafeInteger(n))||requestedAtMs>receivedAtMs||receivedAtMs>renderedAtMs||renderedAtMs-requestedAtMs>60000||Math.abs(renderedAtMs-now)>60000)return json_({ok:false,error:'invalid timing'});
 const lock=LockService.getScriptLock();
 if(!lock.tryLock(1500))return json_({ok:false,error:'busy'});
 try {
  const saved=Number(rev);
  if(receivedAtMs-saved < -30000||receivedAtMs-saved>120000)return json_({ok:false,error:'invalid timing'});
  const file=SpreadsheetApp.openById(sheetId), sheet=file.getSheetByName('render_timing')||file.insertSheet('render_timing');
  const last=sheet.getLastRow();
  if(!last)sheet.appendRow(RENDER_TIMING_COLUMNS_);
  else {
   const header=sheet.getRange(1,1,1,RENDER_TIMING_COLUMNS_.length).getValues()[0];
   if(RENDER_TIMING_COLUMNS_.some((name,i)=>header[i]!==name))return json_({ok:false,error:'log schema mismatch'});
   if(last>1&&sheet.getRange(2,1,last-1,1).getValues().some(row=>String(row[0])===rev))return json_({ok:true,duplicate:true});
  }
  sheet.appendRow([rev,...[saved,requestedAtMs,receivedAtMs,renderedAtMs].map(n=>new Date(n).toISOString()),receivedAtMs-saved,renderedAtMs-receivedAtMs,receivedAtMs-requestedAtMs]);
  SpreadsheetApp.flush();
  return json_({ok:true,logged:true});
 } finally {lock.releaseLock();}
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
function historySort_(entries){return entries.sort((a,b)=>Number(b.rev)-Number(a.rev)||a.id.localeCompare(b.id));}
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
  return json_(snapshot.ok&&body.edit===true?{...snapshot,editable:true}:snapshot);
 }
 return json_({ok:false,error:'busy'});
}
function historyPrivate_(resource){
 if(resource.isTrashed()||resource.getSharingAccess()!==DriveApp.Access.PRIVATE)return false;
 const owner=resource.getOwner().getEmail();
 return ![...resource.getViewers(),...resource.getEditors()].some(user=>user.getEmail()!==owner);
}
function historyFolder_(p){
 const existing=p.getProperty(HISTORY_FOLDER_KEY_);
 if(existing){
  const folder=DriveApp.getFolderById(existing);
  if(!historyPrivate_(folder))throw Error('history folder not private');
  return folder;
 }
 const folder=DriveApp.createFolder('whiteboard-private-history');
 p.setProperties({[HISTORY_FOLDER_KEY_]:folder.getId()});
 return folder;
}
function history_(p,body){
 const token=p.getProperty('VIEW_TOKEN');
 const writeKey=p.getProperty('BOARD_WRITE_KEY'),magic=p.getProperty('MAGIC_TOKEN');
 const byKey=body.action==='insert_history'&&typeof body.key==='string'&&((writeKey&&writeKey.length>=32&&body.key===writeKey)||(magic&&magic.length>=32&&body.key===magic));
 if(!byKey&&(!token||token.length<32||body.token!==token))return json_({ok:false,error:'forbidden'});
 // Recovery is a privileged bridge operation. A public/viewer/magic-link
 // credential alone cannot authorize removing an arbitrary tombstone.
 if(body.action==='history_restore_info'||body.action==='history_restore_live'){
  // The distributor key may be different from the ordinary posting key.
  // An explicitly configured recovery key is exclusive (even if invalid);
  // use the legacy write key only when the new property is absent.
  const recoveryKey=p.getProperty('HISTORY_RESTORE_KEY')??writeKey;
  if(!recoveryKey||recoveryKey.length<32||recoveryKey===token||recoveryKey===magic||typeof body.key!=='string'||body.key!==recoveryKey)return json_({ok:false,error:'forbidden'});
 }
 if(body.action==='history_list'){
  const entries=historyIndex_(p).map(historyMeta_);
  if(body.knownIds===undefined)return json_({ok:true,entries});
  if(!Array.isArray(body.knownIds)||body.knownIds.length>HISTORY_LIMIT_||!body.knownIds.every(validHistoryId_))return json_({ok:false,error:'invalid ids'});
  return json_({ok:true,entries,deletedIds:body.knownIds.filter(id=>historyDeleted_(p,id))});
 }
 // Explicit recovery preview: never registers a board and never changes a
 // deletion marker. A concurrent change is checked again at restore time.
 if(body.action==='history_restore_info'){
  if(!validHistoryId_(body.id))return json_({ok:false,error:'invalid id'});
  const tombstone=p.getProperty(HISTORY_DELETED_PREFIX_+body.id);
  return tombstone?json_({ok:true,tombstone}):json_({ok:false,error:'history restore changed'});
 }
 if(body.action==='history_delete'){
  if(!validHistoryId_(body.id))return json_({ok:false,error:'invalid id'});
  const lock=LockService.getScriptLock();if(!lock.tryLock(1500))return json_({ok:false,error:'busy'});
  try{
   if(historyDeleted_(p,body.id))return json_({ok:true,deleted:true});
   const index=historyIndex_(p),entry=index.find(e=>e.id===body.id);
   // Also allow a local-only figure that has not yet been archived.
   // Leave a permanent per-ID tombstone so offline devices cannot resurrect the figure.
   p.setProperties({[HISTORY_DELETED_PREFIX_+body.id]:Utilities.getUuid(),[HISTORY_INDEX_KEY_]:JSON.stringify(index.filter(e=>e.id!==body.id))});
   if(entry){try{DriveApp.getFileById(entry.fileId).setTrashed(true);}catch(_){}}
   return json_({ok:true,deleted:true});
  }finally{lock.releaseLock();}
 }
 if(body.action==='history_get'){
  if(!validHistoryId_(body.id))return json_({ok:false,error:'invalid id'});
  return historyRead_(p,body);
 }
 if(body.action==='history_update'){
  if(!validHistoryId_(body.id))return json_({ok:false,error:'invalid id'});
  if(!validHistoryId_(body.expectedContentId))return json_({ok:false,error:'invalid content id'});
  const board=validate_(body.board);
  const lock=LockService.getScriptLock();if(!lock.tryLock(1500))return json_({ok:false,error:'busy'});
  try{
   if(historyDeleted_(p,body.id))return json_({ok:false,error:'not found'});
   const index=historyIndex_(p),entry=index.find(e=>e.id===body.id);
   if(!entry)return json_({ok:false,error:'not found'});
   const snapshot=historySnapshot_(entry);
   if(!snapshot.ok)return json_(snapshot);
   const contentId=historyId_(board),current=entry.contentId??entry.id;
   // Identical retry is safe even if a previous response was lost.
   if(contentId===current)return json_({ok:true,entry:historyMeta_(entry)});
   if(body.expectedContentId!==current)return json_({ok:false,error:'history conflict'});
   // Stage in the same private folder; swap the index before retiring the old file.
   const file=historyFolder_(p).createFile(entry.id+'.json',JSON.stringify(board),'application/json');
   const previousFile=entry.fileId;
   try{
    entry.fileId=file.getId();entry.contentId=contentId;
    p.setProperties({[HISTORY_INDEX_KEY_]:JSON.stringify(index)});
   }catch(e){try{file.setTrashed(true);}catch(_){}throw e;}
   try{DriveApp.getFileById(previousFile).setTrashed(true);}catch(_){}
   return json_({ok:true,entry:historyMeta_(entry)});
  }finally{lock.releaseLock();}
 }
 const inserting=body.action==='insert_history',preparing=body.action==='history_prepare_edit',restoring=body.action==='history_restore_live';
 if(!inserting&&(typeof body.rev!=='string'||!/^\d{1,13}$/.test(body.rev)||Number(body.rev)<=0))return json_({ok:false,error:'invalid revision'});
 const board=validate_(body.board),id=historyId_(board);
 if((preparing||restoring)&&(body.id!==id||body.expectedContentId!==id))return json_({ok:false,error:'invalid id'});
 const entry={id,rev:inserting?'0':body.rev,...(inserting||body.inserted===true?{inserted:true}:{})};
 const lock=LockService.getScriptLock();if(!lock.tryLock(1500))return json_({ok:false,error:'busy'});
 try{
  // Edit admission is opt-in and never evicts other figures, even if the
  // archive fills between the distributor's read and this locked operation.
  if(preparing||restoring){
   const markerKey=HISTORY_DELETED_PREFIX_+id,marker=p.getProperty(markerKey);
   if(restoring){
    // Generation comparison is exact, including legacy marker '1'. Never
    // clear a newer deletion, or silently turn a retry into a fresh insert.
    if(!marker||body.expectedTombstone!==marker)return json_({ok:false,error:'history restore changed'});
   }else if(marker)return json_({ok:false,error:'history deleted'});
   const index=historyIndex_(p),found=index.find(e=>e.id===id);
   if(found){
    if(restoring)return json_({ok:false,error:'history restore changed'});
    const snapshot=historySnapshot_(found);
    return snapshot.ok?json_({ok:true,retained:true,entry:historyMeta_(found)}):json_(snapshot);
   }
   if(index.length>=HISTORY_LIMIT_)return json_({ok:false,error:'history capacity'});
   const file=historyFolder_(p).createFile(id+'.json',JSON.stringify(board),'application/json');
   try{
    // Commit the restored pointer and clear its exact marker in one
    // property update under the same lock; failure retires only the new file.
    p.setProperties({[HISTORY_INDEX_KEY_]:JSON.stringify(historySort_([...index,{id,rev:body.rev,fileId:file.getId()}])),...(restoring?{[markerKey]:''}:{})});
   }catch(e){try{file.setTrashed(true);}catch(_){}throw e;}
   return json_({ok:true,retained:true,entry:{id,rev:body.rev}});
  }
  if(historyDeleted_(p,id))return json_({ok:true,retained:false,deleted:true,entry});
  const index=historyIndex_(p),found=index.find(e=>e.id===id);
  if(inserting)entry.rev=String(Math.max(Date.now(),...index.map(e=>Number(e.rev)+1)));
  if(found){
   // A cached original must never move or overwrite an edited historical entry.
   if(found.contentId)return inserting?json_({ok:false,error:'history id already in use'}):json_({ok:true,retained:true,entry:historyMeta_(found)});
   if(inserting){found.rev=entry.rev;found.inserted=true;p.setProperties({[HISTORY_INDEX_KEY_]:JSON.stringify(historySort_(index))});return json_({ok:true,retained:true,inserted:true,entry:historyMeta_(found)});}
   if(entry.inserted&&!found.inserted){found.inserted=true;p.setProperties({[HISTORY_INDEX_KEY_]:JSON.stringify(historySort_(index))});}
   // A restored version can have a later live revision. Keep the original
   // observed history position instead of moving it to the front of the list.
   if(Number(entry.rev)<Number(found.rev)){found.rev=entry.rev;p.setProperties({[HISTORY_INDEX_KEY_]:JSON.stringify(historySort_(index))});}
   return json_({ok:true,retained:true,entry:historyMeta_(found)});
  }
  const sorted=historySort_([...index,entry]);
  if(sorted.indexOf(entry)>=HISTORY_LIMIT_)return json_({ok:true,retained:false,entry});
  const file=historyFolder_(p).createFile(id+'.json',JSON.stringify(board),'application/json');
  entry.fileId=file.getId();
  const kept=sorted.slice(0,HISTORY_LIMIT_),removed=sorted.slice(HISTORY_LIMIT_);
  p.setProperties({[HISTORY_INDEX_KEY_]:JSON.stringify(kept)});
  // Prune only files created and tracked by this history index. Updating the
  // index comes first so a failed trash cannot leave a broken published link.
  for(const old of removed){try{DriveApp.getFileById(old.fileId).setTrashed(true);}catch(_){}}
  return json_({ok:true,retained:true,...(inserting?{inserted:true}:{}),entry:historyMeta_(entry)});
 }finally{lock.releaseLock();}
}

// Fallback is a single explicit pending submission, NOT the current board.
// No periodic copy of board.json; successful/obsolete submissions leave only
// a small high-water receipt, protecting retries and out-of-order requests.
const FALLBACK_KEY_='whiteboard_pending_post';
function fallback_(p,body){
 const token=p.getProperty('VIEW_TOKEN');
 if(!token||token.length<32||body.token!==token)return json_({ok:false,error:'forbidden'});
 const lock=LockService.getScriptLock();if(!lock.tryLock(1500))return json_({ok:false,error:'busy'});
 try{
  const existing=JSON.parse(p.getProperty(FALLBACK_KEY_)||'null');
  if(body.action==='fallback_get'){
   if(!existing||!existing.fileId)return json_({ok:true,pending:null});
   const f=DriveApp.getFileById(existing.fileId);
   if(!historyPrivate_(f))throw Error('pending not private');
   const board=validate_(JSON.parse(f.getBlob().getDataAsString('UTF-8')));
   if(historyId_(board)!==existing.hash)throw Error('invalid pending');
   return json_({ok:true,pending:{postId:existing.postId,submittedAt:existing.submittedAt,board}});
  }
  if(typeof body.postId!=='string'||!/^[a-f0-9-]{36}$/i.test(body.postId))return json_({ok:false,error:'invalid post'});
  if(body.action==='fallback_ack'){
   if(!existing||existing.postId!==body.postId||!existing.fileId)return json_({ok:true,cleared:false});
   const fileId=existing.fileId;delete existing.fileId;
   p.setProperties({[FALLBACK_KEY_]:JSON.stringify(existing)});
   try{DriveApp.getFileById(fileId).setTrashed(true);}catch(_){}
   return json_({ok:true,cleared:true});
  }
  if(!Number.isSafeInteger(body.submittedAt)||body.submittedAt<=0||body.submittedAt>Date.now()+60000)return json_({ok:false,error:'invalid post'});
  const board=validate_(body.board),hash=historyId_(board);
  if(existing?.postId===body.postId){
   if(existing.hash!==hash||existing.submittedAt!==body.submittedAt)return json_({ok:false,error:'post id conflict'});
   return json_({ok:true,queued:!!existing.fileId,duplicate:true});
  }
  if(existing&&body.submittedAt<=existing.submittedAt)return json_({ok:true,superseded:true});
  const file=historyFolder_(p).createFile('pending-'+body.postId+'.json',JSON.stringify(board),'application/json');
  p.setProperties({[FALLBACK_KEY_]:JSON.stringify({postId:body.postId,submittedAt:body.submittedAt,hash,fileId:file.getId()})});
  if(existing?.fileId){try{DriveApp.getFileById(existing.fileId).setTrashed(true);}catch(_){}}
  return json_({ok:true,queued:true});
 }finally{lock.releaseLock();}
}
