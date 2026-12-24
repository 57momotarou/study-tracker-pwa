// PC-to-device pull only. The app never sends learning records or materials.
const MATERIAL_SYNC_PROTOCOL = 'study-material-sync-v1';
const MATERIAL_SYNC_SETTINGS = 'study-tracker-pwa-material-sync-v1';
const MATERIAL_SYNC_PORT = 8766;
const MATERIAL_SYNC_SECRET = /^[A-Za-z0-9_-]{43}$/;
let materialSyncRunning = false, materialSyncMessage = '', materialSyncLastAttempt = 0;

function validateMaterialSyncConfig(input) {
  if (!input || typeof input.host !== 'string' || typeof input.secret !== 'string' || !MATERIAL_SYNC_SECRET.test(input.secret))
    throw new Error('PCのIPv4と43文字の接続キーを確認してください。');
  const host = validateMaterialSyncHost(input.host);
  return {host, secret:input.secret, auto:input.auto !== false};
}

function validateMaterialSyncHost(value) {
  if(typeof value!=='string')throw new Error('PCのIPv4を入力してください。');
  const host=value.trim();
  const parts = host.split('.');
  if (parts.length !== 4 || parts.some(x => !/^(0|[1-9]\d{0,2})$/.test(x) || Number(x)>255))
    throw new Error('PCに表示されたIPv4（数字とピリオド）を入力してください。');
  const [a,b] = parts.map(Number);
  if (!(a===10 || (a===172 && b>=16 && b<=31) || (a===192 && b===168)))
    throw new Error('自宅LANのプライベートIPv4のみ接続できます。');
  return host;
}

