const assert=require('node:assert/strict');
const {RidingFileSync,normalize,fingerprint}=require('../file-sync.js');
let count=0;
const mk=(id)=>({app:'riding-memo',version:2,profile:{kind:'profile',id:'profile'},horses:id?[{kind:'horse',id:'h'+id,name:'말 '+id}]:[],rides:id?[{kind:'ride',id:'r'+id,date:'2026-12-18',horseId:'h'+id,note:'기록 '+id}]:[]});
const clone=x=>JSON.parse(JSON.stringify(x));
class Handle{
 constructor(text=''){this.name='riding-data.json';this.text=text;this.readPerm='granted';this.writePerm='granted';this.writes=0;this.reject=false;this.failWrite=false}
 async getFile(){const text=this.text;return {text:async()=>text}}
 async queryPermission({mode}){return mode==='readwrite'?this.writePerm:this.readPerm}
 async requestPermission(){this.readPerm='granted';this.writePerm='granted';return 'granted'}
 async isSameEntry(x){return this===x}
 async createWritable(){if(this.failWrite)throw Error('write failure');let value;return {write:async x=>{value=x;await new Promise(r=>setTimeout(r,3))},close:async()=>{this.text=value;this.writes++},abort:async()=>{}}}
}
function rig({local=mk(),cache=true,store,handle=new Handle(),environment}={}){
 const data={local:clone(local),cache};
 const st=store||{saved:null,async get(){return this.saved},async set(v){this.saved={...v}},async clear(){this.saved=null}};
 const env=environment||{showSaveFilePicker:async()=>handle,showOpenFilePicker:async()=>[handle]};
 const sync=new RidingFileSync({getSnapshot:()=>data.local,replaceSnapshot:v=>{data.local=clone(v);data.cache=true},hasCache:()=>data.cache,onStatus:i=>{data.status=i},store:st,environment:env});
 return {sync,data,st,handle};
}
async function idle(s){for(let i=0;i<5;i++){const p=s.tail;await p;if(p===s.tail)break}}
(async()=>{
 // creation and repeated automated writes
 const a=rig({local:mk('one')});await a.sync.init();assert.equal(a.data.status.state,'none');
 await a.sync.choose(true);await idle(a.sync);assert.equal(a.data.status.state,'ready');assert.equal(JSON.parse(a.handle.text).horses[0].id,'hone');
 a.data.local=mk('two');a.sync.changed();await idle(a.sync);assert.equal(JSON.parse(a.handle.text).horses[0].id,'htwo');count++;
 // reopen after browser cache was cleared but handle retained
 const b=rig({local:mk(),cache:false,store:a.st,handle:a.handle});await b.sync.init();await idle(b.sync);assert.equal(b.data.local.horses[0].id,'htwo');assert.equal(b.data.status.state,'ready');count++;
 // permission expired: do not write while permission is missing, then flush local edits safely
 a.handle.writePerm='prompt';b.data.local=mk('three');b.sync.changed();await idle(b.sync);assert.equal(b.data.status.state,'permission');assert.equal(JSON.parse(a.handle.text).horses[0].id,'htwo');
 await b.sync.resume();await idle(b.sync);assert.equal(JSON.parse(a.handle.text).horses[0].id,'hthree');count++;
 // external edits and local edits must not overwrite each other
 a.handle.text=JSON.stringify(mk('external'));b.data.local=mk('local');b.sync.changed();await idle(b.sync);assert.equal(b.data.status.state,'conflict');assert.equal(JSON.parse(a.handle.text).horses[0].id,'hexternal');assert.equal(b.data.local.horses[0].id,'hlocal');count++;
 // user explicitly uses file snapshot after collision
 await b.sync.useDisk();await idle(b.sync);assert.equal(b.data.local.horses[0].id,'hexternal');assert.equal(b.data.status.state,'ready');count++;
 // no local cache, user manually reconnects after clearing all browser data
 let c=rig({local:mk(),cache:false,handle:a.handle});await c.sync.choose(false);await idle(c.sync);assert.equal(c.data.local.horses[0].id,'hexternal');count++;
 // choose existing different file with non-empty local data
 let d=rig({local:mk('local'),handle:a.handle});await d.sync.choose(true);assert.equal(d.data.status.state,'conflict');assert.equal(JSON.parse(a.handle.text).horses[0].id,'hexternal');count++;
 // live concurrent edits are serialized and newest snapshot wins
 c.data.local=mk('first');c.sync.changed();c.data.local=mk('latest');c.sync.changed();await idle(c.sync);assert.equal(JSON.parse(a.handle.text).horses[0].id,'hlatest');count++;
 // write failures preserve prior disk snapshot and local draft
 a.handle.failWrite=true;c.data.local=mk('write-failure');c.sync.changed();await idle(c.sync);assert.equal(c.data.status.state,'error');assert.equal(c.data.local.horses[0].id,'hwrite-failure');assert.equal(JSON.parse(a.handle.text).horses[0].id,'hlatest');a.handle.failWrite=false;await c.sync.resume();await idle(c.sync);assert.equal(JSON.parse(a.handle.text).horses[0].id,'hwrite-failure');count++;
 // after disconnect, writes don't affect the file
 await c.sync.disconnect();c.data.local=mk('disconnected');c.sync.changed();await idle(c.sync);assert.equal(JSON.parse(a.handle.text).horses[0].id,'hwrite-failure');count++;
 // reject invalid file without overwriting it
 const wrong=new Handle('not valid JSON'),e=rig({local:mk('safe'),handle:wrong});await e.sync.choose(true);assert.equal(wrong.text,'not valid JSON');assert.equal(e.data.local.horses[0].id,'hsafe');count++;
 // unsupported browser
 const f=rig({environment:{}});await f.sync.init();assert.equal(f.data.status.state,'unsupported');count++;
 // if external file changes during startup and local cache equals baseline, restore disk
 const g=rig({local:mk('base')});await g.sync.choose(true);await idle(g.sync);g.handle.text=JSON.stringify(mk('remote'));const h=rig({local:mk('base'),cache:true,store:g.st,handle:g.handle});await h.sync.init();await idle(h.sync);assert.equal(h.data.local.horses[0].id,'hremote');count++;
 // missing handle permission does not discard data, permission grant restores
 g.handle.readPerm='prompt';g.handle.writePerm='prompt';const i=rig({local:mk('remote'),store:g.st,handle:g.handle});await i.sync.init();assert.equal(i.data.status.state,'permission');await i.sync.resume();await idle(i.sync);assert.equal(i.data.status.state,'ready');count++;
 console.log('PASS:',count,'file sync scenarios');
})().catch(e=>{console.error(e);process.exit(1)});
