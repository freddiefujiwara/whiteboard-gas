import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
const source=readFileSync('Code.js','utf8');
const token='history-view-token'.repeat(3);
const board=t=>({schema:1,demo:true,orientation:'portrait',objects:[{id:'t',type:'text',x:10,y:10,w:100,h:20,text:t}]});
function fixture(opts={}){
 const values={SYNTHETIC_DEMO_ENABLED:'true',BOARD_JSON_FILE_ID:'seed',VIEW_TOKEN:token,...opts.values};
 const props={getProperty:k=>values[k],setProperties:o=>{if(opts.failIndex&&o.whiteboard_history_index)throw Error('failed index write');return Object.assign(values,o);}};
 const files=new Map();let allocated=0,folders=0,releases=0;let held=false;
 const owner={getEmail:()=> 'owner@example.invalid'};
 function privateResource(extra={}){return {isTrashed:()=>!!extra.trashed,getSharingAccess:()=>extra.shared?'ANYONE':'PRIVATE',getViewers:()=>extra.viewers?[{getEmail:()=> 'other@example.invalid'}]:[],getEditors:()=>extra.editors?[{getEmail:()=> 'other@example.invalid'}]:[],getOwner:()=>owner,...extra};}
 const folder=privateResource({getId:()=> 'folder',createFile:(name,raw,mime)=>{
  assert.equal(mime,'application/json');assert.match(name,/^(?:[0-9a-f]{64}|pending-[0-9a-f-]{36})\.json$/);
  const id='file-'+(++allocated),file=privateResource({getId:()=>id,raw,name,trashed:false,getBlob:()=>({getDataAsString:()=>file.raw}),isTrashed:()=>file.trashed,setTrashed:v=>{if(opts.trashFailure)throw Error('trash');file.trashed=v;}});
  files.set(id,file);return file;
 }});
 const context=vm.createContext({...(opts.Date?{Date:opts.Date}:{}),ContentService:{MimeType:{JSON:'json'},createTextOutput:s=>({setMimeType:()=>JSON.parse(s)})},PropertiesService:{getScriptProperties:()=>props},DriveApp:{Access:{PRIVATE:'PRIVATE'},createFolder:name=>{assert.equal(name,'whiteboard-private-history');folders++;return folder;},getFolderById:id=>{assert.equal(id,'folder');return folder;},getFileById:id=>files.get(id)},Utilities:{getUuid:randomUUID,DigestAlgorithm:{SHA_256:'sha'},Charset:{UTF_8:'UTF-8'},computeDigest:(_,s)=>[...createHash('sha256').update(s).digest()].map(x=>x>127?x-256:x)},LockService:{getScriptLock:()=>{let owned=false;return {tryLock:()=>{opts.beforeLock?.();if(opts.busy||held)return false;held=owned=true;return true;},hasLock:()=>owned,releaseLock:()=>{assert.equal(owned,true);held=owned=false;releases++;}};}}});
 new vm.Script(source,{filename:process.cwd()+'/Code.js'}).runInContext(context);
 const post=(action,payload={},t=token)=>context.doPost({postData:{contents:JSON.stringify({action,token:t,...payload})}});
 return {post,files,folder,values,allocated:()=>allocated,folders:()=>folders,releases:()=>releases};
}
test('authenticated history round trip, no current board changes, stable duplicate and private metadata',()=>{
 const s=fixture();assert.deepEqual(s.post('history_list'),{ok:true,entries:[]});
 for(const action of ['history_list','history_get','history_put'])assert.equal(s.post(action,{},'wrong').error,'forbidden');
 for(const x of ['', 'short'])assert.equal(fixture({values:{VIEW_TOKEN:x}}).post('history_list',{},x).error,'forbidden');
 const first=s.post('history_put',{rev:'10',board:board('a')});assert.equal(first.ok,true);assert.equal(first.retained,true);assert.match(first.entry.id,/^[0-9a-f]{64}$/);
 assert.equal(s.folders(),1);assert.equal(s.allocated(),1);assert.equal(s.releases(),1);
 const second=s.post('history_put',{rev:'11',board:board('a')});assert.deepEqual(second,first);assert.equal(s.allocated(),1);
 const original=s.post('history_put',{rev:'9',board:board('a')});assert.equal(original.entry.rev,'9');
 const fetched=s.post('history_get',{id:first.entry.id});assert.equal(fetched.entry.board.orientation,'portrait');assert.equal(fetched.entry.board.objects[0].text,'a');
 assert.deepEqual(s.post('history_list').entries,[{id:first.entry.id,rev:'9'}]);assert.equal(s.values.board_meta,undefined);
 assert.equal(s.post('history_get',{id:'bad'}).error,'invalid id');assert.equal(s.post('history_get',{id:1}).error,'invalid id');assert.equal(s.post('history_get',{id:'0'.repeat(64)}).error,'not found');
 for(const rev of [null,'x','0','1'.repeat(14)])assert.equal(s.post('history_put',{rev,board:board('x')}).error,'invalid revision');
 assert.equal(s.post('history_put',{rev:'20',board:{...board('x'),demo:false}}).error,'invalid request');
 assert.equal(fixture({busy:true}).post('history_put',{rev:'20',board:board('x')}).error,'busy');
});
test('staging CIT fixture A → B → A: current revision advances, archive URL and position do not',()=>{
 let now=1800000000000;
 const magic='synthetic-magic-token'.repeat(2);
 const s=fixture({Date:class extends Date{static now(){return now;}},values:{MAGIC_TOKEN:magic}});
 const shape=(id,type,x,y,w,h,color,text='')=>({id,type,x,y,w,h,color,text});
 const demo=(title,revision)=>({schema:1,demo:true,objects:[
  shape('bg','rect',0,0,1200,675,'#ffffff'),
  shape('box','rect',60,60,1080,220,'#f4f4f4'),
  shape('title','text',90,100,1000,40,'#111111',title),
  shape('sub','text',90,170,1000,24,'#bf0000',`staging only / run 1800000000000 / revision ${revision}`),
 ]});
 const a=demo('CIT staging board',1),b=demo('CIT staging board updated',2),seed=demo('synthetic original',0);
 s.values.board_meta=JSON.stringify({rev:String(now),chunks:1});
 s.values.board_chunk_0=JSON.stringify(seed);
 const saveAndArchive=(input)=>{
  now+=5000;
  const {rev}=s.post(undefined,{key:magic,board:input});
  assert.equal(rev,String(now));
  assert.deepEqual(s.post('read',{token:magic}),{ok:true,rev,board:input});
  const result=s.post('history_put',{rev,board:input});
  assert.equal(result.ok,true);
  return result.entry;
 };
 const first=saveAndArchive(a),second=saveAndArchive(b),again=saveAndArchive(a);
 assert.deepEqual(again,first);
 assert.equal(s.allocated(),2);
 assert.deepEqual(s.post('history_list').entries,[second,first]);
 assert.deepEqual(s.post('history_get',{id:first.id}).entry.board,a);
 assert.deepEqual(s.post('history_get',{id:second.id}).entry.board,b);
 assert.equal(s.post(undefined,{key:magic,board:seed}).ok,true);
 assert.deepEqual(s.post('read',{token:magic}).board,seed);
});

