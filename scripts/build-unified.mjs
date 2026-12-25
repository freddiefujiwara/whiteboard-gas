import {readFileSync,writeFileSync} from 'node:fs';
const read=name=>readFileSync(new URL('../prototype/'+name,import.meta.url),'utf8');
function replace(source,from,to){if(!source.includes(from))throw Error('unified source contract changed');return source.replace(from,to);}
function gasClone(source,original){return replace(source,original,'const clone=x=>JSON.parse(JSON.stringify(x));');}
let journal=read('unified-journal.mjs');
journal=replace(journal,"import {createHash} from 'node:crypto';","");
journal=replace(journal,"const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');","const hash=x=>historyId_(x);");
journal=replace(journal,'const copy=structuredClone;','const copy=x=>JSON.parse(JSON.stringify(x));');
journal=replace(journal,'envelope.state.records.at(-1)?.id??null','envelope.state.records[envelope.state.records.length-1]?.id??null');
journal=journal.replace(/^export /gm,'').replaceAll('Object.hasOwn(','Object.prototype.hasOwnProperty.call(');
let pending=gasClone(read('pending-fallback.mjs'),'const clone=structuredClone;').replace(/^export /gm,'').replaceAll('Object.hasOwn(','Object.prototype.hasOwnProperty.call(');
let cutover=read('unified-cutover.mjs');
cutover=replace(cutover,"import {latestId} from './unified-journal.mjs';",'').replace(/^export /gm,'').replaceAll('structuredClone(','clone(').replaceAll('s.records.at(-1)','s.records[s.records.length-1]');
cutover='const clone=x=>JSON.parse(JSON.stringify(x));const {latestId}=journal;\n'+cutover;
const output='// Generated from reviewed prototype sources by scripts/build-unified.mjs. Do not edit.\nvar WhiteboardUnified=(()=>{\nconst journal=(()=>{\n'+journal+'\nreturn {createJournalModel,latestId};\n})();\nconst fallback=(()=>{\n'+pending+'\nreturn {createPendingFallback};\n})();\nconst cutover=(()=>{\n'+cutover+'\nreturn {createCutoverContract};\n})();\nreturn {...journal,...fallback,...cutover};\n})();\n';
writeFileSync(new URL('../UnifiedJournal.js',import.meta.url),output);
