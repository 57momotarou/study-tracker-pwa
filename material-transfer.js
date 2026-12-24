// Offline archive import. All file access is local; never call fetch here.
const MATERIAL_TRANSFER_FORMAT='study-material-transfer-v1';
const MATERIAL_TRANSFER_SETTINGS='study-tracker-pwa-material-transfer-v1';
const MATERIAL_TRANSFER_LEGACY='study-tracker-pwa-material-sync-v1';
const MATERIAL_TRANSFER_MAGIC='MSTUDY-BATCH-1\n';
const MATERIAL_TRANSFER_MAX=2*1024**3;
const MATERIAL_TRANSFER_KEY=/^[A-Za-z0-9_-]{43}$/;
const MATERIAL_TRANSFER_ID=/^[a-f0-9]{64}$/;

function getMaterialTransferSettings(){
  try{
    const raw=localStorage.getItem(MATERIAL_TRANSFER_SETTINGS);
    if(raw){
      const cfg=JSON.parse(raw);
      return typeof cfg.secret==='string'&&MATERIAL_TRANSFER_KEY.test(cfg.secret)?cfg:null;
    }
    // Only reuse the old key. Do not initiate any LAN communication.
    const old=JSON.parse(localStorage.getItem(MATERIAL_TRANSFER_LEGACY)||'null');
    return typeof old?.secret==='string'&&MATERIAL_TRANSFER_KEY.test(old.secret)?{secret:old.secret}:null;
  }catch{return null;}
}
async function materialTransferDerive(secret,purpose){
  if(!MATERIAL_TRANSFER_KEY.test(secret))throw new Error('PCで表示した43文字の取り込みキーを確認してください。');
  if(!globalThis.crypto?.subtle)throw new Error('HTTPSの学習アプリで読み込んでください。');
  const buf=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('study-material-sync-v1:'+purpose+':'+secret));
  return Array.from(new Uint8Array(buf),x=>x.toString(16).padStart(2,'0')).join('');
}
async function materialTransferDigest(blob){
  const buf=await crypto.subtle.digest('SHA-256',await blob.arrayBuffer());
  return Array.from(new Uint8Array(buf),x=>x.toString(16).padStart(2,'0')).join('');
}
async function materialTransferManifest(file,secret){
  if(!MATERIAL_TRANSFER_KEY.test(secret))throw new Error('PCで表示した43文字の取り込みキーを確認してください。');
  const magicSize=MATERIAL_TRANSFER_MAGIC.length;
  if(file.size> MATERIAL_TRANSFER_MAX || file.size<magicSize+4+32)throw new Error('一括資料ファイルのサイズが正しくありません（2GBまで）。');
  const first=await file.slice(0,magicSize+4).arrayBuffer();
  if(new TextDecoder().decode(first.slice(0,magicSize))!==MATERIAL_TRANSFER_MAGIC)throw new Error('PCで書き出した一括資料（.mstudybatch）を選択してください。');
  const size=new DataView(first).getUint32(magicSize,false),start=magicSize+4,end=start+size;
  if(!size||size>1024*1024||end+32>file.size)throw new Error('資料一覧が破損しています。');
  const [body,signature,signing]=await Promise.all([file.slice(start,end).arrayBuffer(),file.slice(end,end+32).arrayBuffer(),materialTransferDerive(secret,'archive')]);
  const key=await crypto.subtle.importKey('raw',Uint8Array.from(signing.match(/../g),v=>parseInt(v,16)),{name:'HMAC',hash:'SHA-256'},false,['verify']);
  if(!await crypto.subtle.verify('HMAC',key,signature,body))throw new Error('取り込みキーが違うか、ファイルが破損しています。');
  const manifest=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body));
  const invalid=()=>{throw new Error('一括資料の一覧が正しくありません。PCから書き出し直してください。');};
  if(!manifest||manifest.format!==MATERIAL_TRANSFER_FORMAT||manifest.version!==1||
      !Number.isSafeInteger(manifest.createdAt)||manifest.createdAt<=0||
      !Array.isArray(manifest.items)||manifest.items.length>1000||!Array.isArray(manifest.deleted)||manifest.deleted.length>3000)invalid();
  let offset=end+32;const ids=new Set(),items=[];
  for(const item of manifest.items){
    if(!item||typeof item.id!=='string'||!MATERIAL_TRANSFER_ID.test(item.id)||ids.has(item.id)||
      typeof item.revision!=='string'||! /^[a-f0-9]{1,24}-[a-f0-9]{1,16}$/.test(item.revision)||
      typeof item.sha256!=='string'||!MATERIAL_TRANSFER_ID.test(item.sha256)||
      !Number.isSafeInteger(item.size)||item.size<=0||item.size>MATERIAL_MAX||offset+item.size>file.size)invalid();
    ids.add(item.id);items.push({...item,offset});offset+=item.size;
  }
  if(offset!==file.size||new Set(manifest.deleted).size!==manifest.deleted.length||
    manifest.deleted.some(id=>typeof id!=='string'||!MATERIAL_TRANSFER_ID.test(id)||ids.has(id)))invalid();
  return {...manifest,items};
}
async function importMaterialBatch(file,secret,progress=()=>{},approve=()=>true){
  const manifest=await materialTransferManifest(file,secret);
  const [source,password,rows]=await Promise.all([materialTransferDerive(secret,'source'),materialTransferDerive(secret,'material'),materialStore('all')]);
  const previous=getMaterialTransferSettings();
  if(previous?.secret===secret&&Number.isSafeInteger(previous.lastExportedAt)&&manifest.createdAt<previous.lastExportedAt)
    throw new Error('以前に取り込んだものより古いファイルです。PCから最新の一括ファイルを書き出してください。');
  const current=new Map(rows.map(r=>[r.id,r]));
  const sameSource=id=>current.get(id)?.syncRevision?.startsWith(source+':');
  const updates=manifest.items.filter(i=>!current.has(i.id)||(sameSource(i.id)&&current.get(i.id).syncRevision!==source+':'+i.revision));
  const removals=manifest.deleted.filter(sameSource);
  const skipped=manifest.items.length-updates.length;
  if(!approve({updates:updates.length,removals:removals.length,skipped}))return {cancelled:true};
  // Authenticate each payload before changing the database. Read individual
  // file slices to keep memory bounded even with a large archive.
  for(let n=0;n<manifest.items.length;n++){
    const item=manifest.items[n];
    progress('ファイルを確認しています（'+(n+1)+'/'+manifest.items.length+'）…');
    if(await materialTransferDigest(file.slice(item.offset,item.offset+item.size))!==item.sha256)
      throw new Error('一括ファイルが破損しています。書き出し直してください。既存資料はそのままです。');
  }
  let updated=0,removed=0;
  try{
    for(const item of updates){
      progress('資料を取り込んでいます（'+(updated+1)+'/'+updates.length+'）…');
      const blob=file.slice(item.offset,item.offset+item.size,'application/octet-stream');
      const bundle=await decryptMaterialBundle(JSON.parse(await blob.text()),password);
      if(bundle.id!==item.id)throw new Error('資料の識別情報が一致しません。');
      await materialStore('put',{...bundle,original:blob,importedAt:Date.now(),syncRevision:source+':'+item.revision});
      updated++;
    }
    // Never delete simply because a file is absent. Only authenticated explicit
    // deletion markers from the same PC, after all updates succeeded.
    for(const id of removals){await materialStore('delete',id);removed++;}
  }catch(err){
    throw new Error((updated||removed?'更新済み '+updated+'件・削除済み '+removed+'件。残りは再試行できます。 ':'')+(err.message||'取り込みに失敗しました。'));
  }
  return {updated,removed,skipped,createdAt:manifest.createdAt};
}
let materialTransferMessage='';
function renderMaterialTransferPanel(){
  const box=materialCard('PCから一括取り込み');
  box.append(materialStatus('PCで書き出した一括資料ファイルをUSB等で移し、ここで選んでください。Wi-Fi接続・証明書は不要です。'));
  let saved=getMaterialTransferSettings();
  const form=materialEl('form',undefined,'material-form');form.dataset.dirty='false';
  const file=materialEl('input');file.type='file';file.required=true;file.setAttribute('aria-label','一括資料ファイル');
  form.append(file);
  const keyBox=materialEl('div',undefined,'material-form');
  const key=materialEl('input');key.type='password';key.autocomplete='off';key.autocapitalize='none';key.spellcheck=false;key.placeholder='PCの取り込みキー（43文字）';key.setAttribute('aria-label','取り込みキー');
  const remember=materialEl('input');remember.type='checkbox';remember.checked=true;
  const label=materialEl('label',undefined,'material-option');label.append(remember,materialEl('span','この端末に取り込みキーを保存'));
  const edit=materialButton('取り込みキーを変更',()=>{saved=null;keyBox.replaceChildren(key,label);key.required=true;form.dataset.dirty='true';});
  function drawKey(){
    keyBox.replaceChildren();
    if(saved){key.required=false;keyBox.append(materialStatus('取り込みキー保存済み'),edit);}
    else{key.required=true;keyBox.append(key,label);}
  }
  drawKey();
  const submit=materialButton('一括取り込み',()=>{},true);submit.type='submit';
  const status=materialStatus(materialTransferMessage);
  form.append(keyBox,submit,status);form.addEventListener('input',()=>{form.dataset.dirty='true';});
  form.addEventListener('submit',async e=>{
    e.preventDefault();if(materialBusy||!file.files[0])return;
    const secret=saved?.secret||key.value.trim();
    materialBusy=true;dataTransferInProgress=true;submit.disabled=true;edit.disabled=true;key.disabled=true;file.disabled=true;remember.disabled=true;
    document.activeElement?.blur?.();
    status.textContent='一括ファイルを確認しています…';
    let completed=false;
    try{
      const result=await importMaterialBatch(file.files[0],secret,m=>status.textContent=m,plan=>
        !plan.removals||confirm('資料 '+plan.updates+'件を更新し、このPCから登録した資料 '+plan.removals+'件を削除します。学習記録・手動取り込み資料はそのままです。続けますか？'));
      if(result.cancelled){status.textContent='取り込みを取り消しました。';return;}
      materialTransferMessage=result.updated+'件更新・'+result.removed+'件削除'+(result.skipped?'（既存 '+result.skipped+'件を保持）':'')+'しました。';
      try{
        if(saved||remember.checked)localStorage.setItem(MATERIAL_TRANSFER_SETTINGS,JSON.stringify({secret,lastExportedAt:result.createdAt}));
        else localStorage.removeItem(MATERIAL_TRANSFER_SETTINGS);
        localStorage.removeItem(MATERIAL_TRANSFER_LEGACY);
      }catch{materialTransferMessage+=' 取り込みキーを保存できませんでした。次回も入力してください。';}
      key.value='';form.dataset.dirty='false';completed=true;
    }catch(err){status.textContent=err.message||'一括取り込みに失敗しました。';}
    finally{
      materialBusy=false;dataTransferInProgress=false;submit.disabled=false;edit.disabled=false;key.disabled=false;file.disabled=false;remember.disabled=false;
      if(completed&&document.getElementById('page-materials')?.classList.contains('active')&&materialView.screen==='library')renderMaterialsPage();
      if(completed&&typeof applyPendingUpdate==='function')applyPendingUpdate();
    }
  });
  box.append(form);
  if(saved)box.append(materialButton('保存済みキーを解除',()=>{
    if(materialBusy)return;
    if(!confirm('この端末の取り込みキーだけを解除します。登録済み資料は削除しません。'))return;
    try{
      localStorage.removeItem(MATERIAL_TRANSFER_SETTINGS);localStorage.removeItem(MATERIAL_TRANSFER_LEGACY);
      saved=null;key.value='';drawKey();status.textContent='取り込みキーを解除しました。';
    }catch{status.textContent='キーを解除できませんでした。';}
  }));
  return box;
}
