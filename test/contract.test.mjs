import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const src=readFileSync('Code.js','utf8');
const fixture=JSON.parse(readFileSync('board.json','utf8'));
function create(){
 let reads=0,rev=1000,raw=JSON.stringify(fixture),enabled=true;
 const store={BOARD_WRITE_KEY:'test-key'.repeat(5)};const p={getProperty:k=>k==='SYNTHETIC_DEMO_ENABLED'?String(enabled):k==='BOARD_JSON_FILE_ID'?'demo':store[k],setProperties:o=>Object.assign(store,o)};
 const f={getName:()=> 'board.json',isTrashed:()=>false,getLastUpdated:()=>new Date(rev),getBlob:()=>({getDataAsString:()=>{reads++;return raw;}}),setContent:s=>{raw=s;rev++;}};
 const cacheStore={};const cacheMock={get:k=>cacheStore[k],put:(k,v)=>{cacheStore[k]=v;}};
 const c=vm.createContext({ContentService:{MimeType:{JSON:'json'},createTextOutput:s=>({setMimeType:()=>JSON.parse(s)})},PropertiesService:{getScriptProperties:()=>p},DriveApp:{getFileById:()=>f},CacheService:{getScriptCache:()=>cacheMock},LockService:{getScriptLock:()=>({tryLock:()=>true,hasLock:()=>true,releaseLock:()=>{}})}});
 vm.runInContext(src,c);return {get:after=>c.doGet({parameter:{after}}),post:body=>c.doPost({postData:{contents:JSON.stringify(body)}}),reads:()=>reads,off:()=>{enabled=false;}};
}
test('only dedicated synthetic data is returned; unchanged version skips Drive file body',()=>{
 const s=create(),first=s.get();assert.equal(first.board.objects.length,5);assert.match(first.board.objects.at(-1).src,/^data:image\/png/);assert.equal(s.reads(),1);
 assert.equal(s.get(first.rev).unchanged,true);assert.equal(s.reads(),1);
 s.off();assert.equal(s.get().ok,false);
});
test('writes require a configured key and matching revision',()=>{
 const s=create(),first=s.get(),key='test-key'.repeat(5);
 assert.equal(s.post({board:fixture,rev:first.rev}).error,'forbidden');
 assert.equal(s.post({key,board:fixture,rev:'old'}).error,'conflict');
 assert.equal(s.post({key,rev:first.rev,board:{...fixture,demo:false}}).ok,false);
 const saved=s.post({key,rev:first.rev,board:fixture});assert.equal(saved.ok,true);assert.notEqual(saved.rev,first.rev);
});
test('rejects externally loaded assets even for authorized writers',()=>{
 const s=create(),key='test-key'.repeat(5);
 const bad={...fixture,objects:fixture.objects.map(x=>x.type==='image'?{...x,src:'https://example.invalid/pixel.png'}:x)};
 assert.equal(s.post({key,rev:'1000',board:bad}).ok,false);
});
