import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {createHash,randomUUID,generateKeyPairSync,sign} from 'node:crypto';
const src=readFileSync('Code.js','utf8');
const jwtLibrary=readFileSync('JwtLibrary.js','utf8');
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const jwk={...publicKey.export({format:'jwk'}),kid:'fixture-key',alg:'RS256',use:'sig'};
const adminEmail='owner@gmail.com';
const b64=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
function credential(claims={},headers={}){
 const data=b64({alg:'RS256',kid:jwk.kid,...headers})+'.'+b64({iss:'https://accounts.google.com',aud:'client-id',sub:'fixture-sub',email:adminEmail,email_verified:true,exp:Math.floor(Date.now()/1000)+300,...claims});
 return data+'.'+sign('RSA-SHA256',Buffer.from(data),privateKey).toString('base64url');
}
const fixture=JSON.parse(readFileSync('board.json','utf8'));
function create(extra={},opts={}){
 let reads=0,rev=1000,raw=opts.raw??JSON.stringify(fixture),enabled=true,now=null;
 const store={BOARD_WRITE_KEY:'test-key'.repeat(5),MAGIC_TOKEN:'magic-token'.repeat(4),REALTIME_ENDPOINT:'https://example.invalid/wb/',VIEW_TOKEN:'view-token',...extra};
 const p={getProperty:k=>k==='SYNTHETIC_DEMO_ENABLED'?String(enabled):k==='BOARD_JSON_FILE_ID'?('id' in opts?opts.id:'demo'):store[k],setProperties:o=>Object.assign(store,o),deleteProperty:k=>{delete store[k];}};
 const f={getName:()=>opts.name??'board.json',isTrashed:()=>!!opts.trashed,getLastUpdated:()=>new Date(rev),getBlob:()=>({getDataAsString:()=>{reads++;return raw;}}),setContent:s=>{raw=s;rev++;}};
 const cacheStore={};const cacheMock={get:k=>cacheStore[k],put:(k,v)=>{if(opts.cachePutThrows)throw Error('put failed');cacheStore[k]=v;}};
 const fetchCalls=[];
 const urlFetch={fetch:(url,options)=>{fetchCalls.push([url,options]);if(url==='https://www.googleapis.com/oauth2/v3/certs')return opts.jwks?.()??{getResponseCode:()=>200,getContentText:()=>JSON.stringify({keys:[jwk]})};if(opts.fetch)return opts.fetch(url,options);return {getResponseCode:()=>200,getContentText:()=>'{}'};}};
 const context={Utilities:{getUuid:randomUUID,computeDigest:(_algo,value)=>Array.from(createHash('sha256').update(value).digest()),DigestAlgorithm:{SHA_256:'SHA_256'}},ContentService:{MimeType:{JSON:'json'},createTextOutput:s=>({setMimeType:()=>JSON.parse(s)})},PropertiesService:{getScriptProperties:()=>p},Session:{getEffectiveUser:()=>({getEmail:()=>opts.sessionEmail?opts.sessionEmail():adminEmail})},DriveApp:{getFileById:()=>f,getRootFolder:()=>opts.root===undefined?{getOwner:()=>({getEmail:()=>adminEmail})}:opts.root},LockService:{getScriptLock:()=>({tryLock:()=>!opts.busy,hasLock:()=>!opts.busy,releaseLock:()=>{}})},UrlFetchApp:urlFetch};
 if(!opts.noCache)context.CacheService={getScriptCache:()=>{if(opts.cacheThrows)throw Error('no cache');return cacheMock;}};
 context.Date=class extends Date{static now(){return now??Date.now();}};
 const c=vm.createContext(context);
 new vm.Script(jwtLibrary,{filename:'JwtLibrary.js'}).runInContext(c);
 new vm.Script(src,{filename:process.cwd()+'/Code.js'}).runInContext(c);
 return {context:c,store,fetchCalls,setNow:value=>{now=value;},get:after=>c.doGet({parameter:{after}}),getRaw:e=>c.doGet(e),post:body=>c.doPost({postData:{contents:JSON.stringify(body)}}),postRaw:e=>c.doPost(e),reads:()=>reads,off:()=>{enabled=false;},clearCache:()=>{for(const k of Object.keys(cacheStore))delete cacheStore[k];}};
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

test('anonymous get is blocked when login required',()=>{
 const s=create({REQUIRE_LOGIN:'true'});assert.equal(s.get().error,'login required');
});
test('private fallback only accepts the configured viewer token and cannot write',()=>{
 const token='viewer-token'.repeat(4),s=create({REQUIRE_LOGIN:'true',VIEW_TOKEN:token});
 for(const invalid of [undefined,'wrong',s.store.BOARD_WRITE_KEY,s.store.MAGIC_TOKEN]){
  assert.equal(s.post({action:'read_view',token:invalid}).error,'forbidden');
 }
 assert.equal(s.reads(),0);
 assert.equal(s.get().error,'login required');
 assert.equal(s.post({key:token,board:fixture}).error,'forbidden');
 const first=s.post({action:'read_view',token});
 assert.equal(first.board.objects.length,5);
 assert.deepEqual(s.post({action:'read_view',token,after:first.rev}),{ok:true,rev:first.rev,unchanged:true});
 for(const missing of ['', 'too-short']){
  const invalid=create({VIEW_TOKEN:missing});
  assert.equal(invalid.post({action:'read_view',token:missing}).error,'forbidden');
 }
});
test('magic token returns endpoint and wrong token is forbidden',()=>{
 const s=create();
 assert.equal(s.post({action:'magic',token:'wrong'}).error,'forbidden');
 const ok=s.post({action:'magic',token:'magic-token'.repeat(4)});
 assert.equal(ok.ok,true);assert.equal(ok.viewToken,'view-token');
});
test('read action requires magic token',()=>{
 const s=create();
 assert.equal(s.post({action:'read',token:'wrong'}).error,'forbidden');
 const ok=s.post({action:'read',token:'magic-token'.repeat(4)});
 assert.equal(ok.ok,true);assert.equal(ok.board.objects.length,5);
});
test('write fallback accepts magic token without revision',()=>{
 const s=create();
 const saved=s.post({key:'magic-token'.repeat(4),board:fixture});
 assert.equal(saved.ok,true);
 assert.equal(s.post({key:'wrong',board:fixture}).error,'forbidden');
});
test('saved board is loaded from chunked script properties without Drive',()=>{
 const s=create(),key='test-key'.repeat(5);
 const saved=s.post({key,board:fixture});assert.equal(saved.ok,true);
 const readsBefore=s.reads();
 s.clearCache();
 const loaded=s.get();
 assert.equal(loaded.ok,true);assert.equal(loaded.rev,saved.rev);
 assert.equal(loaded.board.objects.length,5);assert.equal(s.reads(),readsBefore);
});
test('missing chunk is treated as empty when loading from properties',()=>{
 const raw=JSON.stringify({schema:1,demo:true,objects:[]});
 const s=create({board_meta:JSON.stringify({rev:'4242',chunks:2}),board_chunk_0:raw});
 const loaded=s.get();
 assert.equal(loaded.ok,true);assert.equal(loaded.rev,'4242');assert.equal(s.reads(),0);
});
const authInfo={aud:'client-id',email:'owner@example.invalid',email_verified:'true'};
function authCreate(info=authInfo,code=200,extra={}){
 return create({GOOGLE_CLIENT_ID:'client-id',OWNER_EMAILS:'owner@gmail.com, owner@example.invalid',...extra},
  {fetch:()=>({getResponseCode:()=>code,getContentText:()=>JSON.stringify(info)})});
}
test('auth returns endpoint for an allowed verified account',()=>{
 const s=authCreate();
 const ok=s.post({action:'auth',credential:'dummy credential'});
 assert.equal(ok.ok,true);assert.equal(ok.endpoint,'https://example.invalid/wb/');
 assert.equal(ok.viewToken,'view-token');assert.equal(ok.boardFileId,'demo');
 assert.match(s.fetchCalls[0][0],/id_token=dummy%20credential$/);
});
test('auth falls back to a single owner email property',()=>{
 const s=authCreate(authInfo,200,{OWNER_EMAILS:'',OWNER_EMAIL:'owner@example.invalid'});
 assert.equal(s.post({action:'auth',credential:'x'}).ok,true);
});
test('auth rejects unconfigured, non-200, and mismatched tokens',()=>{
 assert.equal(create().post({action:'auth',credential:'x'}).error,'forbidden');
 assert.equal(authCreate(authInfo,200,{REALTIME_ENDPOINT:''}).post({action:'auth',credential:'x'}).error,'forbidden');
 assert.equal(authCreate().post({action:'auth'}).error,'forbidden');
 assert.equal(authCreate(authInfo,401).post({action:'auth',credential:'x'}).error,'forbidden');
 for(const info of [{...authInfo,aud:'other'},{...authInfo,email:'stranger@example.invalid'},{...authInfo,email_verified:'false'}])
  assert.equal(authCreate(info).post({action:'auth',credential:'x'}).error,'forbidden');
});
test('auth fetch failures surface as an error response',()=>{
 const boom=create({GOOGLE_CLIENT_ID:'client-id',OWNER_EMAIL:'owner@example.invalid'},
  {fetch:()=>{throw Error('fetch down');}});
 assert.equal(boom.post({action:'auth',credential:'x'}).error,'fetch down');
 const plain=create({GOOGLE_CLIENT_ID:'client-id',OWNER_EMAIL:'owner@example.invalid'},
  {fetch:()=>{throw 'plain failure';}});
 assert.equal(plain.post({action:'auth',credential:'x'}).error,'plain failure');
});
test('authorize exercises the external request scope',()=>{
 const s=create();
 s.context.authorize();
 assert.equal(s.fetchCalls.length,1);
 assert.match(s.fetchCalls[0][0],/^https:\/\/oauth2\.googleapis\.com\/tokeninfo\?id_token=/);
});
test('unconfigured and non-board storage are rejected',()=>{
 assert.equal(create({},{id:''}).get().ok,false);
 assert.equal(create({},{trashed:true}).get().ok,false);
 assert.equal(create({},{name:'other.json'}).get().ok,false);
 assert.equal(create({},{raw:'x'.repeat(200001)}).get().ok,false);
 assert.equal(create().getRaw(undefined).ok,true);
});
test('invalid boards and objects are rejected',()=>{
 const key='test-key'.repeat(5),s=create();
 const obj={id:'a',type:'rect',x:0,y:0,w:10,h:10};
 for(const board of [null,{schema:2,demo:true,objects:[]},{schema:1,demo:true,objects:'x'},
  {schema:1,demo:true,objects:Array(51).fill(obj)},
  {schema:1,demo:true,objects:[null]},
  {schema:1,demo:true,objects:[{...obj,id:'bad id!'}]},
  {schema:1,demo:true,objects:[obj,obj]},
  {schema:1,demo:true,objects:[{...obj,type:'circle'}]},
  {schema:1,demo:true,objects:[{...obj,x:'0'}]},
  {schema:1,demo:true,objects:[{...obj,x:1801}]},
  {schema:1,demo:true,objects:[{...obj,w:0}]},
  {schema:1,demo:true,objects:[{...obj,color:'red'}]},
  {schema:1,demo:true,objects:[{...obj,text:'x'.repeat(201)}]},
  {schema:1,demo:true,objects:[{...obj,type:'image',src:'data:image/gif;base64,AAAA'}]},
  {schema:1,demo:true,objects:[{...obj,type:'image'}]},
 ])
  assert.equal(s.post({key,board}).ok,false,JSON.stringify(board)?.slice(0,60));
 const minimal=s.post({key,board:{schema:1,demo:true,objects:[obj]}});
 assert.equal(minimal.ok,true);
});
test('malformed posts and busy lock are rejected',()=>{
 const s=create(),key='test-key'.repeat(5);
 assert.equal(s.postRaw(undefined).error,'invalid request');
 assert.equal(s.postRaw({postData:{contents:''}}).error,'invalid request');
 assert.equal(s.postRaw({postData:{contents:'x'.repeat(220001)}}).error,'invalid request');
 assert.equal(s.postRaw({postData:{contents:'not json'}}).error,'invalid request');
 assert.equal(s.post({key:123,board:fixture}).error,'forbidden');
 assert.equal(create({BOARD_WRITE_KEY:'short',MAGIC_TOKEN:'short'}).post({key:'short',board:fixture}).error,'forbidden');
 assert.equal(create({},{busy:true}).post({key,board:fixture}).error,'busy');
 assert.equal(s.post({key,rev:123,board:fixture}).error,'conflict');
});
test('magic and read reject short or missing configuration',()=>{
 assert.equal(create({MAGIC_TOKEN:'short'}).post({action:'magic',token:'short'}).error,'forbidden');
 assert.equal(create({REALTIME_ENDPOINT:''}).post({action:'magic',token:'magic-token'.repeat(4)}).error,'forbidden');
 assert.equal(create({MAGIC_TOKEN:''}).post({action:'read',token:''}).error,'forbidden');
 assert.equal(create().post({action:'magic'}).error,'forbidden');
});
test('board works when cache is unavailable or throws',()=>{
 for(const opts of [{noCache:true},{cacheThrows:true}]){
  const s=create({},opts),key='test-key'.repeat(5);
  assert.equal(s.get().ok,true);
  assert.equal(s.post({key,board:fixture}).ok,true);
  assert.equal(s.get().ok,true);
 }
});

test('cache write failures do not break load or save',()=>{
 const key='test-key'.repeat(5);
 const s=create({},{cachePutThrows:true});
 assert.equal(s.get().ok,true);
 assert.equal(s.post({key,board:fixture}).ok,true);
 const raw=JSON.stringify({schema:1,demo:true,objects:[]});
 const m=create({board_meta:JSON.stringify({rev:'4242',chunks:1}),board_chunk_0:raw},{cachePutThrows:true});
 assert.equal(m.get().rev,'4242');
});

test('write_view reposts a board for the configured viewer token only',()=>{
 const token='viewer-token'.repeat(3),s=create({REQUIRE_LOGIN:'true',VIEW_TOKEN:token});
 for(const invalid of [undefined,'wrong',s.store.BOARD_WRITE_KEY,s.store.MAGIC_TOKEN])
  assert.equal(s.post({action:'write_view',token:invalid,board:fixture}).error,'forbidden');
 assert.equal(s.post({action:'write_view',token,board:{...fixture,demo:false}}).ok,false);
 const saved=s.post({action:'write_view',token,board:fixture});
 assert.equal(saved.ok,true);assert.match(saved.rev,/^[0-9]+$/);
 const loaded=s.post({action:'read_view',token});
 assert.equal(loaded.rev,saved.rev);assert.equal(loaded.board.objects.length,5);
 assert.equal(create({VIEW_TOKEN:token},{busy:true}).post({action:'write_view',token,board:fixture}).error,'busy');
 for(const missing of ['','too-short'])
  assert.equal(create({VIEW_TOKEN:missing}).post({action:'write_view',token:missing,board:fixture}).error,'forbidden');
});

test('orientation survives both authenticated write paths, cache and property readback',()=>{
 const token='viewer-token'.repeat(4),s=create({VIEW_TOKEN:token}),key='test-key'.repeat(5);
 const read=()=>s.post({action:'read_view',token}).board;
 const portrait={schema:1,demo:true,orientation:'portrait',objects:[
  {id:'portrait',type:'text',x:30,y:1030,w:600,h:40,color:'#111111',text:'portrait'}
 ]};
 const landscape={...fixture,orientation:'landscape'};
 for(const [body,orientation] of [
  [{key,board:portrait},'portrait'],
  [{action:'write_view',token,board:landscape},'landscape'],
  [{action:'write_view',token,board:portrait},'portrait'],
  [{key,board:fixture},undefined]
 ]){
  assert.equal(s.post(body).ok,true);
  assert.equal(read().orientation,orientation);
  s.clearCache();
  assert.equal(read().orientation,orientation);
  if(orientation==='portrait')assert.equal(read().objects[0].y,1030);
 }
 for(const orientation of ['invalid',null,42]){
  assert.equal(s.post({key,board:{...fixture,orientation}}).ok,false);
  assert.equal(s.post({action:'write_view',token,board:{...fixture,orientation}}).ok,false);
 }
 assert.equal(read().orientation,undefined);
});

test('only verified Google owners can administer magic links',()=>{
 const s=authCreate(),before=s.store.MAGIC_TOKEN;
 for(const action of ['magic_admin_status','magic_admin_issue','magic_admin_rotate','magic_admin_revoke']){
  assert.equal(s.post({action,token:before}).error,'forbidden');
  assert.equal(s.post({action,token:s.store.VIEW_TOKEN}).error,'forbidden');
  assert.equal(s.post({action,credential:credential({email:'other@gmail.com'})}).error,'forbidden');
 }
 assert.equal(s.store.MAGIC_TOKEN,before);
 const status=s.post({action:'magic_admin_status',credential:credential()});assert.equal(status.ok,true);assert.equal(status.active,true);assert.equal(status.token,before);assert.ok(status.expiresAt>Date.now()/1000);assert.equal(status.adminToken,undefined);
});
test('owner can issue, rotate and revoke without changing other tokens or current board',()=>{
 const s=authCreate(),cred={credential:credential()},prev=s.store.MAGIC_TOKEN,newToken='a'.repeat(64),nextToken='b'.repeat(64);
 const view=s.store.VIEW_TOKEN,key=s.store.BOARD_WRITE_KEY;
 assert.equal(s.post({...cred,action:'magic_admin_issue',expectedToken:prev,newToken}).error,'conflict');
 assert.equal(s.post({...cred,action:'magic_admin_rotate',expectedToken:'stale',newToken}).error,'conflict');
 assert.equal(s.post({...cred,action:'magic_admin_rotate',expectedToken:prev,newToken:'weak'}).error,'invalid token');
 assert.equal(s.store.MAGIC_TOKEN,prev);
 assert.equal(s.post({...cred,action:'magic_admin_rotate',expectedToken:prev,newToken}).token,newToken);
 assert.equal(s.post({action:'magic',token:prev}).error,'forbidden');
 assert.equal(s.post({action:'read',token:prev}).error,'forbidden');
 assert.equal(s.post({key:prev,board:fixture}).error,'forbidden');
 assert.equal(s.post({action:'magic',token:newToken}).ok,true);
 assert.equal(s.post({...cred,action:'magic_admin_revoke',expectedToken:prev}).error,'conflict');
 const revoked=s.post({...cred,action:'magic_admin_revoke',expectedToken:newToken});assert.equal(revoked.ok,true);assert.equal(revoked.active,false);assert.equal(revoked.token,null);assert.equal(revoked.adminToken,undefined);
 assert.equal(s.post({action:'magic',token:newToken}).error,'forbidden');
 assert.equal(s.post({...cred,action:'magic_admin_rotate',expectedToken:null,newToken:nextToken}).error,'conflict');
 assert.equal(s.post({...cred,action:'magic_admin_issue',expectedToken:null,newToken:nextToken}).token,nextToken);
 assert.equal(s.store.VIEW_TOKEN,view);assert.equal(s.store.BOARD_WRITE_KEY,key);assert.equal(s.reads(),0);
});
test('magic management rejects busy lock and preserves existing token',()=>{
 const s=create({GOOGLE_CLIENT_ID:'client-id',OWNER_EMAIL:'owner@example.invalid'},{busy:true,fetch:()=>({getResponseCode:()=>200,getContentText:()=>JSON.stringify(authInfo)})});
 const before=s.store.MAGIC_TOKEN;
 assert.equal(s.post({action:'magic_admin_revoke',credential:credential(),expectedToken:before}).error,'busy');
 assert.equal(s.store.MAGIC_TOKEN,before);
});

test('view and magic login only return the viewing session; retired admin proof is never accepted',()=>{
 const s=authCreate();
 const ok=s.post({action:'auth',credential:'owner'});
 assert.equal(ok.ok,true);assert.equal(ok.adminToken,undefined);
 const magic=s.post({action:'magic',token:'magic-token'.repeat(4)});
 assert.equal(magic.ok,true);assert.equal(magic.adminToken,undefined);
 for(const proof of ['legacy-admin-token',ok.viewToken,magic.viewToken])assert.equal(s.post({action:'magic_admin_status',adminToken:proof}).error,'forbidden');
});
test('admin verification requires valid Google identity claims, an allowlisted email and an unexpired verified ID token',()=>{
 const s=authCreate(),action='magic_admin_status';
 const jwt=credential();
 for(const cred of [undefined,{},'x'.repeat(12001),'bad','a.b.c',credential({}, {alg:'not-rs256'}),credential({}, {kid:4}),credential({aud:'other'}),credential({email:'other@gmail.com'}),credential({iss:'other'}),credential({exp:null}),credential({exp:60}),credential({}, {kid:'unknown'}),jwt.slice(0,jwt.lastIndexOf('.')+1)+'AA']){
  assert.equal(s.post({action,credential:cred}).error,'forbidden');
 }
 assert.equal(authCreate(authInfo,200,{GOOGLE_CLIENT_ID:''}).post({action,credential:jwt}).error,'forbidden');
 assert.equal(s.post({action,credential:jwt}).ok,true);
 assert.equal(s.post({action,credential:jwt}).ok,true);
 assert.equal(s.fetchCalls.filter(([u])=>u.endsWith('/certs')).length,1);
 const otherKey=generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({format:'jwk'});
 const mismatch=create({GOOGLE_CLIENT_ID:'client-id'},{jwks:()=>({getResponseCode:()=>200,getContentText:()=>JSON.stringify({keys:[{...jwk,...otherKey}]})})});
 assert.equal(mismatch.post({action,credential:jwt}).error,'forbidden');
 const falseVerifier=authCreate();
 falseVerifier.context.WhiteboardJwt={...falseVerifier.context.WhiteboardJwt,verify:()=>false};
 assert.equal(falseVerifier.post({action,credential:jwt}).error,'forbidden');
 falseVerifier.context.WhiteboardJwt.verify=()=>{throw Error('verification error');};
 assert.equal(falseVerifier.post({action,credential:jwt}).error,'forbidden');
 falseVerifier.context.WhiteboardJwt.decode=part=>part===jwt.split('.')[0]?JSON.stringify({alg:'RS256',kid:'fixture-key'}):'null';
 assert.equal(falseVerifier.post({action,credential:jwt}).error,'forbidden');
 const unavailable=create({GOOGLE_CLIENT_ID:'client-id'},{jwks:()=>({getResponseCode:()=>503})});
 assert.equal(unavailable.post({action,credential:jwt}).error,'google auth unavailable');
 const uncached=create({GOOGLE_CLIENT_ID:'client-id',OWNER_EMAILS:'owner@gmail.com'},{noCache:true});
 assert.equal(uncached.post({action,credential:jwt}).ok,true);
});

test('key management uses the same allowlist as viewing and posting, with no deployer-only rule',()=>{
 const action='magic_admin_status',proof=credential(), check=(s,cred=proof)=>s.post({action,credential:cred});
 // Personal account on the allowlist can manage even when it is not the deployer.
 assert.equal(check(create({GOOGLE_CLIENT_ID:'client-id',OWNER_EMAILS:'owner@gmail.com'},{sessionEmail:()=>'deployer@example.invalid'})).ok,true);
 // Company account on the allowlist can manage the same way.
 const company=create({GOOGLE_CLIENT_ID:'client-id',OWNER_EMAILS:'owner@gmail.com, Owner@Example.Invalid'});
 assert.equal(check(company,credential({email:'OWNER@example.invalid',hd:'example.invalid'})).ok,true);
 // The deployer alone, without an allowlist entry, cannot manage.
 assert.equal(check(create({GOOGLE_CLIENT_ID:'client-id',OWNER_EMAILS:'someone@example.invalid'})).error,'forbidden');
 assert.equal(check(create({GOOGLE_CLIENT_ID:'client-id',OWNER_EMAILS:''})).error,'forbidden');
 const s=authCreate();
 for(const claims of [{email:null},{email_verified:false},{email_verified:'true'},{email:'stranger@example.invalid'},{email:'other@gmail.com'}])
  assert.equal(check(s,credential(claims)).error,'forbidden');
 // A company login session carries canManage, so the key screen opens seamlessly.
 const session=company.post({action:'auth',sessionVersion:1,credential:credential({email:'owner@example.invalid',hd:'example.invalid'})});
 assert.equal(session.ok,true);assert.equal(session.canManage,true);
 assert.equal(company.post({action,sessionToken:session.sessionToken}).ok,true);
});
test('retired GAS key page returns only not found; the owner management POST API remains intact',()=>{
 for(const loginRequired of ['true','false']){
  // Synthetic fixture only; a retired URL exposes no board, HTML or token
  // even if anonymous board GET is deliberately enabled for this fixture.
  const s=authCreate(authInfo,200,{REQUIRE_LOGIN:loginRequired}),before={...s.store};
  const page=s.getRaw({parameter:{page:'magic'}});
  assert.deepEqual(page,{ok:false,error:'not found'});
  assert.deepEqual(s.store,before);assert.equal(s.reads(),0);
  assert.doesNotMatch(JSON.stringify(page),/MAGIC_TOKEN|管理|<html|magic-token/);
  if(loginRequired==='true')assert.equal(s.get().error,'login required');else assert.equal(s.get().ok,true);
  // The same allowlisted Google session still controls the existing single
  // link through the authenticated API, not through a server-served page.
  const auth=s.post({action:'auth',sessionVersion:1,credential:credential()});
  assert.equal(auth.ok,true);assert.equal(auth.canManage,true);
  const sessionToken=auth.sessionToken,call=(action,fields={})=>s.post({action,sessionToken,...fields});
  const old=s.store.MAGIC_TOKEN,newToken='a'.repeat(64),replacement='b'.repeat(64);
  assert.equal(call('magic_admin_status').token,old);
  assert.equal(s.post({action:'magic_admin_status',sessionToken:s.store.VIEW_TOKEN}).error,'forbidden');
  assert.equal(call('magic_admin_rotate',{expectedToken:'stale',newToken}).error,'conflict');
  assert.equal(call('magic_admin_rotate',{expectedToken:old,newToken}).token,newToken);
  assert.equal(call('magic_admin_revoke',{expectedToken:newToken}).token,null);
  assert.equal(call('magic_admin_issue',{expectedToken:null,newToken:replacement}).token,replacement);
  assert.equal(call('magic_admin_status').expiresAt,auth.expiresAt);
  assert.equal(s.post({action:'magic',token:replacement}).ok,true);
  assert.equal(s.post({action:'magic',token:old}).error,'forbidden');
  assert.deepEqual(s.getRaw({parameter:{page:'magic'}}),{ok:false,error:'not found'});
 }
});

const login=p=>({action:'auth',sessionVersion:1,credential:p});
const keyStatus=sessionToken=>({action:'magic_admin_status',sessionToken});
const signOut=sessionToken=>({action:'logout_session',sessionToken});
const stateKey='whiteboard_login_sessions_v1';
test('one Google login starts a fixed 30-day allowlisted session; only its hash is persisted',()=>{
 const s=authCreate(),before=Date.now(),jwt=credential();
 const out=s.post(login(jwt));
 assert.equal(out.ok,true);assert.equal(out.canManage,true);assert.match(out.sessionToken,/^[a-f0-9]{64}$/);
 assert.ok(out.expiresAt>=before+30*86400000&&out.expiresAt<=Date.now()+30*86400000);
 const state=JSON.parse(s.store[stateKey]);
 assert.deepEqual(state,[{hash:createHash('sha256').update(out.sessionToken).digest('hex'),expiresAt:out.expiresAt,canManage:true}]);
 assert.ok(!s.store[stateKey].includes(out.sessionToken)&&!s.store[stateKey].includes(jwt));
 const requests=s.fetchCalls.length;
 s.setNow(before+86400000);
 const status=s.post(keyStatus(out.sessionToken));assert.equal(status.ok,true);assert.equal(status.expiresAt,out.expiresAt);
 assert.equal(s.fetchCalls.length,requests);
 s.setNow(out.expiresAt);
 assert.equal(s.post(keyStatus(out.sessionToken)).error,'forbidden');
});
test('magic guests, wrong endpoint store, and legacy view tokens never grant key permission',()=>{
 const s=authCreate();
 const company=s.post(login(credential({email:'owner@example.invalid',hd:'example.invalid'})));assert.equal(company.ok,true);assert.equal(company.canManage,true);
 assert.equal(s.post(keyStatus(company.sessionToken)).ok,true);
 const guest=s.post({action:'magic',token:s.store.MAGIC_TOKEN});assert.equal(guest.sessionToken,undefined);
 assert.equal(s.post(keyStatus(guest.viewToken)).error,'forbidden');
 assert.equal(s.post({...login(credential({email:'unknown@gmail.com'})),canManage:true}).error,'forbidden');
 assert.equal(s.post({...login('not-a-google-proof'),canManage:true}).error,'forbidden');
 const owner=s.post(login(credential()));assert.equal(authCreate().post(keyStatus(owner.sessionToken)).error,'forbidden');
});
test('revocation is idempotent, owner operations honor the session, and store capacity prunes expired logins',()=>{
 const s=authCreate();
 const first=s.post(login(credential())),second=s.post(login(credential()));
 const before=s.store.MAGIC_TOKEN,next='a'.repeat(64);
 assert.equal(s.post({action:'magic_admin_rotate',sessionToken:first.sessionToken,expectedToken:before,newToken:next}).token,next);
 assert.equal(s.post(signOut('bad')).error,'invalid request');assert.equal(s.post(signOut(first.sessionToken)).ok,true);assert.equal(s.post(signOut(first.sessionToken)).ok,true);
 assert.equal(s.post(keyStatus(first.sessionToken)).error,'forbidden');assert.equal(s.post(keyStatus(second.sessionToken)).ok,true);
 assert.equal(s.post(signOut(second.sessionToken)).ok,true);assert.equal(s.store[stateKey],undefined);
 s.store[stateKey]=JSON.stringify(Array.from({length:24},()=>({hash:'x',expiresAt:Date.now()+60000,canManage:true})));
 assert.equal(s.post(login(credential())).error,'too many sessions');
 s.store[stateKey]=JSON.stringify([{hash:'x',expiresAt:1,canManage:true}]);
 assert.equal(s.post(login(credential())).ok,true);assert.equal(JSON.parse(s.store[stateKey]).length,1);
 const busy=create({GOOGLE_CLIENT_ID:"client-id",OWNER_EMAILS:"owner@gmail.com"},{busy:true});
 assert.equal(busy.post(login(credential())).error,'busy');assert.equal(busy.post(signOut('a'.repeat(64))).error,'busy');
});
