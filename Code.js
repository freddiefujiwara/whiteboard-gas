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
 const seen=new Set();
 return {schema:1,demo:true,objects:s.objects.map(o=>{
  if(!o||typeof o.id!=='string'||!/^[\w-]{1,40}$/.test(o.id)||seen.has(o.id)||!['rect','text','line','image'].includes(o.type))throw Error('invalid object');
  seen.add(o.id);
  const {id,type,x,y,w,h,color='#214267',text='',src}=o;
  const ns=[x,y,w,h];if(ns.some(n=>typeof n!=='number'||!Number.isFinite(n)||n<0||n>1800)||w<=0||h<=0||!/^#[0-9a-f]{6}$/i.test(color)||typeof text!=='string'||text.length>200)throw Error('invalid geometry');
  if(type==='image'&&(typeof src!=='string'||src.length>120000||!/^data:image\/(png|jpeg|webp);base64,[0-9A-Za-z+/]+=*$/.test(src)))throw Error('invalid image');
  return {id,type,x,y,w,h,color,text,...(type==='image'?{src}:{})};
 })};
}
function doGet(e) {
 try {
  const {id}=config_(), f=storage_(id), v=version_(f);
  if(e?.parameter?.after===v)return json_({ok:true,rev:v,unchanged:true});
  const raw=f.getBlob().getDataAsString('UTF-8');
  if(raw.length>200000)throw Error('board too large');
  const board=validate_(JSON.parse(raw));
  // If Drive changed during this read, leave the revision to the next poll.
  if(version_(f)!==v)return json_({ok:true,retry:true});
  return json_({ok:true,rev:v,board,serverTime:Date.now()});
 } catch (_) {return json_({ok:false,error:'試作ボードを読み込めません。'});}
}
function doPost(e) {
 let lock; try {
  const {p,id}=config_(), raw=e?.postData?.contents;
  if(!raw||raw.length>220000)return json_({ok:false,error:'invalid request'});
  const body=JSON.parse(raw), key=p.getProperty('BOARD_WRITE_KEY');
  if(!key||key.length<32||typeof body.key!=='string'||body.key!==key)return json_({ok:false,error:'forbidden'});
  const board=validate_(body.board);
  lock=LockService.getScriptLock();if(!lock.tryLock(1500))return json_({ok:false,error:'busy'});
  const f=storage_(id);
  if(typeof body.rev!=='string'||body.rev!==version_(f))return json_({ok:false,error:'conflict'});
  f.setContent(JSON.stringify(board));
  return json_({ok:true,rev:version_(f)});
 } catch (_) {return json_({ok:false,error:'invalid request'});}finally{if(lock?.hasLock())lock.releaseLock();}
}
