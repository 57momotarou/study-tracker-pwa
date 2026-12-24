const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm'),{execFileSync}=require('node:child_process'),{webcrypto}=require('node:crypto');
const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'study-unit-')),pack=path.join(tmp,'fixture.mstudy');
const ctx=vm.createContext({crypto:webcrypto,TextEncoder,TextDecoder,Uint8Array,atob,console});
vm.runInContext(fs.readFileSync(path.join(root,'materials.js'),'utf8'),ctx);
(async()=>{
  execFileSync(process.env.PYTHON||'python',['tests/materials_generator.py',pack],{cwd:root,stdio:'inherit'});
  ctx.envelope=JSON.parse(fs.readFileSync(pack,'utf8'));
  await assert.rejects(vm.runInContext("decryptMaterialBundle(envelope,'bad-password')",ctx),/パスフレーズ/);
  ctx.bundle=await vm.runInContext("decryptMaterialBundle(envelope,'test-password-123')",ctx);
  assert.equal(ctx.bundle.kind,"slide");
  assert.equal(vm.runInContext("validateMaterialBundle({...bundle,kind:'summary',questions:[]}).kind",ctx),"summary");
  assert.throws(()=>vm.runInContext("validateMaterialBundle({...bundle,kind:'summary'})",ctx),/出典/);
  assert.equal(ctx.bundle.pages.length,2);assert.equal(ctx.bundle.questions.length,1);
  assert.equal(ctx.bundle.questions[0].sources[0].page,1);
  for(const [expr,expected] of [
    ["studyAnswerCorrect(bundle.questions[0],'Alpha','choice')",true],
    ["studyAnswerCorrect(bundle.questions[0],'Beta','choice')",false],
    ["studyAnswerCorrect(bundle.questions[0],' ＡＬＰＨＡ。 ','written')",true],
    ["studyAnswerCorrect(bundle.questions[0],'Beta','written')",false],
    ["studyAnswerCorrect(bundle.questions[0],'','written')",false],
  ])assert.equal(vm.runInContext(expr,ctx),expected);
  assert.throws(()=>vm.runInContext("validateMaterialBundle({...bundle, questions:[{...bundle.questions[0],sources:[{page:3,quote:'bad'}]}]})",ctx),/出典/);
  assert.throws(()=>vm.runInContext("validateMaterialBundle({...bundle, pages:[{...bundle.pages[0],image:'aHR0cA=='}]})",ctx),/出典/);
  assert.throws(()=>vm.runInContext("validateMaterialBundle({...bundle, pdf:'aHR0cA=='})",ctx),/出典/);
  await assert.rejects(vm.runInContext("decryptMaterialBundle({...envelope,nonce:'AAAAAAAAAAAAAAAA'},'test-password-123')",ctx),/パスフレーズ/);
  console.log('PASS Python > WebCrypto, wrong password, modified ciphertext metadata, answer matching, invalid source page, image/PDF magic');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>fs.rmSync(tmp,{recursive:true,force:true}));