test('retention is deterministic by revision and id, older upload is not stored, obsolete app files are trashed',()=>{
 const s=fixture();let first;for(let i=1;i<=20;i++){const r=s.post('history_put',{rev:String(i),board:board('b'+i)});if(i===1)first=r.entry.id;}
 const last=s.post('history_put',{rev:'21',board:board('b21')});assert.equal(last.retained,true);
 const list=s.post('history_list').entries;assert.equal(list.length,20);assert.equal(list[0].id,last.entry.id);assert.equal(list.at(-1).rev,'2');
 assert.equal(s.post('history_get',{id:first}).error,'not found');assert.equal(s.files.get('file-1').trashed,true);
 const old=s.post('history_put',{rev:'1',board:board('late old')});assert.equal(old.retained,false);assert.equal(s.allocated(),21);
 const eq=fixture();const a=eq.post('history_put',{rev:'1',board:board('a')});const b=eq.post('history_put',{rev:'1',board:board('b')});assert.deepEqual(eq.post('history_list').entries.map(e=>e.id),[a.entry.id,b.entry.id].sort());
 const fail=fixture({trashFailure:true});for(let i=1;i<=21;i++)assert.equal(fail.post('history_put',{rev:String(i),board:board('b'+i)}).ok,true);assert.equal(fail.post('history_list').entries.length,20);
});
test('history fails closed on nonprivate folders or snapshots, corrupt content',()=>{
 const s=fixture();const e=s.post('history_put',{rev:'1',board:board('a')}).entry;const f=s.files.get('file-1');
 for(const [key,fn] of [['isTrashed',()=>true],['getSharingAccess',()=> 'ANYONE'],['getViewers',()=>[{getEmail:()=> 'other@example.invalid'}]],['getEditors',()=>[{getEmail:()=> 'other@example.invalid'}]]]){const original=s.folder[key];s.folder[key]=fn;assert.equal(s.post('history_put',{rev:'2',board:board('b')}).error,'invalid request');s.folder[key]=original;}
 for(const [key,fn] of [['isTrashed',()=>true],['getSharingAccess',()=> 'ANYONE'],['getViewers',()=>[{getEmail:()=> 'other@example.invalid'}]],['getEditors',()=>[{getEmail:()=> 'other@example.invalid'}]]]){const original=f[key];f[key]=fn;assert.equal(s.post('history_get',{id:e.id}).error,'not found');f[key]=original;}
 f.getEditors=()=>[{getEmail:()=> 'owner@example.invalid'}];assert.equal(s.post('history_get',{id:e.id}).ok,true);
 f.raw=JSON.stringify(board('tampered'));assert.equal(s.post('history_get',{id:e.id}).error,'invalid snapshot');
});

