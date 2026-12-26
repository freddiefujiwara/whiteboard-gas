import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
const source=readFileSync('Code.js','utf8');
const token='history-view-token'.repeat(3),hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const board=text=>({schema:1,demo:true,orientation:'portrait',objects:[{id:'t',type:'text',x:10,y:10,w:100,h:20,color:'#214267',text}]});
const index='whiteboard_history_index',deleted=id=>'whiteboard_history_deleted_'+id,pending='whiteboard_pending_post';
function fixture(values={},options={}){
 const properties={SYNTHETIC_DEMO_ENABLED:'true',BOARD_JSON_FILE_ID:'seed',VIEW_TOKEN:token,...values};
 const files=new Map();let locks=0,n=0;
 const owner={getEmail:()=> 'owner@example.invalid'};
 const context=vm.createContext({ContentService:{MimeType:{JSON:'json'},createTextOutput:s=>({setMimeType:()=>JSON.parse(s)})},PropertiesService:{getScriptProperties:()=>({getProperty:k=>properties[k],setProperties:()=>assert.fail('read-only route wrote properties')})},
  DriveApp:{Access:{PRIVATE:'PRIVATE'},getFileById:id=>files.get(id),createFolder:()=>assert.fail('read-only route created folder')},
  Utilities:{DigestAlgorithm:{SHA_256:'sha'},Charset:{UTF_8:'UTF-8'},computeDigest:(_,s)=>[...createHash('sha256').update(s).digest()]},
  LockService:{getScriptLock:()=>({tryLock:()=>{locks++;return !options.busy;},releaseLock:()=>{}})}});
 new vm.Script(source,{filename:process.cwd()+'/Code.js'}).runInContext(context);
 function file(b){
  const id='file-'+(++n),f={raw:JSON.stringify(b),isTrashed:()=>false,getSharingAccess:()=> 'PRIVATE',getViewers:()=>[],getEditors:()=>[],getOwner:()=>owner,getBlob:()=>({getDataAsString:()=>f.raw})};
  files.set(id,f);return {id,f};
 }
 function seed(b,{id=hash(b),rev='10',inserted,edited=false}={}){
  const {id:fileId,f}=file(b),entry={id,rev,...(inserted?{inserted}:{}),...(edited?{contentId:hash(b)}:{})};
  properties[index]=JSON.stringify([...(JSON.parse(properties[index]||'[]').filter(e=>e.id!==id)),{...entry,fileId}]);
  return {entry,f};
 }
 const post=(action,fields={},t=token)=>context.doPost({postData:{contents:JSON.stringify({action,token:t,...fields})}});
 return {properties,post,file,seed,locks:()=>locks};
}
test('compatibility history reads preserve stable URL, insertion, revision and edited body',()=>{
 const s=fixture();assert.deepEqual(s.post('history_list'),{ok:true,entries:[]});
 for(const action of ['history_list','history_get'])assert.equal(s.post(action,{},'wrong').error,'forbidden');
 for(const value of [null,'','short'])assert.equal(fixture({VIEW_TOKEN:value}).post('history_list',{},value).error,'forbidden');
 const first=s.seed(board('first'),{rev:'9',inserted:true}),second=s.seed(board('second'),{rev:'10'});
 const edited=s.seed(board('changed'),{id:first.entry.id,rev:first.entry.rev,inserted:true,edited:true});
 assert.deepEqual(s.post('history_get',{id:first.entry.id}).entry,{...edited.entry,board:board('changed')});
 assert.deepEqual(s.post('history_get',{id:first.entry.id,edit:true}),{ok:true,entry:{...edited.entry,board:board('changed')}});
 assert.equal(s.post('history_get',{id:second.entry.id}).entry.board.orientation,'portrait');
 assert.deepEqual(s.post('history_list').entries,[second.entry,edited.entry]);
 for(const ids of [null,'bad',Array(21).fill(first.entry.id),['bad']])assert.equal(s.post('history_list',{knownIds:ids}).error,'invalid ids');
 for(const id of ['bad',1])assert.equal(s.post('history_get',{id}).error,'invalid id');
 assert.equal(s.post('history_get',{id:'0'.repeat(64)}).error,'not found');
 s.properties[deleted(first.entry.id)]='1';
 assert.deepEqual(s.post('history_list',{knownIds:[first.entry.id,second.entry.id]}).deletedIds,[first.entry.id]);
 assert.equal(s.post('history_get',{id:first.entry.id}).error,'not found');
 assert.equal(s.properties.board_meta,undefined);assert.equal(s.locks(),0);
});
test('legacy snapshots fail closed on sharing, corrupt bodies and malformed data',()=>{
 const s=fixture(),{entry,f}=s.seed(board('private'));
 const get=()=>s.post('history_get',{id:entry.id,edit:true});
 for(const [k,v] of [['isTrashed',true],['getSharingAccess','ANYONE'],['getViewers',[{getEmail:()=> 'outsider@example.invalid'}]],['getEditors',[{getEmail:()=> 'outsider@example.invalid'}]]]){
  const original=f[k];f[k]=()=>v;assert.equal(get().error,'not found');f[k]=original;
 }
 f.getEditors=()=>[{getEmail:()=> 'owner@example.invalid'}];assert.equal(get().ok,true);
 f.raw=JSON.stringify(board('tampered'));assert.equal(get().error,'invalid snapshot');
 f.raw='invalid JSON';assert.equal(get().error,'invalid request');
});
test('legacy history readers try one fresh pointer and never return a concurrently deleted board',()=>{
 for(const loseOldFile of [false,true]){
  const options={busy:true},s=fixture({},options),initial=s.seed(board('before')),read=initial.f.getBlob;
  let edited;
  initial.f.getBlob=()=>{edited=s.seed(board('after'),{id:initial.entry.id,rev:initial.entry.rev,edited:true});if(loseOldFile)throw Error('old file unavailable');return read();};
  assert.deepEqual(s.post('history_get',{id:initial.entry.id,edit:true}),{ok:true,entry:{...edited.entry,board:board('after')}});
  assert.equal(s.locks(),0);
 }
 const s=fixture(),initial=s.seed(board('before')),read=initial.f.getBlob,id=initial.entry.id;
 initial.f.getBlob=()=>{s.properties[deleted(id)]='1';return read();};
 assert.equal(s.post('history_get',{id}).error,'not found');
 delete s.properties[deleted(id)];
 const first=s.seed(board('new'));
 first.f.getBlob=()=>{
  first.f.getBlob=()=>({getDataAsString:()=>first.f.raw});
  const second=s.seed(board('middle'),{id:first.entry.id,edited:true});
  second.f.getBlob=()=>{
   s.seed(board('last'),{id:first.entry.id,edited:true});return {getDataAsString:()=>second.f.raw};
  };
  return {getDataAsString:()=>first.f.raw};
 };
 assert.equal(s.post('history_get',{id:first.entry.id}).error,'busy');
 assert.equal(s.post('history_get',{id:first.entry.id}).entry.board.objects[0].text,'last');
});
test('legacy pending compatibility can only read pre-existing private verified data',()=>{
 const s=fixture(),b=board('pending'),postId='a'.repeat(36),submittedAt=1234;
 for(const value of [null,'','short'])assert.equal(fixture({VIEW_TOKEN:value}).post('fallback_get',{},value).error,'forbidden');
 assert.equal(s.post('fallback_get',{},'wrong').error,'forbidden');
 assert.equal(fixture({}, {busy:true}).post('fallback_get').error,'busy');
 assert.deepEqual(s.post('fallback_get'),{ok:true,pending:null});
 s.properties[pending]=JSON.stringify({postId});assert.deepEqual(s.post('fallback_get'),{ok:true,pending:null});
 const {id:fileId,f}=s.file(b),given={fileId,postId,submittedAt,hash:hash(b)};
 s.properties[pending]=JSON.stringify(given);
 assert.deepEqual(s.post('fallback_get'),{ok:true,pending:{postId,submittedAt,board:b}});
 for(const action of ['publish_fallback','fallback_ack'])assert.equal(s.post(action,{postId,submittedAt,board:b}).error,'legacy writer fenced');
 assert.deepEqual(JSON.parse(s.properties[pending]),given);
 f.raw=JSON.stringify(board('tampered'));assert.equal(s.post('fallback_get').error,'invalid request');
 f.raw=JSON.stringify(b);f.getSharingAccess=()=> 'ANYONE';assert.equal(s.post('fallback_get').error,'invalid request');
});
