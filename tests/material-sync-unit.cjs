const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm'),{execFileSync}=require('node:child_process'),{webcrypto,createHash}=require('node:crypto');
const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'study-sync-unit-')),pack=path.join(tmp,'fictional.mstudy');
const storage=new Map(),stored=new Map();
const ctx=vm.createContext({crypto:webcrypto,TextEncoder,TextDecoder,Uint8Array,atob,console,Blob,AbortController,setTimeout,clearTimeout,
  document:{hidden:false,querySelectorAll(){return []},querySelector(){return null},getElementById(){return null}},
  navigator:{onLine:true},localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v)}});
vm.runInContext(fs.readFileSync(path.join(root,'materials.js'),'utf8'),ctx);
vm.runInContext(fs.readFileSync(path.join(root,'material-sync.js'),'utf8'),ctx);
ctx.stored=stored;
vm.runInContext("materialStore=async (action,value)=>action==='all'?Array.from(stored.values()):action==='put'?stored.set(value.id,value):action==='delete'?stored.delete(value):stored.get(value)",ctx);
(async()=>{
 const key='A'.repeat(43),password=createHash('sha256').update('study-material-sync-v1:material:'+key).digest('hex');
 assert.equal(await vm.runInContext("materialSyncDerive('"+key+"','material')",ctx),password);
 execFileSync(process.env.PYTHON||'python',['tests/materials_generator.py',pack,password],{cwd:root,stdio:'inherit'});
 const raw=fs.readFileSync(pack);
 ctx.env=JSON.parse(raw.toString());ctx.password=password;
 const material=await vm.runInContext('decryptMaterialBundle(env,password)',ctx);
 const item={id:material.id,revision:'ab-cd',size:raw.length};
 let revision=item.revision, fail=false, downloads=0, calls=[], items=[item], deleted=[];
 ctx.fetch=async (url,options)=>{
   calls.push(url); assert.equal(options.redirect,'error');assert.equal(options.credentials,'omit');
   assert.equal(options.headers.Authorization,'Bearer '+createHash('sha256').update('study-material-sync-v1:auth:'+key).digest('hex'));
   if(fail)throw Error('offline simulation');
   if(url.endsWith('/v1/catalog'))return new Response(JSON.stringify({format:'study-material-sync-v1',items:items.map(x=>({...x,revision})),deleted}));
   assert.equal(url,'https://192.168.1.20:8766/v1/materials/'+item.id+'/'+revision);downloads++;return new Response(raw);
 };
 vm.runInContext("localStorage.setItem(MATERIAL_SYNC_SETTINGS,JSON.stringify({host:'192.168.1.20',secret:'"+key+"',auto:true}))",ctx);
 await vm.runInContext('runMaterialSync(true)',ctx);
 assert.equal(stored.size,1);assert.equal(downloads,1);assert.equal(stored.get(item.id).questions[0].answer,'Alpha');
 await vm.runInContext('runMaterialSync(true)',ctx);assert.equal(downloads,1);
 revision='ef-cd';
 await vm.runInContext('runMaterialSync(true)',ctx);assert.equal(downloads,2);assert.equal(stored.size,1);
 fail=true;await vm.runInContext('runMaterialSync(true)',ctx);assert.equal(stored.size,1);
 fail=false;items=[];await vm.runInContext('runMaterialSync(true)',ctx);assert.equal(stored.size,1);
 deleted=[item.id];await vm.runInContext('runMaterialSync(true)',ctx);assert.equal(stored.size,0);
 stored.set(item.id,{...material,syncRevision:null});await vm.runInContext('runMaterialSync(true)',ctx);assert.equal(stored.size,1);
 items=[item];deleted=[item.id];await vm.runInContext('runMaterialSync(true)',ctx);assert.equal(stored.size,1);assert.equal(downloads,2);
 for (const host of ['8.8.8.8','192.168.1.20@evil.example','192.168.1.20:9999','127.0.0.1','192.168.01.20'])
   assert.throws(()=>vm.runInContext("validateMaterialSyncConfig({host:"+JSON.stringify(host)+",secret:'"+key+"'})",ctx));
 assert(calls.every(u=>u.startsWith('https://192.168.1.20:8766/')&&!u.includes(key)));
 console.log('PASS JS sync, SHA-256 derivation, decrypt/store, revision deduplication, failed sync preservation and LAN-only URL validation');
})().catch(err=>{console.error(err);process.exitCode=1;}).finally(()=>fs.rmSync(tmp,{recursive:true,force:true}));