test('explicit fallback is private, idempotent and never writes live GAS board',()=>{
 const s=fixture(),t=Date.now()-1000,id='a'.repeat(36),id2='b'.repeat(36),b=board('first'),p={postId:id,submittedAt:t,board:b};
 for(const action of ['publish_fallback','fallback_get','fallback_ack'])assert.equal(s.post(action,{},'wrong').error,'forbidden');
 assert.deepEqual(s.post('fallback_get'),{ok:true,pending:null});assert.equal(s.post('publish_fallback',{}).error,'invalid post');
 for(const submittedAt of [0,1.5,Date.now()+100000])assert.equal(s.post('publish_fallback',{...p,submittedAt}).error,'invalid post');
 assert.equal(fixture({busy:true}).post('publish_fallback',p).error,'busy');
 assert.deepEqual(s.post('publish_fallback',p),{ok:true,queued:true});assert.equal(s.allocated(),1);
 assert.deepEqual(s.post('publish_fallback',p),{ok:true,queued:true,duplicate:true});assert.equal(s.allocated(),1);
 assert.equal(s.post('publish_fallback',{...p,board:board('conflict')}).error,'post id conflict');
 assert.equal(s.post('publish_fallback',{...p,submittedAt:t+1}).error,'post id conflict');
 const get=s.post('fallback_get');assert.equal(get.pending.board.objects[0].text,'first');assert.equal(get.pending.postId,id);assert.equal(get.pending.submittedAt,t);
 const f=s.files.get('file-1');f.raw=JSON.stringify(board('tampered'));assert.equal(s.post('fallback_get').ok,false);f.raw=JSON.stringify(get.pending.board);
 f.getSharingAccess=()=> 'ANYONE';assert.equal(s.post('fallback_get').ok,false);f.getSharingAccess=()=> 'PRIVATE';
 assert.equal(s.post('publish_fallback',{...p,postId:id2,submittedAt:t-1}).superseded,true);
 assert.equal(s.post('fallback_ack',{postId:id2}).cleared,false);
 assert.equal(s.post('publish_fallback',{...p,postId:id2,submittedAt:t+1,board:board('new')}).queued,true);assert.equal(f.trashed,true);
 assert.equal(s.post('fallback_ack',{postId:id}).cleared,false);
 assert.equal(s.post('fallback_ack',{postId:id2}).cleared,true);assert.equal(s.files.get('file-2').trashed,true);
 assert.deepEqual(s.post('fallback_get'),{ok:true,pending:null});assert.equal(s.post('fallback_ack',{postId:id2}).cleared,false);
 assert.equal(s.post('publish_fallback',{...p,postId:id2,submittedAt:t+1,board:board('new')}).queued,false);
 assert.equal(s.post('publish_fallback',p).superseded,true);assert.equal(s.values.board_meta,undefined);
 const fail=fixture({trashFailure:true});assert.equal(fail.post('publish_fallback',p).queued,true);assert.equal(fail.post('publish_fallback',{...p,postId:id2,submittedAt:t+1}).queued,true);assert.equal(fail.post('fallback_ack',{postId:id2}).cleared,true);
 for(const value of ['', 'short'])assert.equal(fixture({values:{VIEW_TOKEN:value}}).post('fallback_get',{},value).error,'forbidden');
});

test('delete is authenticated, idempotent, propagated and prevents stale reupload',()=>{
 const s=fixture();const one=s.post('history_put',{rev:'10',board:board('delete')}).entry;
 const two=s.post('history_put',{rev:'11',board:board('keep')}).entry;
 assert.equal(s.post('history_delete',{id:one.id},'wrong').error,'forbidden');
 assert.equal(s.post('history_delete',{id:'bad'}).error,'invalid id');
 assert.equal(s.post('history_delete',{id:'0'.repeat(64)}).deleted,true);
 assert.equal(s.post('history_list',{knownIds:'bad'}).error,'invalid ids');
 assert.equal(s.post('history_list',{knownIds:Array(21).fill(one.id)}).error,'invalid ids');
 assert.equal(s.post('history_list',{knownIds:['bad']}).error,'invalid ids');
 assert.deepEqual(s.post('history_delete',{id:one.id}),{ok:true,deleted:true});
 assert.deepEqual(s.post('history_delete',{id:one.id}),{ok:true,deleted:true});
 assert.deepEqual(s.post('history_list',{knownIds:[one.id,two.id]}),{ok:true,entries:[two],deletedIds:[one.id]});
 assert.equal(s.post('history_get',{id:one.id}).error,'not found');
 assert.equal(s.post('history_put',{rev:'12',board:board('delete')}).deleted,true);
 assert.equal(s.allocated(),2);assert.equal(s.files.get('file-1').trashed,true);
 assert.equal(s.values.board_meta,undefined);
 const busy=fixture({busy:true});assert.equal(busy.post('history_delete',{id:one.id}).error,'busy');
 const fail=fixture({trashFailure:true});const x=fail.post('history_put',{rev:'1',board:board('x')}).entry;
 assert.equal(fail.post('history_delete',{id:x.id}).ok,true);assert.equal(fail.post('history_get',{id:x.id}).error,'not found');
});
test('insert_history adds to history without touching live board',()=>{
 const s=fixture({values:{BOARD_WRITE_KEY:'w'.repeat(40),MAGIC_TOKEN:'m'.repeat(40)}});
 const r=s.post('insert_history',{board:board('ins1')});
 assert.equal(r.ok,true);assert.equal(r.inserted,true);assert.equal(r.entry.inserted,true);
 const r2=s.post('insert_history',{board:board('ins2')});
 assert.ok(Number(r2.entry.rev)>Number(r.entry.rev));
 assert.deepEqual(s.post('history_list').entries.map(e=>e.inserted),[true,true]);
 assert.equal(s.post('history_get',{id:r.entry.id}).entry.inserted,true);
 assert.equal(s.values.board_meta,undefined);
 // write-key auth for AI-side insertion, wrong key rejected
 const byKey=s.post('insert_history',{board:board('ins3'),key:'w'.repeat(40)},'wrong');
 assert.equal(byKey.ok,true);
 assert.equal(s.post('insert_history',{board:board('x'),key:'bad'},'wrong').error,'forbidden');
 // re-inserting an existing figure moves it to the inserted side
 const again=s.post('insert_history',{board:board('ins1')});
 assert.equal(again.entry.id,r.entry.id);assert.ok(Number(again.entry.rev)>Number(r2.entry.rev));
});

