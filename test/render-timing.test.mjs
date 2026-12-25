import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const source=readFileSync('Code.js','utf8');
const writeKey='writer_test_'.repeat(4), viewToken='view_test_'.repeat(4), oldTimingKey='timing_test_'.repeat(4);
const board={schema:1,demo:true,objects:[]};

test('retired render timing rejects legacy and unified requests without any storage access',()=>{
 for(const production of [false,true]){
  let opens=0,propertyWrites=0,locks=0;
  const props={SYNTHETIC_DEMO_ENABLED:'true',BOARD_JSON_FILE_ID:'board',
   BOARD_WRITE_KEY:writeKey,VIEW_TOKEN:viewToken,BOARD_TIMING_KEY:oldTimingKey,
   BOARD_TIMING_LOG_SHEET_ID:'historical-log',...(production?{UNIFIED_TWO_SYSTEM_PRODUCTION:'true'}:{})};
  const context=vm.createContext({
   ContentService:{MimeType:{JSON:'json'},createTextOutput:x=>({setMimeType:()=>JSON.parse(x)})},
   PropertiesService:{getScriptProperties:()=>({getProperty:k=>props[k]??null,setProperties:()=>{propertyWrites++;throw Error('unexpected write');}})},
   DriveApp:{getFileById:()=>{opens++;throw Error('unexpected Drive access');}},
   SpreadsheetApp:{openById:()=>{opens++;throw Error('unexpected Sheets access');}},
   LockService:{getScriptLock:()=>{locks++;throw Error('unexpected lock');}},
  });
  new vm.Script(source,{filename:process.cwd()+"/Code.js"}).runInContext(context);
  for(const key of [oldTimingKey,viewToken,writeKey,undefined]){
   const body={action:'render_timing',key,rev:'1234567890123',requestedAtMs:1,receivedAtMs:2,renderedAtMs:3,board};
   const result=context.doPost({postData:{contents:JSON.stringify(body)}});
   assert.deepEqual(result,{ok:false,error:'render timing retired'});
  }
  assert.equal(context.doPost({postData:{contents:'null'}}).ok,false);
  assert.deepEqual({opens,propertyWrites,locks},{opens:0,propertyWrites:0,locks:0});
 }
});
