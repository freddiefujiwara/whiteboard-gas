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
function auth_(p,id,body){
 const clientId=p.getProperty('GOOGLE_CLIENT_ID'), owners=(p.getProperty('OWNER_EMAILS')||p.getProperty('OWNER_EMAIL')||'').split(',').map(x=>x.trim()).filter(Boolean);
 const endpoint=p.getProperty('REALTIME_ENDPOINT'), viewToken=p.getProperty('VIEW_TOKEN');
 if(!clientId||!owners.length||!endpoint||!viewToken||typeof body.credential!=='string')return json_({ok:false,error:'forbidden'});
 const res=UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token='+encodeURIComponent(body.credential),{muteHttpExceptions:true});
 if(res.getResponseCode()!==200)return json_({ok:false,error:'forbidden'});
 const info=JSON.parse(res.getContentText());
 if(info.aud!==clientId||!owners.includes(info.email)||info.email_verified!=='true')return json_({ok:false,error:'forbidden'});
 return json_({ok:true,endpoint,viewToken,boardFileId:id});
}

function magic_(p,id,body){
 const token=p.getProperty('MAGIC_TOKEN'), endpoint=p.getProperty('REALTIME_ENDPOINT'), viewToken=p.getProperty('VIEW_TOKEN');
 if(!token||token.length<32||typeof body.token!=='string'||body.token!==token||!endpoint||!viewToken)return json_({ok:false,error:'forbidden'});
 return json_({ok:true,endpoint,viewToken,boardFileId:id});
}
function doGet(e) {
 try {
  const {p,id}=config_();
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
  if(body?.action==='magic')return magic_(p,id,body);
  if(body?.action==='read'){const m=p.getProperty('MAGIC_TOKEN');if(!m||body.token!==m)return json_({ok:false,error:'forbidden'});const cur=loadBoard_(p,id);return json_({ok:true,rev:cur.rev,board:cur.board});}
  if(body?.action==='auth'){try{return auth_(p,id,body);}catch(err){return json_({ok:false,error:String(err&&err.message||err)});}}
  if(body?.action==='read_view'){
   const viewToken=p.getProperty('VIEW_TOKEN');
   if(!viewToken||viewToken.length<32||body.token!==viewToken)return json_({ok:false,error:'forbidden'});
   const cur=loadBoard_(p,id);
   if(body.after===cur.rev)return json_({ok:true,rev:cur.rev,unchanged:true});
   return json_({ok:true,rev:cur.rev,board:cur.board,serverTime:Date.now()});
  }
  if(body?.action==='write_view'){
   const viewToken=p.getProperty('VIEW_TOKEN');
   if(!viewToken||viewToken.length<32||body.token!==viewToken)return json_({ok:false,error:'forbidden'});
   const board=validate_(body.board);
   lock=LockService.getScriptLock();if(!lock.tryLock(1500))return json_({ok:false,error:'busy'});
   const rev=String(Date.now());
   saveBoard_(p,rev,board);
   return json_({ok:true,rev});
  }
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