test('insert via magic key and history_put keeps inserted flag',()=>{
 const s=fixture({values:{MAGIC_TOKEN:'m'.repeat(40)}});
 const r=s.post('insert_history',{board:board('magic ins'),key:'m'.repeat(40)},'wrong');
 assert.equal(r.ok,true);
 const put=s.post('history_put',{rev:r.entry.rev,board:board('magic ins'),inserted:true});
 assert.equal(put.entry.inserted,true);
});
test('insert auth branches and flag upgrade on existing entry',()=>{
 const s=fixture({values:{BOARD_WRITE_KEY:'short',MAGIC_TOKEN:'m'.repeat(40)}});
 assert.equal(s.post('insert_history',{board:board('a'),key:123},'wrong').error,'forbidden');
 assert.equal(s.post('insert_history',{board:board('a'),key:'m'.repeat(40)},'wrong').ok,true);
 const t=fixture();
 const e=t.post('history_put',{rev:'10',board:board('up')}).entry;
 assert.equal(e.inserted,undefined);
 const up=t.post('history_put',{rev:'10',board:board('up'),inserted:true});
 assert.equal(up.entry.inserted,true);
 assert.equal(t.post('history_put',{rev:'10',board:board('up')}).entry.inserted,true);
});


test('update preserves legacy URL, order and insert flag; verifies new content and stale writers',()=>{
 const s=fixture({values:{BOARD_WRITE_KEY:'w'.repeat(40),MAGIC_TOKEN:'m'.repeat(40)}});
 const b=s.post('insert_history',{board:board('old')}).entry;
 const a=s.post('history_put',{rev:'10',board:board('earlier')}).entry;
 const params={id:b.id,expectedContentId:b.id,board:board('new')};
 for(const key of ['w'.repeat(40),'m'.repeat(40)])assert.equal(s.post('history_update',{...params,key},'wrong').error,'forbidden');
 assert.equal(s.post('history_update',{...params,id:'bad'}).error,'invalid id');
 assert.equal(s.post('history_update',{...params,expectedContentId:'bad'}).error,'invalid content id');
 assert.equal(s.post('history_update',{...params,id:'0'.repeat(64)}).error,'not found');
 assert.equal(s.post('history_update',{...params,board:{}}).error,'invalid request');
 assert.equal(s.post('history_get',{id:b.id,edit:true}).editable,true);
 assert.equal(s.post('history_get',{id:b.id}).editable,undefined);
 assert.deepEqual(s.post('history_update',{...params,board:board('old')}).entry,b);
 const updated=s.post('history_update',params).entry;
 assert.equal(updated.id,b.id);assert.equal(updated.rev,b.rev);assert.equal(updated.inserted,b.inserted);assert.notEqual(updated.contentId,b.id);
 assert.equal(s.files.get('file-1').trashed,true);assert.equal(s.values.board_meta,undefined);
 assert.deepEqual(s.post('history_list').entries,[updated,a]);
 const fetched=s.post('history_get',{id:b.id}).entry;
 assert.equal(fetched.board.objects[0].text,'new');assert.equal(fetched.contentId,updated.contentId);
 assert.deepEqual(s.post('history_update',params).entry,updated);assert.equal(s.allocated(),3);
 assert.equal(s.post('history_update',{...params,board:board('conflict')}).error,'history conflict');
 assert.equal(s.post('history_put',{rev:'1',board:board('old')}).entry.rev,b.rev);
 assert.equal(s.post('insert_history',{board:board('old')}).error,'history id already in use');
 const reverted=s.post('history_update',{...params,expectedContentId:updated.contentId,board:board('old')}).entry;
 assert.equal(reverted.contentId,b.id);assert.equal(reverted.rev,b.rev);
 assert.equal(s.post('history_delete',{id:b.id}).deleted,true);
 assert.equal(s.post('history_update',params).error,'not found');
 assert.equal(s.post('history_put',{rev:'10',board:board('old')}).deleted,true);
});

test('update rejects a nonprivate or corrupt snapshot and a failed index change preserves the last version',()=>{
 const o={},s=fixture(o),a=s.post('history_put',{rev:'10',board:board('old')}).entry;
 const params={id:a.id,expectedContentId:a.id,board:board('update')};
 const f=s.files.get('file-1'),original=f.raw;
 f.raw=JSON.stringify(board('broken'));assert.equal(s.post('history_update',params).error,'invalid snapshot');
 f.raw=original;f.getSharingAccess=()=> 'ANYONE';assert.equal(s.post('history_update',params).error,'not found');
 f.getSharingAccess=()=> 'PRIVATE';o.failIndex=true;
 assert.equal(s.post('history_update',params).ok,false);assert.equal(s.files.get('file-2').trashed,true);
 assert.equal(s.post('history_get',{id:a.id}).entry.board.objects[0].text,'old');
 o.trashFailure=true;assert.equal(s.post('history_update',params).ok,false);
 o.failIndex=false;assert.equal(s.post('history_update',params).ok,true);
 assert.equal(s.post('history_get',{id:a.id}).entry.board.objects[0].text,'update');
 assert.equal(fixture({busy:true}).post('history_update',params).error,'busy');
});


test('ordinary history read does not hold or wait for the writer lock',()=>{
 const opts={},s=fixture(opts),{id}=s.post('history_put',{rev:'10',board:board('before')}).entry;
 const releases=s.releases();opts.busy=true;
 const r=s.post('history_get',{id,edit:true});assert.equal(r.ok,true);assert.equal(r.editable,true);
 assert.equal(r.entry.board.objects[0].text,'before');assert.equal(s.releases(),releases);
 assert.equal(s.post('history_delete',{id}).error,'busy');
 assert.equal(s.post('history_update',{id,expectedContentId:id,board:board('try')}).error,'busy');
 assert.equal(s.post('history_get',{id}).ok,true);
});

