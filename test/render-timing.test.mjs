import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const source=readFileSync('Code.js','utf8');
const key='timing_test_'.repeat(4), writeKey='writer_test_'.repeat(4), viewToken='view_test_'.repeat(4);
const columns=['revision','json_saved_at','request_started_at','received_at','rendered_at','save_to_receive_ms','receive_to_render_ms','request_to_receive_ms'];
function create({properties={},busy=false,header=[],noSheet=false}={}){
 const saved=Date.now()-9000,rows=header.length?[header]:[];
 let opened=0,released=0,flushed=0,inserted=0;
 const props={SYNTHETIC_DEMO_ENABLED:'true',BOARD_JSON_FILE_ID:'board',BOARD_WRITE_KEY:writeKey,BOARD_TIMING_KEY:key,BOARD_TIMING_LOG_SHEET_ID:'log',VIEW_TOKEN:viewToken,...properties};
 const sheet={
  getLastRow:()=>rows.length,
  appendRow:row=>rows.push(Array.from(row)),
  getRange:(first,_column,count,width)=>({getValues:()=>rows.slice(first-1,first-1+count).map(row=>row.slice(0,width))}),
 };
 const cacheStore={};const cacheMock={get:k=>cacheStore[k],put:(k,v)=>{cacheStore[k]=v;}};
 const context=vm.createContext({
  ContentService:{MimeType:{JSON:'json'},createTextOutput:x=>({setMimeType:()=>JSON.parse(x)})},
  PropertiesService:{getScriptProperties:()=>({getProperty:name=>props[name],setProperties:o=>Object.assign(props,o)})},
  DriveApp:{getFileById:id=>{assert.equal(id,'board');return {isTrashed:()=>false,getName:()=>'board.json',getLastUpdated:()=>new Date(saved),getBlob:()=>({getDataAsString:()=>'{"schema":1,"demo":true,"objects":[]}'})};}},
  SpreadsheetApp:{openById:id=>{assert.equal(id,'log');opened++;return {getSheetByName:name=>{assert.equal(name,'render_timing');return noSheet?null:sheet;},insertSheet:name=>{assert.equal(name,'render_timing');inserted++;return sheet;}};},flush:()=>{flushed++;}},
  CacheService:{getScriptCache:()=>cacheMock},LockService:{getScriptLock:()=>({tryLock:()=>!busy,releaseLock:()=>{released++;}})},
 });
 new vm.Script(source,{filename:process.cwd()+"/Code.js"}).runInContext(context);
 const payload={action:'render_timing',key,rev:String(saved),requestedAtMs:saved+107,receivedAtMs:saved+3941,renderedAtMs:saved+4029};
 return {saved,rows,payload,submit:(extra={})=>context.doPost({postData:{contents:JSON.stringify({...payload,...extra})}}),
  counts:()=>({opened,released,flushed,inserted})};
}
test('logs three required timestamps, request start, and derived durations once per revision',()=>{
 const c=create();
 assert.deepEqual(c.submit(),{ok:true,logged:true});
 assert.deepEqual(c.rows,[columns,[String(c.saved),...[c.saved,c.payload.requestedAtMs,c.payload.receivedAtMs,c.payload.renderedAtMs].map(t=>new Date(t).toISOString()),3941,88,3834]]);
 assert.deepEqual(c.submit(),{ok:true,duplicate:true});
 assert.equal(c.rows.length,2);
 assert.deepEqual(c.counts(),{opened:2,released:2,flushed:1,inserted:0});
});
test('ignores implausible clocks and invalid ordering',()=>{
 const c=create();
 assert.equal(c.submit({receivedAtMs:c.saved-32000,requestedAtMs:c.saved-32001}).error,'invalid timing');
 assert.equal(c.submit({renderedAtMs:c.saved}).error,'invalid timing');
 assert.equal(c.submit({receivedAtMs:'123'}).error,'invalid timing');
 assert.equal(c.submit({note:'a'.repeat(1024)}).error,'invalid timing');
 assert.equal(c.counts().opened,0);
});
test('requires a separate configured timing key and configured log',()=>{
 for(const [properties,extra,error] of [
  [{},{key:writeKey},'forbidden'],
  [{BOARD_TIMING_KEY:writeKey},{key:writeKey},'forbidden'],
  [{BOARD_TIMING_KEY:''},{},'forbidden'],
  [{BOARD_TIMING_LOG_SHEET_ID:''},{},'unconfigured'],
 ]){
  const c=create({properties});
  assert.equal(c.submit(extra).error,error);
  assert.equal(c.counts().opened,0);
 }
});
test('busy or unexpected log schema never writes',()=>{
 const busy=create({busy:true});
 assert.equal(busy.submit().error,'busy');
 const mismatch=create({header:['unrelated']});
 assert.equal(mismatch.submit().error,'log schema mismatch');
 assert.deepEqual(mismatch.rows,[['unrelated']]);
 assert.equal(mismatch.counts().released,1);
});

test('creates the log sheet when it does not exist yet',()=>{
 const c=create({noSheet:true});
 assert.deepEqual(c.submit(),{ok:true,logged:true});
 assert.equal(c.counts().inserted,1);
 assert.equal(c.rows.length,2);
});
test('rejects timing far from the saved revision',()=>{
 const c=create();
 assert.equal(c.submit({requestedAtMs:c.saved+121000,receivedAtMs:c.saved+121001,renderedAtMs:c.saved+121002}).error,'invalid timing');
});

test('accepts authenticated view token and logs revision not yet in GAS',()=>{
 const c=create();
 assert.deepEqual(c.submit({key:viewToken,rev:String(c.saved-1000)}),{ok:true,logged:true});
 assert.equal(c.rows.length,2);
 const noView=create({properties:{VIEW_TOKEN:''}});
 assert.equal(noView.submit({key:viewToken}).error,'forbidden');
 const shortView=create({properties:{VIEW_TOKEN:'short'}});
 assert.equal(shortView.submit({key:'short'}).error,'forbidden');
 const noTiming=create({properties:{BOARD_TIMING_KEY:''}});
 assert.deepEqual(noTiming.submit({key:viewToken}),{ok:true,logged:true});
});