function getMaterialSyncConfig() {
  try {
    const value = localStorage.getItem(MATERIAL_SYNC_SETTINGS);
    return value ? validateMaterialSyncConfig(JSON.parse(value)) : null;
  } catch { return null; }
}
async function materialSyncDerive(secret,purpose) {
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(MATERIAL_SYNC_PROTOCOL+':'+purpose+':'+secret));
  return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
}
function showMaterialSyncStatus(message) {
  materialSyncMessage=message;
  document.querySelectorAll('[data-material-sync-status]').forEach(el=>el.textContent=message);
}
function materialSyncCanRun() {
  if (materialBusy || materialSyncRunning || document.hidden || navigator.onLine===false) return false;
  // Avoid replacing the source of an active question, or wiping an import form.
  if (document.getElementById('page-materials')?.classList.contains('active')) {
    if (materialView.screen!=='library' || document.querySelector('#materials-content form[data-dirty="true"]')) return false;
  }
  return true;
}
async function materialSyncRequest(config,path,maxBytes,timeout=30000) {
  const auth=await materialSyncDerive(config.secret,'auth');
  const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),timeout);
  try {
    const response=await fetch('https://'+config.host+':'+MATERIAL_SYNC_PORT+path,{
      method:'GET',mode:'cors',credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',
      headers:{Authorization:'Bearer '+auth},signal:controller.signal
    });
    if (response.status===401) throw new Error('接続キーが違います。PCの同期ウィンドウを確認してください。');
    if (response.status===503) throw new Error('PCの資料フォルダを読み込めません。PCの同期ウィンドウを確認してください。');
    if (!response.ok) throw new Error('PCに接続できましたが、同期設定に問題があります。');
    const declared=response.headers.get('content-length');
    if (declared!==null && Number(declared)>maxBytes) throw new Error('同期データが大きすぎます。');
    // Do not buffer unbounded responses, even if the server sends no length.
    if (!response.body?.getReader) throw new Error('このブラウザでは安全な同期を利用できません。');
    const reader=response.body.getReader(), chunks=[];
    let size=0;
    try {
      for (;;) {
        const {value,done}=await reader.read();
        if (done) break;
        size+=value.byteLength;
        if (size>maxBytes) { await reader.cancel(); throw new Error('同期データが大きすぎます。'); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    return new Blob(chunks);
  } catch(err) {
    if (err.name==='AbortError'||err instanceof TypeError)
      throw new Error('PCとの通信を開始できません。下の「接続できないとき」を開いて確認してください。登録済み資料は残ります。');
    throw err;
  } finally {clearTimeout(timer);}
}
function validateMaterialSyncCatalog(input) {
  if (!input || input.format!==MATERIAL_SYNC_PROTOCOL || !Array.isArray(input.items) || input.items.length>1000)
    throw new Error('PCの同期データ形式が正しくありません。');
  const ids=new Set();
  for (const item of input.items) {
    if (!item || typeof item.id!=='string' || !/^[a-f0-9]{64}$/.test(item.id) ||
      typeof item.revision!=='string' || !/^[0-9a-f]{1,24}-[0-9a-f]{1,16}$/.test(item.revision) ||
      !Number.isInteger(item.size) || item.size<=0 || item.size>MATERIAL_MAX || ids.has(item.id))
      throw new Error('PCの同期データ形式が正しくありません。');
    ids.add(item.id);
  }
  const deleted=input.deleted===undefined?[]:input.deleted;
  if(!Array.isArray(deleted)||deleted.length>3000||deleted.some(id=>typeof id!=='string'||! /^[a-f0-9]{64}$/.test(id)||ids.has(id))||new Set(deleted).size!==deleted.length)
    throw new Error('PCの削除情報が正しくありません。');
  return {items:input.items,deleted};
}
async function fetchMaterialSyncCatalog(cfg) {
  const file=await materialSyncRequest(cfg,'/v1/catalog',512*1024,35000);
  return validateMaterialSyncCatalog(JSON.parse(await file.text()));
}
async function runMaterialSync(manual=false) {
  const cfg=getMaterialSyncConfig();
  if(!cfg || (!manual&&!cfg.auto)) return;
  if(!materialSyncCanRun()){if(manual)showMaterialSyncStatus('入力中の操作や同期が終了してからお試しください。');return;}
  if(!manual&&Date.now()-materialSyncLastAttempt<30000) return;
  materialSyncLastAttempt=Date.now();materialSyncRunning=true;
  showMaterialSyncStatus('PCの新しい資料を確認しています…');
  let changed=0, removed=0;
  try {
    const [{items,deleted},rows,source,password]=await Promise.all([
      fetchMaterialSyncCatalog(cfg),materialStore('all'),materialSyncDerive(cfg.secret,'source'),materialSyncDerive(cfg.secret,'material')
    ]);
    const current=new Map(rows.map(r=>[r.id,r]));
    for(const item of items) {
      const tag=source+':'+item.revision;
      if(current.get(item.id)?.syncRevision===tag || (current.has(item.id)&&!current.get(item.id).syncRevision))continue;
      const latest=getMaterialSyncConfig();
      if(!latest||latest.secret!==cfg.secret||latest.host!==cfg.host||materialBusy||
        (document.getElementById('page-materials')?.classList.contains('active')&&materialView.screen!=='library')) break;
      showMaterialSyncStatus('新しい資料を取得しています（'+(changed+1)+'件目）…');
      const file=await materialSyncRequest(cfg,'/v1/materials/'+item.id+'/'+item.revision,MATERIAL_MAX,180000);
      if(file.size!==item.size)throw new Error('資料の取得が完了しませんでした。もう一度同期してください。');
      const bundle=await decryptMaterialBundle(JSON.parse(await file.text()),password);
      if(bundle.id!==item.id)throw new Error('資料の識別情報が一致しません。');
      const after=getMaterialSyncConfig();
      if(!after||after.secret!==cfg.secret||after.host!==cfg.host||materialBusy||
         (document.getElementById('page-materials')?.classList.contains('active')&&materialView.screen!=='library'))break;
      await materialStore('put',{...bundle,original:file,importedAt:Date.now(),syncRevision:tag});
      changed++;
    }
    for(const id of deleted){
      const latest=getMaterialSyncConfig();
      if(!latest||latest.secret!==cfg.secret||latest.host!==cfg.host||materialBusy||
        (document.getElementById('page-materials')?.classList.contains('active')&&materialView.screen!=='library'))break;
      // Only explicit PC deletions from the same connection, never manual imports.
      if(current.get(id)?.syncRevision?.startsWith(source+':')){
        await materialStore('delete',id);removed++;
      }
    }
    showMaterialSyncStatus(changed||removed ? changed+'件更新・'+removed+'件削除しました。' : 'PCとの確認が完了しました。');
  } catch(err) {
    showMaterialSyncStatus((changed?changed+'件は同期済み。':'')+(err.message||'同期に失敗しました。'));
  } finally {
    materialSyncRunning=false;
    if((changed||removed) && materialView.screen==='library' && document.getElementById('page-materials')?.classList.contains('active') &&
       !document.querySelector('#materials-content form[data-dirty="true"]'))renderMaterialsPage();
  }
}
function materialSyncTroubleshooting(getHost) {
  const details=materialEl('details',undefined,'material-sync-checklist');
  details.append(materialEl('summary','接続できないとき'));
  const guide=materialEl('ol');
  for(const instruction of [
    'PCの start-sync.cmd を起動したままにし、「待機中」と表示されているか確認します。',
    'PCとiPhoneを同じ自宅Wi-Fi（有線LANでも同じネットワークなら可）に接続します。PCのIPが変更されていないか確認します。',
    'PCで作った公開証明書だけをiPhoneに移し、構成プロファイルをインストール後、設定 → 一般 → 情報 → 証明書信頼設定で、該当する自分のPCの証明書を信頼します。',
    'ローカルネットワークへのアクセスを求められたら、自宅のPCとの接続に限り許可します。',
    '下のボタンでPCへの接続をSafariで確認します。証明書の警告が出たら進まず、証明書の設定を確認します。'
  ])guide.append(materialEl('li',instruction));
  const check=materialButton('PCへの接続を確認（Safari）',()=>{
    try{
      const host=validateMaterialSyncHost(getHost());
      // Only a top-level, deliberately initiated connection; no key in URL.
      window.open('https://'+host+':'+MATERIAL_SYNC_PORT+'/', '_blank','noopener,noreferrer');
    }catch(err){showMaterialSyncStatus(err.message);}
  });
  details.append(guide,check,materialStatus('「PC同期に到達しました」と出る場合は、通信と証明書の確認ができています。旧版PCでは403または空白が表示されることがあります。開けない場合は、PC側の待機状態・LAN・証明書をご確認ください。'));
  return details;
}
function materialSyncField(label,input) {
  const field=materialEl('label',undefined,'material-sync-field');
  field.append(materialEl('span',label),input);return field;
}
function renderMaterialSyncPanel() {
  const box=materialCard('PC同期'), cfg=getMaterialSyncConfig();
  const status=materialStatus(materialSyncMessage||(cfg?'登録済み。自宅Wi-Fiで同期できます。':'初回だけPCとの接続を設定してください。'));
  status.dataset.materialSyncStatus='true';
  if(cfg) {
    const button=materialButton('今すぐ同期',()=>runMaterialSync(true),true);
    const auto=materialEl('input');auto.type='checkbox';auto.checked=cfg.auto;
    const label=materialEl('label',undefined,'material-option');label.append(auto,materialEl('span','アプリを開いたときに自動同期'));
    auto.addEventListener('change',()=>{try{localStorage.setItem(MATERIAL_SYNC_SETTINGS,JSON.stringify({...cfg,auto:auto.checked}));if(auto.checked)runMaterialSync(true);}catch{auto.checked=cfg.auto;showMaterialSyncStatus('設定を保存できませんでした。');}});
    const settings=materialEl('details');settings.append(materialEl('summary','接続設定'),label,materialButton('接続設定を解除',()=>{
      if(materialSyncRunning){showMaterialSyncStatus('同期の終了後に解除してください。');return;}
      if(confirm('PCとの接続設定だけ解除します。保存済み資料は消しません。')){
        try{localStorage.removeItem(MATERIAL_SYNC_SETTINGS);materialSyncMessage='';renderMaterialsPage();}catch{showMaterialSyncStatus('設定を解除できません。');}
      }
    }));
    box.append(button,status,settings,materialSyncTroubleshooting(()=>cfg.host));return box;
  }
  const details=materialEl('details');details.append(materialEl('summary','PCと接続する'));
  const form=materialEl('form',undefined,'material-form');form.dataset.dirty='false';
  const host=materialEl('input');host.type='text';host.placeholder='例：192.168.1.20';host.inputMode='url';host.required=true;host.autocomplete='off';host.setAttribute('aria-label','PCのIPv4');
  const secret=materialEl('input');secret.type='password';secret.placeholder='PCに表示された接続キー';secret.required=true;secret.autocapitalize='none';secret.autocomplete='off';secret.spellcheck=false;secret.setAttribute('aria-label','PCの接続キー');
  const submit=materialButton('接続して保存',()=>{},true);submit.type='submit';
  const clear=materialButton('入力をクリア',()=>{host.value='';secret.value='';form.dataset.dirty='false';showMaterialSyncStatus('入力をクリアしました。');if(typeof applyPendingUpdate==='function')applyPendingUpdate();});
  form.append(materialStatus('最初にPCの start-sync.cmd を起動し、iPhoneにPC専用の公開証明書を設定してください。'),materialSyncField('PCのIPv4',host),materialSyncField('接続キー（43文字）',secret),submit,clear);
  form.addEventListener('input',()=>form.dataset.dirty='true');
  form.addEventListener('submit',async e=>{
    e.preventDefault();if(submit.disabled||materialSyncRunning)return;
    submit.disabled=true;clear.disabled=true;document.activeElement?.blur?.();showMaterialSyncStatus('接続を確認しています…');
    try{
      const config=validateMaterialSyncConfig({host:host.value.trim(),secret:secret.value.trim(),auto:true});
      await fetchMaterialSyncCatalog(config);
      localStorage.setItem(MATERIAL_SYNC_SETTINGS,JSON.stringify(config));
      secret.value='';form.dataset.dirty='false';materialSyncMessage='接続設定を保存しました。';renderMaterialsPage();runMaterialSync(true);
    }catch(err){showMaterialSyncStatus(err.message||'接続できません。');}
    finally{submit.disabled=false;clear.disabled=false;}
  });
  details.append(form);box.append(details,status,materialSyncTroubleshooting(()=>host.value));return box;
}
function setupMaterialSync() {
  const attempt=()=>runMaterialSync(false);
  window.addEventListener('pageshow',attempt);
  window.addEventListener('online',attempt);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)attempt();});
  // iOS suspends background pages; only attempt while visible.
  setInterval(()=>{if(!document.hidden)attempt();},60000);
  attempt();
}