test('a swap during Drive read returns only the newly verified pointer, even if the old Drive read throws',()=>{
 for(const loseOldFile of [false,true]){
  const s=fixture(),before=s.post('history_put',{rev:'10',board:board('before')}).entry;
  const old=s.files.get('file-1'),getBlob=old.getBlob;
  let after;
  old.getBlob=()=>{
   old.getBlob=getBlob;
   after=s.post('history_update',{id:before.id,expectedContentId:before.id,board:board('after')});
   assert.equal(after.ok,true);assert.equal(old.trashed,true);
   if(loseOldFile)throw Error('old file unavailable');
   return getBlob();
  };
  const r=s.post('history_get',{id:before.id,edit:true});
  const expected=board('after');expected.objects[0].color='#214267';
  assert.deepEqual(r,{ok:true,editable:true,entry:{...after.entry,board:expected}});
  assert.equal(r.entry.rev,before.rev);assert.equal(r.entry.id,before.id);
 }
});

test('deleted history is not returned from an in-flight Drive read; unstable pointers fail closed',()=>{
 const removed=fixture(),{id}=removed.post('history_put',{rev:'10',board:board('remove')}).entry;
 const old=removed.files.get('file-1'),read=old.getBlob;
 old.getBlob=()=>{assert.equal(removed.post('history_delete',{id}).deleted,true);return read();};
 assert.deepEqual(removed.post('history_get',{id}),{ok:false,error:'not found'});
 const s=fixture(),first=s.post('history_put',{rev:'10',board:board('before')}).entry;
 function swapOnRead(fileId,expected,newTitle,onUpdated){
  const file=s.files.get(fileId),getBlob=file.getBlob;
  file.getBlob=()=>{
   file.getBlob=getBlob;
   const swapped=s.post('history_update',{id:first.id,expectedContentId:expected,board:board(newTitle)});
   assert.equal(swapped.ok,true);
   onUpdated?.(swapped.entry.contentId);
   return getBlob();
  };
 }
 swapOnRead('file-1',first.id,'middle',middle=>swapOnRead('file-2',middle,'latest'));
 assert.deepEqual(s.post('history_get',{id:first.id}),{ok:false,error:'busy'});
 assert.equal(s.post('history_get',{id:first.id}).entry.board.objects[0].text,'latest');
 s.files.get('file-3').getBlob=()=>{throw Error('stable corrupt Drive object');};
 assert.deepEqual(s.post('history_get',{id:first.id}),{ok:false,error:'invalid request'});
});

const prepareParams=(t,rev='21')=>{
 const input=board(t),canonical=board(t);
 // Match validate_ ordering and defaults, as the distributor does.
 canonical.objects=[{id:'t',type:'text',x:10,y:10,w:100,h:20,color:'#214267',text:t}];
 const id=createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
 return {id,expectedContentId:id,rev,board:input};
};
test('edit preparation verifies digest and permission, creates only an unchanged original, and respects CAS',()=>{
 const opts={values:{BOARD_WRITE_KEY:'w'.repeat(40),MAGIC_TOKEN:'m'.repeat(40)}},s=fixture(opts),p=prepareParams('live');
 for(const key of ['w'.repeat(40),'m'.repeat(40)])assert.equal(s.post('history_prepare_edit',{...p,key},'wrong').error,'forbidden');
 assert.equal(s.allocated(),0);assert.equal(s.folders(),0);
 assert.equal(s.post('history_prepare_edit',{...p,id:'0'.repeat(64)}).error,'invalid id');
 assert.equal(s.post('history_prepare_edit',{...p,expectedContentId:'0'.repeat(64)}).error,'invalid id');
 assert.equal(s.post('history_prepare_edit',{...p,rev:'0'}).error,'invalid revision');
 assert.equal(s.post('history_prepare_edit',{...p,board:{}}).error,'invalid request');
 opts.busy=true;
 assert.equal(s.post('history_prepare_edit',p).error,'busy');assert.equal(s.allocated(),0);
 opts.busy=false;
 const first=s.post('history_prepare_edit',p);
 assert.deepEqual(first,{ok:true,retained:true,entry:{id:p.id,rev:p.rev}});
 assert.deepEqual(s.post('history_prepare_edit',{...p,rev:'1',inserted:true}),first);
 assert.equal(s.allocated(),1);
 const snapshot=s.post('history_get',{id:p.id,edit:true});
 assert.equal(snapshot.editable,true);assert.equal(snapshot.entry.board.objects[0].text,'live');
 const edited=s.post('history_update',{id:p.id,expectedContentId:p.id,board:board('edited')});
 assert.equal(edited.ok,true);assert.equal(edited.entry.id,p.id);assert.equal(edited.entry.rev,p.rev);
 assert.deepEqual(s.post('history_prepare_edit',p),{ok:true,retained:true,entry:edited.entry});
 assert.equal(s.post('history_update',{id:p.id,expectedContentId:p.id,board:board('stale')}).error,'history conflict');
 assert.equal(s.allocated(),2);assert.equal(s.values.board_meta,undefined);
 assert.equal(s.post('history_delete',{id:p.id}).deleted,true);
 const allocations=s.allocated(),index=s.values.whiteboard_history_index;
 assert.equal(s.post('history_prepare_edit',p).error,'history deleted');
 assert.equal(s.allocated(),allocations);assert.equal(s.values.whiteboard_history_index,index);
 assert.equal(s.post('history_get',{id:p.id}).error,'not found');
});

