// Synthetic-only browser test. Run: node tests/materials.cjs
const {chromium}=require('playwright'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'study-material-test-')),pack=path.join(tmp,'fixture.mstudy');
const types={'.js':'text/javascript','.html':'text/html','.css':'text/css','.json':'application/json','.png':'image/png','.svg':'image/svg+xml'};
const server=http.createServer((req,res)=>{const url=new URL(req.url,'http://localhost');const p=path.join(root,url.pathname==='/'?'index.html':url.pathname);if(!p.startsWith(root+path.sep)){res.writeHead(403).end();return;}try{res.setHeader('Content-Type',types[path.extname(p)]||'text/plain');res.end(fs.readFileSync(p));}catch{res.writeHead(404).end();}});
(async()=>{
  execFileSync(process.env.PYTHON||'python',['tests/materials_generator.py',pack],{cwd:root,stdio:'inherit'});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const browser=await chromium.launch({headless:true,executablePath:process.env.STUDY_CHROME_PATH||undefined,args:['--no-sandbox','--disable-dev-shm-usage']});
  try {
    const context=await browser.newContext({viewport:{width:390,height:844}}),page=await context.newPage(),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto('http://127.0.0.1:'+server.address().port+'/');
    await page.evaluate(()=>navigator.serviceWorker.ready);
    await page.waitForFunction('!!navigator.serviceWorker.controller');
    // The independent materials feature can open without any school data.
    const open=()=>page.getByRole('button',{name:'資料・一問一答を使う'}).click();
    await open();
    await page.locator('#materials-content input[type=file]').setInputFiles(pack);
    await page.locator('#materials-content input[type=password]').fill('wrong-password');
    await page.getByRole('button',{name:'資料を読み込む'}).click();
    await page.getByText('パスフレーズが違うか、ファイルが破損しています。').waitFor();
    assert.equal(await page.evaluate(async()=> (await materialStore('all')).length),0);
    await page.locator('#materials-content input[type=password]').fill('test-password-123');
    await page.getByRole('button',{name:'資料を読み込む'}).click();
    await page.getByRole('heading',{name:'Synthetic lecture'}).waitFor();
    await page.getByRole('button',{name:'選択式で始める'}).click();
    await page.getByText('What is the sample code?').waitFor();
    await page.getByRole('radio',{name:'Beta'}).check();
    await page.getByRole('button',{name:'回答する'}).click();
    await page.getByText('× 不正解').waitFor();
    await page.getByText('出典：スライド p. 1').waitFor();
    await page.getByRole('button',{name:'該当ページを開く'}).click();
    await page.getByRole('img',{name:'スライド 1 ページ'}).waitFor();
    assert.equal(await page.getByRole('img',{name:'スライド 1 ページ'}).evaluate(img=>img.complete&&img.naturalWidth>0),true);
    await page.getByRole('button',{name:'‹ 戻る'}).click();
    await page.getByText('× 不正解').waitFor();
    await page.getByRole('button',{name:'結果を見る'}).click();
    await page.getByText('0 / 1 問正解').waitFor();
    await page.getByRole('button',{name:'間違えた問題だけもう一度'}).click();
    await page.getByRole('radio',{name:'Alpha'}).check();
    await page.getByRole('button',{name:'回答する'}).click();
    await page.getByText('○ 正解！').waitFor();
    await page.getByRole('button',{name:'結果を見る'}).click();
    await page.getByRole('button',{name:'資料詳細に戻る'}).click();
    await page.getByRole('button',{name:'記述式で始める'}).click();
    await page.getByRole('textbox',{name:'答え'}).fill('ＡＬＰＨＡ');
    await page.getByRole('button',{name:'回答する'}).click();
    await page.getByText('○ 正解！').waitFor();
    await page.getByRole('button',{name:'結果を見る'}).click();
    await page.getByRole('button',{name:'資料詳細に戻る'}).click();
    await page.getByRole('button',{name:'まとめを読む'}).click();
    await page.getByText('Test summary').waitFor();
    for(const w of [320,390,1280]){await page.setViewportSize({width:w,height:844});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));}
    await context.setOffline(true);await page.reload();await open();
    await page.getByRole('button',{name:/Synthetic lecture/}).click();
    await page.getByRole('button',{name:'スライドを読む'}).click();
    await page.getByRole('img',{name:'スライド 1 ページ'}).waitFor();
    assert.equal(errors.length,0,errors.join('\n'));
    console.log('PASS wrong password, encrypted import, choice feedback, page link, retry, written answer, summary, layout widths, offline reload');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{server.close();fs.rmSync(tmp,{recursive:true,force:true});});
