const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm'),{execFileSync}=require('node:child_process'),{webcrypto}=require('node:crypto');
const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'study-transfer-')),stored=new Map(),storage=new Map();
const key='A'.repeat(43); // synthetic key, never used for real materials
const ctx=vm.createContext({crypto:webcrypto,TextEncoder,TextDecoder,Uint8Array,atob,console,Blob,stored,
  localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)}});
for(const f of ['materials.js','material-transfer.js'])vm.runInContext(fs.readFileSync(path.join(root,f),'utf8'),ctx);
vm.runInContext("materialStore=async (action,value)=>action==='all'?Array.from(stored.values()):action==='put'?stored.set(value.id,value):action==='delete'?stored.delete(value):stored.get(value)",ctx);
const run=expr=>vm.runInContext(expr,ctx);
(async()=>{
 execFileSync(process.env.PYTHON||'python',['tests/material_transfer.py',tmp,key],{cwd:root,stdio:'inherit'});
 ctx.key=key;ctx.file=new Blob([fs.readFileSync(path.join(tmp,'first.mstudybatch'))]);
 ctx.next=new Blob([fs.readFileSync(path.join(tmp,'second.mstudybatch'))]);
 const first=await run('materialTransferManifest(file,key)'),id=first.items[0].id;
 assert.equal(first.items.length,1);
 assert.equal(await run('materialTransferDerive(key,"source")'),require('node:crypto').createHash('sha256').update('study-material-sync-v1:source:'+key).digest('hex'));
 await assert.rejects(run('importMaterialBatch(file,"B".repeat(43))'),/キーが違う/);assert.equal(stored.size,0);
 const raw=Buffer.from(await ctx.file.arrayBuffer());raw[raw.length-1]^=1;ctx.bad=new Blob([raw]);
 await assert.rejects(run('importMaterialBatch(bad,key)'),/破損/);assert.equal(stored.size,0);
 assert.equal((await run('importMaterialBatch(file,key)')).updated,1);
 assert.equal(stored.get(id).kind,'summary');
 assert.equal((await run('importMaterialBatch(file,key)')).skipped,1);
 stored.set('manual',{id:'manual',syncRevision:null});
 assert.equal((await run('importMaterialBatch(next,key,()=>{},()=>false)')).cancelled,true);assert.equal(stored.size,2);
 const result=await run('importMaterialBatch(next,key)');
 assert.equal(result.removed,1);assert.equal(result.updated,1);assert(stored.has('manual'));assert(!stored.has(id));
 storage.set('study-tracker-pwa-material-transfer-v1',JSON.stringify({secret:key,lastExportedAt:result.createdAt}));
 await assert.rejects(run('importMaterialBatch(file,key)'),/古いファイル/);
 console.log('PASS offline archive, Python/WebCrypto cross-compatibility, wrong key, corruption, deduplication, explicit deletion, cancellation, manual records, old archive rejection');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>fs.rmSync(tmp,{recursive:true,force:true}));