test('a full archive cannot be changed by preparation; normal archive rotation remains unchanged',()=>{
 const s=fixture();
 for(let i=1;i<=20;i++)assert.equal(s.post('history_put',{rev:String(i),board:board('kept'+i)}).retained,true);
 const before=s.post('history_list').entries,index=s.values.whiteboard_history_index,allocations=s.allocated(),releases=s.releases();
 assert.equal(s.post('history_prepare_edit',prepareParams('newest')).error,'history capacity');
 assert.equal(s.releases(),releases+1);
 assert.deepEqual(s.post('history_list').entries,before);assert.equal(s.values.whiteboard_history_index,index);
 assert.equal(s.allocated(),allocations);assert.ok([...s.files.values()].every(f=>!f.trashed));
 // Existing snapshots are still editable at capacity and no timestamp changes.
 const old=prepareParams('kept1','30');
 assert.deepEqual(s.post('history_prepare_edit',old),{ok:true,retained:true,entry:before.at(-1)});
 assert.equal(s.allocated(),allocations);assert.equal(s.values.whiteboard_history_index,index);
 const newest=s.post('history_put',{rev:'21',board:board('ordinary rotation')});
 assert.equal(newest.retained,true);assert.equal(s.post('history_list').entries.length,20);
 assert.equal(s.files.get('file-1').trashed,true);
});

test('edit preparation uses the locked index; a concurrent write fills the last slot first',()=>{
 const opts={},s=fixture(opts);
 for(let i=1;i<=19;i++)s.post('history_put',{rev:String(i),board:board('kept'+i)});
 opts.beforeLock=()=>{
  delete opts.beforeLock;
  assert.equal(s.post('history_put',{rev:'20',board:board('concurrent')}).retained,true);
 };
 const p=prepareParams('current');
 assert.equal(s.post('history_prepare_edit',p).error,'history capacity');assert.equal(s.allocated(),20);
 assert.equal(s.post('history_list').entries.length,20);assert.ok([...s.files.values()].every(f=>!f.trashed));
 assert.equal(s.post('history_get',{id:p.id}).error,'not found');
});

test('edit preparation fails closed for unreadable existing files and failed index commits',()=>{
 const opts={},s=fixture(opts),p=prepareParams('existing');
 s.post('history_prepare_edit',p);
 const original=s.files.get('file-1'),raw=original.raw;
 original.raw=JSON.stringify(board('tampered'));
 assert.equal(s.post('history_prepare_edit',p).error,'invalid snapshot');
 original.raw=raw;original.getSharingAccess=()=> 'ANYONE';
 assert.equal(s.post('history_prepare_edit',p).error,'not found');assert.equal(s.allocated(),1);
 opts.failIndex=true;
 const index=s.values.whiteboard_history_index;
 assert.equal(s.post('history_prepare_edit',prepareParams('failed')).error,'invalid request');
 assert.equal(s.files.get('file-2').trashed,true);assert.equal(original.trashed,false);assert.equal(s.values.whiteboard_history_index,index);
 opts.trashFailure=true;
 assert.equal(s.post('history_prepare_edit',prepareParams('failed again')).error,'invalid request');
 assert.equal(s.values.whiteboard_history_index,index);assert.equal(original.trashed,false);
});

const restoreKey='w'.repeat(40);
test('explicit restore reads a legacy marker without mutations and restores only the original',()=>{
 const opts={values:{BOARD_WRITE_KEY:restoreKey,MAGIC_TOKEN:'m'.repeat(40)}},s=fixture(opts),p={...prepareParams('legacy live'),key:restoreKey};
 const key='whiteboard_history_deleted_'+p.id;
 s.values[key]='1';
 const before={...s.values};
 for(const action of ['history_restore_info','history_restore_live']){
  for(const writeKey of ['w'.repeat(40),'m'.repeat(40)])assert.equal(s.post(action,{...p,key:writeKey},'wrong').error,'forbidden');
 }
 assert.equal(s.post('history_restore_info',{id:'invalid',key:restoreKey}).error,'invalid id');
 assert.deepEqual(s.post('history_restore_info',{id:p.id,key:restoreKey}),{ok:true,tombstone:'1'});
 assert.deepEqual(s.values,before);assert.equal(s.allocated(),0);assert.equal(s.releases(),0);
 assert.equal(s.post('history_prepare_edit',p).error,'history deleted');
 assert.equal(s.post('history_put',p).deleted,true);
 assert.equal(s.post('history_get',{id:p.id}).error,'not found');
 assert.equal(s.post('history_restore_live',{...p}).error,'history restore changed');
 assert.equal(s.post('history_restore_live',{...p,expectedTombstone:'wrong'}).error,'history restore changed');
 assert.equal(s.post('history_restore_live',{...p,id:'0'.repeat(64),expectedTombstone:'1'}).error,'invalid id');
 assert.equal(s.post('history_restore_live',{...p,expectedContentId:'0'.repeat(64),expectedTombstone:'1'}).error,'invalid id');
 assert.equal(s.post('history_restore_live',{...p,rev:'0',expectedTombstone:'1'}).error,'invalid revision');
 assert.equal(s.post('history_restore_live',{...p,board:board('draft'),expectedTombstone:'1'}).error,'invalid id');
 assert.equal(s.allocated(),0);assert.deepEqual(s.values,before);
 opts.busy=true;
 assert.equal(s.post('history_restore_live',{...p,expectedTombstone:'1'}).error,'busy');
 opts.busy=false;
 const restored=s.post('history_restore_live',{...p,expectedTombstone:'1',inserted:true});
 assert.deepEqual(restored,{ok:true,retained:true,entry:{id:p.id,rev:p.rev}});
 assert.equal(s.values[key],'');assert.equal(s.allocated(),1);
 assert.equal(s.post('history_get',{id:p.id,edit:true}).editable,true);
 assert.equal(s.post('history_get',{id:p.id}).entry.board.objects[0].text,'legacy live');
 assert.deepEqual(s.post('history_list',{knownIds:[p.id]}),{ok:true,entries:[restored.entry],deletedIds:[]});
 const after={...s.values};
 assert.equal(s.post('history_restore_info',{id:p.id,key:restoreKey}).error,'history restore changed');
 assert.equal(s.post('history_restore_live',{...p,expectedTombstone:'1'}).error,'history restore changed');
 assert.equal(s.allocated(),1);assert.deepEqual(s.values,after);
 assert.equal(s.post('history_update',{id:p.id,expectedContentId:p.id,board:board('new content')}).ok,true);
 assert.equal(s.post('history_restore_live',{...p,expectedTombstone:'1'}).error,'history restore changed');
 assert.equal(s.post('history_get',{id:p.id}).entry.board.objects[0].text,'new content');
 assert.equal(s.values.board_meta,undefined);
});

