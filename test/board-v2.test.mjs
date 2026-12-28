import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
import {validateBoard} from 'board-json';

const read=name=>readFileSync(new URL('../'+name,import.meta.url),'utf8');
const context=vm.createContext({});
for(const name of ['BoardJsonV2.js','Code.js'])new vm.Script(read(name),{filename:name}).runInContext(context);
const canonical=board=>JSON.stringify(context.validate_(board));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const idle=JSON.parse(read('test/fixtures/faceboard-idle-v2.json'));
const basic={id:'shape',type:'ellipse',x:20,y:30,w:80,h:90,color:'#AABBCC'};
const v2=objects=>({schema:2,demo:true,orientation:'landscape',objects});
const anim={durationMs:1000,keyframes:[{t:0,opacity:.2},{t:1000,translateX:30}]};
const image='data:image/png;base64,AAAA';

test('actual Faceboard idleBoard v2 is canonical and byte-identical to pinned package and distributor fixture',()=>{
 assert.equal(idle.objects.length,15);
 const bytes=canonical(idle);
 assert.equal(bytes,JSON.stringify(validateBoard(idle)));
 assert.equal(hash(bytes),'aeeb05072d863f6663a522b940a871b7a87045a3d24e8e61fdde631933ccacdc');
 assert.equal(canonical(JSON.parse(bytes)),bytes);
 assert.ok(JSON.parse(bytes).objects.some(o=>o.type==='ellipse'));
 assert.ok(JSON.parse(bytes).objects.some(o=>o.animation));
});
test('schema 1 retains exact legacy defaults, order, image acceptance and dropping extensions',()=>{
 const board={demo:true,schema:1,orientation:'portrait',objects:[
  {type:'rect',id:'r',w:10,h:20,x:0,y:0,animation:anim},
  {id:'i',type:'image',x:1,y:2,w:3,h:4,src:'data:image/png;base64,A',other:'ignored'},
  {id:'t',type:'text',x:5,y:6,w:50,h:16,color:'#abcdef',text:'合成😀'}
 ]};
 const expected='{"schema":1,"demo":true,"orientation":"portrait","objects":[{"id":"r","type":"rect","x":0,"y":0,"w":10,"h":20,"color":"#214267","text":""},{"id":"i","type":"image","x":1,"y":2,"w":3,"h":4,"color":"#214267","text":"","src":"data:image/png;base64,A"},{"id":"t","type":"text","x":5,"y":6,"w":50,"h":16,"color":"#abcdef","text":"合成😀"}]}';
 assert.equal(canonical(board),expected);
 assert.equal(canonical(JSON.parse(expected)),expected);
 // This malformed-length image is intentionally grandfathered only for v1 hashes.
 assert.throws(()=>validateBoard(board));
 assert.throws(()=>canonical({...board,schema:2}));
 assert.throws(()=>canonical({...board,objects:[basic]}));
});
test('shape, animation, embedded image switch normalization matches pinned package',()=>{
 const polygon={...basic,id:'poly',type:'polygon',points:[[0,0],[1,0],[.5,1]],animation:anim};
 const switching={...basic,id:'im',type:'image',src:image,animation:{durationMs:1000,iterations:'infinite',keyframes:[{t:0,src:image},{t:500,src:'data:image/png;base64,BBBB'},{t:1000,src:'data:image/png;base64,BBBB'}]}};
 const raw=v2([basic,polygon,switching]);
 const bytes=canonical(raw),parsed=JSON.parse(bytes);
 assert.equal(bytes,JSON.stringify(validateBoard(raw)));
 assert.equal(canonical(parsed),bytes);
 assert.deepEqual(parsed.objects[1].points,polygon.points);
 assert.equal(parsed.objects[1].animation.keyframes[1].opacity,.2);
 assert.equal(parsed.objects[1].animation.keyframes[1].translateX,30);
 assert.equal(parsed.objects[2].animation.keyframes[1].src,'data:image/png;base64,BBBB');
 assert.equal(Object.hasOwn(parsed.objects[2].animation.keyframes[2],'src'),false);
});
test('v2 rejects malformed geometry, duplicate IDs, external or malformed images and bad animations',()=>{
 for(const board of [
  v2([{...basic,type:'polygon',points:[[0,0],[1,1],[1,0],[0,1]]}]),
  v2([{...basic,type:'polygon',points:[[0,0],[1,0],[2,1]]}]),
  v2([{...basic,type:'polygon',points:[[0,0],[.5,0],[1,0]]}]),
  v2([{...basic,x:-1}]),v2([basic,basic]),
  v2([{...basic,type:'image',src:'https://example.invalid/image.png'}]),
  v2([{...basic,type:'image',src:'data:image/png;base64,A'}]),
  v2([{...basic,animation:{...anim,durationMs:0}}]),
  v2([{...basic,animation:{...anim,code:'not allowed'}}]),
  v2([{...basic,animation:{...anim,keyframes:[{t:0},{t:1000,opacity:2}]}}]),
  v2([{...basic,animation:{...anim,keyframes:[{t:0,src:image},{t:1000}]}}]),
  v2([{...basic,animation:{...anim,keyframes:[{t:0},{t:500}]}}]),
  {...v2([basic]),orientation:'square'},
  v2(Array.from({length:51},(_,i)=>({...basic,id:'shape'+i}))),
  v2(Array.from({length:18},(_,i)=>({...basic,id:'im'+i,type:'image',src:'data:image/png;base64,'+'A'.repeat(118000)})))
 ]){assert.throws(()=>validateBoard(board));assert.throws(()=>canonical(board));}
});
