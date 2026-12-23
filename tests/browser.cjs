// Optional browser test with fictional data only. Run node tests/browser.cjs.
const {chromium}=require('playwright'),assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {payload}=require('./demo-fixture.cjs'),root=path.resolve(__dirname,'..');
const types={'.js':'text/javascript','.html':'text/html','.css':'text/css','.json':'application/json','.png':'image/png','.svg':'image/svg+xml'};
const server=http.createServer((req,res)=>{
 const p=path.join(root,new URL(req.url,'http://localhost').pathname==='/'?'index.html':new URL(req.url,'http://localhost').pathname);
 if(!p.startsWith(root+path.sep)){res.writeHead(403).end();return;}try{res.setHeader('Content-Type',types[path.extname(p)]||'text/plain');res.end(fs.readFileSync(p));}catch{res.writeHead(404).end();}
});
(async()=>{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const browser=await chromium.launch({headless:true,executablePath:process.env.STUDY_CHROME_PATH||undefined,args:['--no-sandbox','--disable-dev-shm-usage']});
 try{
  const context=await browser.newContext({viewport:{width:390,height:844},timezoneId:'Asia/Tokyo'}),page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
  await page.goto('http://127.0.0.1:'+server.address().port+'/');
  await page.evaluate(()=>navigator.serviceWorker.ready);await page.waitForFunction('!!navigator.serviceWorker.controller');
  await page.getByRole('button',{name:'資料・一問一答を使う'}).click();
  await page.getByRole('heading',{name:'学習資料'}).waitFor();
  await page.getByRole('button',{name:'‹ 学習管理の初期設定'}).click();
  await page.getByRole('heading',{name:'非公開データを読み込む'}).waitFor();
  await page.getByRole('button',{name:'バックアップを復元'}).waitFor();
  await page.locator('#private-import-input').setInputFiles({name:'fictional.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(payload))});
  await page.waitForFunction('privateDataReady');
  await page.evaluate(()=>{state.enrollments={1:['DEMO-001','DEMO-002']};state.currentSemesterId=1;saveState();render();});
  await page.locator('[data-page="progress"]').click();
  await page.getByText('架空科目A',{exact:true}).first().waitFor();
  await page.evaluate(()=>{changeStudyRecord(1,'DEMO-001',{grade:'A'});});
  await page.reload();await page.waitForFunction('privateDataReady');
  assert.equal(await page.evaluate(()=>getStudyRecord(1,'DEMO-001').grade),'A');
  await page.locator('[data-page="materials"]').click();
  await page.getByRole('heading',{name:'学習資料'}).waitFor();
  for(const w of [320,390,1280]){await page.setViewportSize({width:w,height:844});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));}
  const backup = await page.evaluate(()=>({format:BACKUP_FORMAT,version:BACKUP_VERSION,data:snapshotStudyState()}));
  const fresh=await browser.newContext({viewport:{width:390,height:844},timezoneId:'Asia/Tokyo'});
  const freshPage=await fresh.newPage(); freshPage.on('pageerror',e=>errors.push(e.message));freshPage.on('dialog',d=>d.accept());
  await freshPage.goto('http://127.0.0.1:'+server.address().port+'/');
  await freshPage.getByRole('button',{name:'バックアップを復元'}).waitFor();
  await freshPage.locator('#data-import-input').setInputFiles({name:'fictional-backup.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(backup))});
  await freshPage.waitForFunction('privateDataReady');
  assert.equal(await freshPage.evaluate(()=>getStudyRecord(1,'DEMO-001').grade),'A');
  await freshPage.reload();await freshPage.waitForFunction('privateDataReady');
  assert.equal(await freshPage.evaluate(()=>getStudyRecord(1,'DEMO-001').grade),'A');
  await fresh.close();
  assert.equal(errors.length,0,errors.join('\n'));
  console.log('PASS standalone materials, fictional master loading, record persistence, navigation, widths and cold backup restore');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>server.close());