test('each actual deletion receives a unique generation; stale restore cannot clear newer deletion',()=>{
 const opts={values:{BOARD_WRITE_KEY:restoreKey}},s=fixture(opts),p={...prepareParams('live'),key:restoreKey};
 const marker=()=>s.post('history_restore_info',{id:p.id,key:restoreKey}).tombstone;
 assert.equal(s.post('history_delete',{id:p.id}).deleted,true);
 const first=marker();assert.match(first,/^[0-9a-f-]{36}$/);
 assert.equal(s.post('history_delete',{id:p.id}).deleted,true);assert.equal(marker(),first);
 opts.beforeLock=()=>{
  delete opts.beforeLock;
  assert.equal(s.post('history_restore_live',{...p,expectedTombstone:first}).ok,true);
  assert.equal(s.post('history_delete',{id:p.id}).deleted,true);
 };
 // Another explicitly-authorized recovery and a newer deletion win the lock.
 assert.equal(s.post('history_restore_live',{...p,expectedTombstone:first}).error,'history restore changed');
 const second=marker();assert.notEqual(first,second);
 assert.equal(s.allocated(),1);assert.equal(s.files.get('file-1').trashed,true);
 assert.equal(s.post('history_get',{id:p.id}).error,'not found');
 assert.equal(s.post('history_restore_live',{...p,expectedTombstone:second}).ok,true);
 assert.equal(s.post('history_get',{id:p.id}).entry.board.objects[0].text,'live');
});

test('restore admission refuses full archive and inconsistent or failed state without changing marker',()=>{
 const opts={values:{BOARD_WRITE_KEY:restoreKey}},s=fixture(opts),p={...prepareParams('deleted live'),key:restoreKey};
 const key='whiteboard_history_deleted_'+p.id;
 s.post('history_delete',{id:p.id});const expectedTombstone=s.values[key];
 for(let i=1;i<=19;i++)s.post('history_put',{rev:String(i),board:board('kept'+i)});
 opts.beforeLock=()=>{
  delete opts.beforeLock;
  assert.equal(s.post('history_put',{rev:'20',board:board('concurrent')}).retained,true);
 };
 assert.equal(s.post('history_restore_live',{...p,expectedTombstone}).error,'history capacity');
 assert.equal(s.allocated(),20);assert.equal(s.values[key],expectedTombstone);
 assert.ok([...s.files.values()].every(file=>!file.trashed));
 const fullIndex=s.values.whiteboard_history_index;
 assert.equal(s.post('history_restore_live',{...p,expectedTombstone}).error,'history capacity');
 assert.equal(s.values.whiteboard_history_index,fullIndex);
 // Free a slot through the normal explicit deletion flow.
 const one=s.post('history_list').entries.at(-1);
 s.post('history_delete',{id:one.id});
 const index=s.values.whiteboard_history_index;
 opts.failIndex=true;
 assert.equal(s.post('history_restore_live',{...p,expectedTombstone}).error,'invalid request');
 assert.equal(s.values.whiteboard_history_index,index);assert.equal(s.values[key],expectedTombstone);
 assert.equal(s.files.get('file-21').trashed,true);
 opts.failIndex=false;
 assert.equal(s.post('history_restore_live',{...p,expectedTombstone}).ok,true);
 // Inconsistent marker + present entry fails closed rather than replacing data.
 s.values[key]=expectedTombstone;
 const stableIndex=s.values.whiteboard_history_index;
 assert.equal(s.post('history_restore_live',{...p,expectedTombstone}).error,'history restore changed');
 assert.equal(s.values.whiteboard_history_index,stableIndex);assert.equal(s.allocated(),22);
 assert.equal(s.values[key],expectedTombstone);
});

test('recovery requires a distinct private write key in addition to the valid view token',()=>{
 const magic='m'.repeat(40),p=prepareParams('protected');
 const s=fixture({values:{BOARD_WRITE_KEY:restoreKey,MAGIC_TOKEN:magic}});
 const markerKey='whiteboard_history_deleted_'+p.id;
 s.values[markerKey]='1';
 for(const action of ['history_restore_info','history_restore_live']){
  const payload={...p,expectedTombstone:'1'};
  const index=s.values.whiteboard_history_index;
  for(const key of [undefined,null,42,'wrong',magic,token]){
   assert.equal(s.post(action,{...payload,key}).error,'forbidden');
  }
  assert.equal(s.post(action,{...payload,key:restoreKey},'wrong').error,'forbidden');
  for(const configured of [undefined,'','short',token,magic]){
   s.values.BOARD_WRITE_KEY=configured;
   assert.equal(s.post(action,{...payload,key:configured}).error,'forbidden');
  }
  s.values.BOARD_WRITE_KEY=restoreKey;
  assert.equal(s.values[markerKey],'1');
  assert.equal(s.values.whiteboard_history_index,index);assert.equal(s.allocated(),0);
 }
 assert.deepEqual(s.post('history_restore_info',{id:p.id,key:restoreKey}),{ok:true,tombstone:'1'});
 assert.equal(s.post('history_restore_live',{...p,expectedTombstone:'1',key:restoreKey}).ok,true);
 // Ordinary archive/update APIs continue to accept the view token alone.
 const normal=s.post('history_put',{rev:'1',board:board('other')});assert.equal(normal.ok,true);
 assert.equal(s.post('history_update',{id:normal.entry.id,expectedContentId:normal.entry.id,board:board('other edited')}).ok,true);
});

