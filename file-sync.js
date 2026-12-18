/* Local file persistence for Riding Memo. No networking or cloud storage. */
(function(root){
  const plain=o=>o!==null&&typeof o==="object"&&!Array.isArray(o);
  const copy=o=>JSON.parse(JSON.stringify(o));
  function normalize(obj){
    if(!plain(obj)||obj.app!=="riding-memo"||![2,3].includes(obj.version)||
       !plain(obj.profile)||!Array.isArray(obj.horses)||!Array.isArray(obj.rides))throw new Error("INVALID_FILE");
    const valid=(rows,kind)=>{
      const ids=new Set();
      return rows.map(r=>{
        if(!plain(r)||typeof r.id!=="string"||!r.id||ids.has(r.id))throw new Error("INVALID_FILE");
        ids.add(r.id);
        if(kind==="horse"&&typeof r.name!=="string")throw new Error("INVALID_FILE");
        if(kind==="ride"&&typeof r.date!=="string")throw new Error("INVALID_FILE");
        return {...copy(r),kind};
      });
    };
    return {app:"riding-memo",version:3,profile:{...copy(obj.profile),kind:"profile",id:"profile"},horses:valid(obj.horses,"horse"),rides:valid(obj.rides,"ride")};
  }
  function canonical(o){
    if(Array.isArray(o))return "["+o.map(canonical).join(",")+"]";
    if(plain(o))return "{"+Object.keys(o).sort().map(k=>JSON.stringify(k)+":"+canonical(o[k])).join(",")+"}";
    return JSON.stringify(o);
  }
  async function fingerprint(data){
    const bytes=new TextEncoder().encode(canonical(data));
    const digest=await root.crypto.subtle.digest("SHA-256",bytes);
    return Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,"0")).join("");
  }
  const empty=data=>!data.horses.length&&!data.rides.length&&Object.keys(data.profile).every(k=>["kind","id","lastBackup"].includes(k)||data.profile[k]===""||data.profile[k]===null);
  const options={types:[{description:"승마 일지 JSON",accept:{"application/json":[".json"]}}],excludeAcceptAllOption:true};
  function handleStore(){
    let connection;
    function db(){
      if(!connection)connection=new Promise((resolve,reject)=>{
        const req=root.indexedDB.open("riding-memo-file-connection",1);
        req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains("settings"))req.result.createObjectStore("settings")};
        req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
        req.onblocked=()=>reject(new Error("IDB_BLOCKED"));
      });
      return connection;
    }
    async function op(mode,operation){
      const database=await db();
      return new Promise((resolve,reject)=>{
        const tx=database.transaction("settings",mode),req=operation(tx.objectStore("settings"));
        tx.oncomplete=()=>resolve(req.result);
        tx.onerror=()=>reject(tx.error||req.error);tx.onabort=()=>reject(tx.error||new Error("IDB_ABORTED"));
      });
    }
    return {get:()=>op("readonly",s=>s.get("file")),set:v=>op("readwrite",s=>s.put(v,"file")),clear:()=>op("readwrite",s=>s.delete("file"))};
  }
  class RidingFileSync{
    constructor({getSnapshot,replaceSnapshot,hasCache,onStatus,store=handleStore(),environment=root}){
      this.getSnapshot=getSnapshot;this.replaceSnapshot=replaceSnapshot;this.hasCache=hasCache;
      this.onStatus=onStatus;this.store=store;this.env=environment;
      this.supported=typeof environment.showOpenFilePicker==="function"&&typeof environment.showSaveFilePicker==="function";
      this.handle=null;this.baseHash=null;this.lastSaved=null;this.state=this.supported?"none":"unsupported";
      this.sessionOnly=false;this.tail=Promise.resolve();this.revision=0;this.queued=false;this.switching=false;
      this.emit(this.state);
    }
    emit(state,detail=""){
      this.state=state;this.onStatus({state,detail,name:this.handle?.name||"",lastSaved:this.lastSaved,sessionOnly:this.sessionOnly,supported:this.supported});
    }
    task(fn){
      const next=this.tail.then(fn);
      this.tail=next.catch(()=>{});
      return next;
    }
    async remember(){
      try{await this.store.set({handle:this.handle,baseHash:this.baseHash,lastSaved:this.lastSaved});this.sessionOnly=false}
      catch(e){this.sessionOnly=true}
    }
    async permission(mode){return this.handle?.queryPermission?await this.handle.queryPermission({mode}):"denied"}
    async read(handle=this.handle){
      const file=await handle.getFile(),text=await file.text();
      if(!text.trim())return {data:null,hash:null};
      let data;
      try{data=normalize(JSON.parse(text))}catch(e){throw new Error("INVALID_FILE")}
      return {data,hash:await fingerprint(data)};
    }
    current(){return normalize(this.getSnapshot())}
    async withLock(fn){
      return this.env.navigator?.locks?.request?this.env.navigator.locks.request("riding-memo-file-write",fn):fn();
    }
    fail(e){
      if(e?.name==="AbortError"){this.emit(this.handle?"permission":"none");return}
      if(e?.name==="NotAllowedError"||e?.name==="SecurityError"){this.emit("permission","파일 접근 권한을 다시 허용해 주세요.");return}
      this.emit("error",e?.message==="INVALID_FILE"?"승마 일지 JSON 파일이 아니거나 파일 내용이 손상되었어요. 원본은 변경하지 않았어요.":"파일에 접근하거나 저장하지 못했어요. 브라우저에 있는 기록을 유지했어요.");
    }
    async init(){
      if(!this.supported)return;
      this.emit("loading");
      try{
        const saved=await this.store.get();
        if(!saved?.handle){this.emit("none");return}
        this.handle=saved.handle;this.baseHash=saved.baseHash??null;this.lastSaved=saved.lastSaved??null;
        if(await this.permission("read")!=="granted"){this.emit("permission");return}
        await this.task(()=>this.reconcile());
      }catch(e){this.fail(e)}
    }
    async choose(create){
      if(!this.supported||this.switching)return;
      // File picker must run immediately within the user's click.
      const oldState=this.state;
      this.switching=true;
      try{
        const selected=create?await this.env.showSaveFilePicker({...options,suggestedName:"riding-data.json"}):
          (await this.env.showOpenFilePicker({...options,multiple:false}))[0];
        if(!selected)return;
        await this.task(async()=>{
          // Validate the chosen file before replacing the previous connection.
          const disk=await this.read(selected);
          if(!disk.data&&!create){throw new Error("INVALID_FILE")}
          let same=false;
          if(this.handle?.isSameEntry){try{same=await this.handle.isSameEntry(selected)}catch(e){}}
          if(!same){this.baseHash=null;this.lastSaved=null}
          this.handle=selected;
          await this.remember();
          if(!disk.data&&create){
            // The picker may choose an existing file. Only a genuinely empty file is initialized.
            if(await this.permission("readwrite")!=="granted"){this.emit("permission");return}
            await this.withLock(()=>this.flush(true));
          }else await this.reconcile(disk);
        });
      }catch(e){
        if(e?.name==="AbortError"){this.emit(oldState);return}
        // A bad newly selected file must not disable an existing good connection.
        if(e?.message==="INVALID_FILE"){
          this.emit(oldState,"선택한 파일이 유효한 승마 일지 JSON이 아니에요. 변경하지 않았어요.");
        }else this.fail(e);
      }finally{this.switching=false;if(this.state==="ready"&&this.handle)this.changed(false)}
    }
    async resume(){
      if(!this.handle)return;
      // Prompt before any asynchronous queue/IDB operation so the click activation is preserved.
      try{
        const p=await this.handle.requestPermission({mode:"readwrite"});
        if(p!=="granted"){this.emit("permission");return}
        await this.task(()=>this.reconcile());
      }catch(e){this.fail(e)}
    }
    async adopt(disk){
      this.replaceSnapshot(copy(disk.data));
      this.baseHash=disk.hash;this.lastSaved=new Date().toISOString();
      await this.remember();
    }
    async reconcile(preRead){
      this.emit("loading");
      const disk=preRead||await this.read();
      const local=this.current(), lh=await fingerprint(local);
      if(!disk.data){
        if(this.baseHash!==null){this.emit("conflict","연결된 파일이 비어 있어요. 자동으로 덮어쓰지 않았어요.");return}
        if(await this.permission("readwrite")!=="granted"){this.emit("permission");return}
        await this.withLock(()=>this.flush(true));return;
      }
      if(lh===disk.hash){
        this.baseHash=disk.hash;this.lastSaved=this.lastSaved||new Date().toISOString();await this.remember();
      }else if(!this.hasCache()||(!this.baseHash&&empty(local))||(this.baseHash&&lh===this.baseHash)){
        // No local records, or local cache is unchanged since last sync. Prefer the selected file.
        await this.adopt(disk);
      }else if(this.baseHash&&disk.hash===this.baseHash){
        // The local cache contains unsaved edits and the connected disk file has not changed.
        if(await this.permission("readwrite")!=="granted"){this.emit("permission");return}
        await this.withLock(()=>this.flush());return;
      }else{
        this.emit("conflict","파일 기록과 브라우저 기록이 달라요. 자동 덮어쓰기를 중지했어요.");return;
      }
      if(await this.permission("readwrite")==="granted"){
        this.emit("ready");
        if(await fingerprint(this.current())!==this.baseHash)this.changed(false);
      }else this.emit("permission","파일 기록을 읽었어요. 자동 저장을 하려면 쓰기 권한을 허용해 주세요.");
    }
    changed(increment=true){
      if(increment)this.revision++;
      if(!this.handle||this.switching||!["ready","saving"].includes(this.state)||this.queued)return;
      this.queued=true;this.emit("saving");
      this.task(async()=>{
        this.queued=false;
        if(!["ready","saving"].includes(this.state))return;
        try{await this.withLock(()=>this.flush())}catch(e){this.fail(e)}
      });
    }
    async flush(allowEmpty=false){
      if(await this.permission("readwrite")!=="granted"){this.emit("permission");return}
      const at=this.revision;
      const data=this.current(), hash=await fingerprint(data);
      const disk=await this.read();
      if(disk.hash===hash){
        this.baseHash=hash;this.lastSaved=this.lastSaved||new Date().toISOString();
        await this.remember();this.emit("ready");return;
      }
      if((disk.hash===null&&!allowEmpty)||disk.hash!==this.baseHash){
        this.emit("conflict","저장 파일이 다른 곳에서 변경됐어요. 자동 덮어쓰기를 중지했어요.");return;
      }
      this.emit("saving");
      let writer;
      try{
        writer=await this.handle.createWritable();
        await writer.write(JSON.stringify({...data,exported:new Date().toISOString()},null,2));
        await writer.close();writer=null;
      }catch(e){
        if(writer?.abort){try{await writer.abort()}catch(x){}}
        throw e;
      }
      // Do not claim persistence until the newly written file can be read back.
      const verified=await this.read();
      if(verified.hash!==hash){this.emit("conflict","저장 직후 파일이 변경되었어요. 자동 저장을 일시 중지했어요.");return}
      this.baseHash=hash;this.lastSaved=new Date().toISOString();await this.remember();
      this.emit("ready");
      if(at!==this.revision)this.changed(false);
    }
    async useDisk(){
      if(!this.handle)return;
      try{
        await this.task(async()=>{
          const disk=await this.read();
          if(!disk.data){throw new Error("INVALID_FILE")}
          await this.adopt(disk);
          if(await this.permission("readwrite")==="granted"){this.emit("ready");this.changed(false)}
          else this.emit("permission");
        });
      }catch(e){this.fail(e)}
    }
    async disconnect(){
      try{
        await this.task(async()=>{await this.store.clear();this.handle=null;this.baseHash=null;this.lastSaved=null;this.sessionOnly=false;this.emit("none")});
      }catch(e){this.emit("error","연결 해제 정보를 저장하지 못했어요. 다시 시도해 주세요.")}
    }
  }
  const exp={RidingFileSync,normalize,fingerprint};
  if(typeof module!=="undefined"&&module.exports)module.exports=exp;
  else root.RidingFileSync=RidingFileSync;
})(globalThis);