test('dedicated server recovery key is exclusive, backward compatible, and does not authorize ordinary posting',()=>{
 const magic='m'.repeat(40),postKey='p'.repeat(40),dedicated='d'.repeat(40),p=prepareParams('dedicated restore');
 const s=fixture({values:{BOARD_WRITE_KEY:postKey,HISTORY_RESTORE_KEY:dedicated,MAGIC_TOKEN:magic}});
 const markerKey='whiteboard_history_deleted_'+p.id;s.values[markerKey]='1';
 for(const action of ['history_restore_info','history_restore_live']){
  const payload={...p,expectedTombstone:'1'};
  for(const key of [undefined,null,postKey,magic,token,'wrong']){
   assert.equal(s.post(action,{...payload,key}).error,'forbidden');
  }
  assert.equal(s.post(action,{...payload,key:dedicated},'wrong').error,'forbidden');
  for(const configured of ['', 'short', token, magic]){
   s.values.HISTORY_RESTORE_KEY=configured;
   // A configured but unusable property must not permit the legacy key.
   assert.equal(s.post(action,{...payload,key:postKey}).error,'forbidden');
   assert.equal(s.post(action,{...payload,key:configured}).error,'forbidden');
  }
  s.values.HISTORY_RESTORE_KEY=dedicated;
  assert.equal(s.values[markerKey],'1');assert.equal(s.allocated(),0);
 }
 assert.deepEqual(s.post('history_restore_info',{id:p.id,key:dedicated}),{ok:true,tombstone:'1'});
 // The dedicated key alone is not a general insertion/posting credential.
 assert.equal(s.post('insert_history',{board:board('unauthorized insert'),key:dedicated},'wrong').error,'forbidden');
 assert.equal(s.post('insert_history',{board:board('legacy authorized insert'),key:postKey},'wrong').ok,true);
 // Recovery still works when ordinary posting key is not configured.
 delete s.values.BOARD_WRITE_KEY;
 assert.equal(s.post('history_restore_live',{...p,key:dedicated,expectedTombstone:'1'}).ok,true);
 assert.equal(s.values[markerKey],'');
 // Null models an absent Apps Script property; legacy configured key remains supported.
 const legacy=fixture({values:{BOARD_WRITE_KEY:postKey,HISTORY_RESTORE_KEY:null,MAGIC_TOKEN:magic}});
 legacy.values[markerKey]='1';
 assert.deepEqual(legacy.post('history_restore_info',{id:p.id,key:postKey}),{ok:true,tombstone:'1'});
 assert.equal(legacy.post('history_restore_live',{...p,key:postKey,expectedTombstone:'1'}).ok,true);
});

// Rollout is complete. Stale script properties cannot disable the feature;
// authorization, compare-and-swap, and explicit recovery still apply.
test('history editing and authorized recovery work with the old flag absent or false',()=>{
 for(const legacy of [undefined,'false']){
  const s=fixture({values:{BOARD_WRITE_KEY:restoreKey,...(legacy===undefined?{}:{HISTORY_UPDATE_ENABLED:legacy})}}),p=prepareParams('original');
  assert.equal(s.post('history_prepare_edit',p,'wrong').error,'forbidden');
  assert.equal(s.post('history_prepare_edit',p).ok,true);
  assert.equal(s.post('history_get',{id:p.id,edit:true},'wrong').error,'forbidden');
  assert.equal(s.post('history_get',{id:p.id,edit:true}).editable,true);
  assert.equal(s.post('history_get',{id:p.id}).editable,undefined);
  const edit={id:p.id,expectedContentId:p.id,board:board('edited')};
  assert.equal(s.post('history_update',edit,'wrong').error,'forbidden');
  assert.equal(s.post('history_update',edit).ok,true);
  assert.equal(s.post('history_update',{...edit,board:board('stale')}).error,'history conflict');
  assert.equal(s.post('history_get',{id:p.id}).entry.board.objects[0].text,'edited');
  assert.equal(s.post('history_delete',{id:p.id}).ok,true);
  assert.equal(s.post('history_get',{id:p.id,edit:true}).error,'not found');
  assert.equal(s.post('history_prepare_edit',p).error,'history deleted');
  assert.equal(s.post('history_restore_info',{id:p.id}).error,'forbidden');
  const {tombstone}=s.post('history_restore_info',{id:p.id,key:restoreKey});
  assert.equal(typeof tombstone,'string');
  assert.equal(s.post('history_restore_live',{...p,expectedTombstone:tombstone}).error,'forbidden');
  assert.equal(s.post('history_restore_live',{...p,key:restoreKey,expectedTombstone:'stale'}).error,'history restore changed');
  assert.equal(s.post('history_restore_live',{...p,key:restoreKey,expectedTombstone:tombstone}).ok,true);
  assert.equal(s.post('history_get',{id:p.id,edit:true}).editable,true);
  assert.equal(s.post('history_get',{id:p.id}).entry.board.objects[0].text,'original');
 }
});
