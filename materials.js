// 講義資料は端末内のIndexedDBのみ。ネットワーク送信・外部AI呼出しは行わない。
const MATERIAL_FORMAT = 'my-study-tracker-materials';
const MATERIAL_ENCRYPTED = 'my-study-tracker-materials-encrypted';
const MATERIAL_MAX = 100 * 1024 * 1024;
let materialDBPromise, materialView = {screen:'library'}, materialSession = null;
let materialRenderToken = 0, materialImageURL = null, materialBusy = false;
const materialOpenSubjects = new Set();

function materialText(v, max=4000) { return typeof v==='string' && v.trim().length>0 && v.length<=max; }
function materialObject(v) { return v!==null && typeof v==='object' && !Array.isArray(v); }
function materialB64(v, max=MATERIAL_MAX) {
  return typeof v==='string' && v.length>0 && v.length<=max && v.length%4===0 && /^[A-Za-z0-9+/]+={0,2}$/.test(v);
}
function studyAnswerKey(s) {
  return String(s??'').normalize('NFKC').trim().toLocaleLowerCase('ja').replace(/\s+/g,'').replace(/[。．.!！?？]+$/g,'');
}
function studyAnswerCorrect(question, answer, mode) {
  return mode==='choice' ? answer===question.answer : [question.answer,...question.aliases].some(a=>studyAnswerKey(a)===studyAnswerKey(answer));
}
function validateMaterialBundle(v) {
  const fail=()=>{throw new Error('学習資料の形式または出典が正しくありません。PCで生成し直してください。');};
  if(!materialObject(v)||v.format!==MATERIAL_FORMAT||v.version!==1||!materialText(v.title,200)||!materialText(v.subject,100)||
    typeof v.id!=='string'||!/^[a-f0-9]{64}$/.test(v.id)||!materialB64(v.pdf)||!Array.isArray(v.pages)||!v.pages.length||v.pages.length>300||
    !Array.isArray(v.questions)||v.questions.length>600||
    (v.kind!==undefined&&!['slide','summary'].includes(v.kind))||(v.kind==='summary'&&v.questions.length)) fail();
  // Blobに変換する前にPDF/JPEGのマジックバイトを確認。SVG/HTMLや外部URLは受け付けない。
  if(!v.pdf.startsWith('JVBERi0')) fail();
  const pages=v.pages.map((p,i)=>{
    if(!materialObject(p)||p.number!==i+1||!materialB64(p.image,5*1024*1024)||!p.image.startsWith('/9j/')||typeof p.summary!=='string'||p.summary.length>8000)fail();
    return {number:p.number,image:p.image,summary:p.summary};
  });
  const questions=v.questions.map(q=>{
    if(!materialObject(q)||!materialText(q.prompt,500)||!materialText(q.answer,300)||!materialText(q.explanation,3000)||
      !Array.isArray(q.aliases)||q.aliases.length>12||q.aliases.some(a=>!materialText(a,300))||
      !Array.isArray(q.choices)||q.choices.length<2||q.choices.length>6||q.choices.some(a=>!materialText(a,300))||
      new Set(q.choices.map(studyAnswerKey)).size!==q.choices.length||!q.choices.includes(q.answer)||
      !Array.isArray(q.sources)||!q.sources.length||q.sources.length>8||
      q.sources.some(s=>!materialObject(s)||!Number.isInteger(s.page)||s.page<1||s.page>pages.length||!materialText(s.quote,1000)))fail();
    return {prompt:q.prompt,answer:q.answer,explanation:q.explanation,aliases:q.aliases,choices:q.choices,sources:q.sources.map(s=>({page:s.page,quote:s.quote}))};
  });
  return {format:MATERIAL_FORMAT,version:1,id:v.id,kind:v.kind||'slide',title:v.title,subject:v.subject,pdf:v.pdf,pages,questions};
}
function materialDecode(s) {
  const raw=atob(s), bytes=new Uint8Array(raw.length);
  for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
  return bytes;
}
async function decryptMaterialBundle(envelope,password) {
  if(!materialObject(envelope)||envelope.format!==MATERIAL_ENCRYPTED||envelope.version!==1||
    !materialB64(envelope.salt,32)||!materialB64(envelope.nonce,24)||!materialB64(envelope.ciphertext,MATERIAL_MAX)) throw new Error('暗号化された専用学習資料（.mstudy）を選んでください。');
  if(!globalThis.crypto?.subtle)throw new Error('HTTPSでアプリを開いてください。');
  const salt=materialDecode(envelope.salt),nonce=materialDecode(envelope.nonce);
  if(salt.length!==16||nonce.length!==12)throw new Error('資料の暗号化形式が正しくありません。');
  const base=await crypto.subtle.importKey('raw',new TextEncoder().encode(password),'PBKDF2',false,['deriveKey']);
  const key=await crypto.subtle.deriveKey({name:'PBKDF2',salt,iterations:600000,hash:'SHA-256'},base,{name:'AES-GCM',length:256},false,['decrypt']);
  let decoded;
  try { decoded=await crypto.subtle.decrypt({name:'AES-GCM',iv:nonce,additionalData:new TextEncoder().encode(MATERIAL_ENCRYPTED+'/1')},key,materialDecode(envelope.ciphertext)); }
  catch { throw new Error('パスフレーズが違うか、ファイルが破損しています。'); }
  return validateMaterialBundle(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(decoded)));
}
function openMaterialDB() {
  if(!materialDBPromise)materialDBPromise=new Promise((resolve,reject)=>{
    const request=indexedDB.open('my-study-tracker-materials-v1',1);
    request.onupgradeneeded=()=>{request.result.createObjectStore('materials',{keyPath:'id'});request.result.createObjectStore('metadata',{keyPath:'id'});};
    request.onsuccess=()=>{const db=request.result;db.onversionchange=()=>{db.close();materialDBPromise=null;};resolve(db);};
    request.onerror=()=>reject(new Error('端末内の資料保存領域を開けません。'));
    request.onblocked=()=>reject(new Error('別のアプリ画面を閉じてからもう一度お試しください。'));
  }).catch(e=>{materialDBPromise=null;throw e;});
  return materialDBPromise;
}
async function materialStore(action,value) {
  const db=await openMaterialDB();
  return new Promise((resolve,reject)=>{
    const write=action==='put'||action==='delete', tx=db.transaction(write?['materials','metadata']:[action==='all'?'metadata':'materials'],write?'readwrite':'readonly');
    const store=tx.objectStore(action==='all'?'metadata':'materials');
    const req=action==='all'?store.getAll():action==='get'?store.get(value):action==='put'?store.put(value):store.delete(value);
    if(action==='put')tx.objectStore('metadata').put({id:value.id,kind:value.kind||'slide',title:value.title,subject:value.subject,pageCount:value.pages.length,questionCount:value.questions.length,importedAt:value.importedAt,syncRevision:value.syncRevision||null});
    if(action==='delete')tx.objectStore('metadata').delete(value);
    tx.oncomplete=()=>resolve(req.result);
    tx.onabort=tx.onerror=()=>reject(new Error('端末に資料を保存・読み込みできません。空き容量をご確認ください。'));
  });
}
function materialEl(tag,text,cls) {
  const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(cls)el.className=cls;return el;
}
function materialButton(text,callback,primary=false) {
  const b=materialEl('button',text,'data-transfer-btn'+(primary?' primary':''));b.type='button';b.addEventListener('click',callback);return b;
}
function materialCard(title) {
  const box=materialEl('section',undefined,'card material-card');
  if(title)box.append(materialEl('h2',title,'card-title'));return box;
}
function materialStatus(text) {
  const el=materialEl('p',text,'settings-note material-status');el.setAttribute('role','status');return el;
}
function materialGo(screen,extra={}) {
  if(materialBusy)return;
  materialView={screen,...extra};renderMaterialsPage();resetTabScroll();
}
function materialReleaseImage() {
  if(materialImageURL){URL.revokeObjectURL(materialImageURL);materialImageURL=null;}
}
function materialSaveFile(blob,name) {
  const url=URL.createObjectURL(blob),a=materialEl('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
}
function materialShuffle(array) {
  const out=[...array];for(let i=out.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[out[i],out[j]]=[out[j],out[i]];}return out;
}
function beginMaterialSession(bundle,mode,indices=bundle.questions.map((_,i)=>i)) {
  if(!indices.length)return;
  materialSession={bundleId:bundle.id,mode,indices:materialShuffle(indices),position:0,results:[],choiceOrder:null};
  materialGo('question',{id:bundle.id});
}
async function renderMaterialsPage() {
  const root=document.getElementById('materials-content');if(!root)return;
  const token=++materialRenderToken;materialReleaseImage();root.replaceChildren();
  try {
    if(materialView.screen==='library'){
      root.append(materialEl('h2','科目別資料','material-heading'));
      const box=materialCard();
      const manual=materialEl('details');manual.append(materialEl('summary','暗号化資料を手動で読み込む'));
      manual.append(materialStatus('同期を使わない場合は、PCで作成した暗号化資料を手動で読み込めます。'));
      const form=materialEl('form',undefined,'material-form');form.dataset.dirty='false';
      const file=materialEl('input');file.type='file';file.accept='.mstudy,application/octet-stream';file.required=true;file.setAttribute('aria-label','学習資料ファイル');
      const pw=materialEl('input');pw.type='password';pw.placeholder='資料のパスフレーズ';pw.required=true;pw.autocomplete='off';pw.setAttribute('aria-label','資料のパスフレーズ');
      const submit=materialButton('資料を読み込む',()=>{},true);submit.type='submit';
      const status=materialStatus('');form.append(file,pw,submit,status);form.addEventListener('input',()=>{form.dataset.dirty='true';});
      form.addEventListener('submit',async e=>{
        e.preventDefault();if(materialBusy||!file.files[0]||!pw.value)return;
        if(materialSyncRunning){status.textContent='同期の終了後に読み込んでください。';return;}
        materialBusy=true;dataTransferInProgress=true;submit.disabled=true;status.textContent='端末内で復号・保存しています…';
        try{
          const selected=file.files[0];if(selected.size>MATERIAL_MAX)throw new Error('1資料は100MBまでです。PCで分割してください。');
          const bundle=await decryptMaterialBundle(JSON.parse(await selected.text()),pw.value);
          const old=await materialStore('get',bundle.id);
          if(old&&!confirm('同じ資料が登録されています。差し替えますか？')){status.textContent='取り込みを取り消しました。';return;}
          await materialStore('put',{...bundle,original: selected,importedAt:Date.now()});
          form.dataset.dirty='false';pw.value='';materialView={screen:'detail',id:bundle.id};
          renderMaterialsPage();resetTabScroll();
        }catch(err){status.textContent=err.message||'読み込みに失敗しました。';}
        finally{materialBusy=false;dataTransferInProgress=false;submit.disabled=false;}
      });
      manual.append(form);box.append(manual);
      const rows=await materialStore('all');if(token!==materialRenderToken)return;
      const list=materialCard('科目一覧');
      if(!rows.length)list.append(materialStatus('PCでスライドやまとめ資料を登録すると、科目ごとに表示されます。'));
      const search=materialEl('input');search.type='search';search.placeholder='科目・資料名で探す';search.setAttribute('aria-label','資料を検索');
      const items=materialEl('div',undefined,'material-list');
      const groups=new Map();
      for(const item of rows.sort((a,b)=>b.importedAt-a.importedAt)){
        if(!groups.has(item.subject))groups.set(item.subject,[]);
        groups.get(item.subject).push(item);
      }
      function filter(){
        items.replaceChildren();const q=search.value.trim().toLowerCase();
        for(const [subject,docs] of groups){
          const visible=docs.filter(d=>[subject,d.title].some(t=>t.toLowerCase().includes(q)));
          if(!visible.length)continue;
          const group=materialEl('details',undefined,'material-subject');group.open=groups.size===1||!!q||materialOpenSubjects.has(subject);
          group.addEventListener('toggle',()=>{if(group.open)materialOpenSubjects.add(subject);else materialOpenSubjects.delete(subject);});
          const heading=materialEl('summary',undefined,'material-subject-title');
          heading.append(materialEl('strong',subject),materialEl('span',docs.length+'件'));group.append(heading);
          for(const [kind,label] of [['slide','スライド・一問一答'],['summary','まとめ資料']]){
            const selected=visible.filter(item=>(item.kind||'slide')===kind);
            if(!selected.length)continue;
            group.append(materialEl('h3',label,'material-heading'));
            for(const item of selected){
              const b=materialEl('button',undefined,'material-list-item');b.type='button';
              b.append(materialEl('strong',item.title),materialEl('span',item.pageCount+'ページ'+(kind==='slide'?' · '+item.questionCount+'問':'')));
              b.addEventListener('click',()=>materialGo('detail',{id:item.id}));group.append(b);
            }
          }
          items.append(group);
        }
        if(!items.childNodes.length)items.append(materialStatus('該当する資料はありません。'));
      }
      if(rows.length){search.addEventListener('input',filter);list.append(search,items);filter();}
      root.append(list);
      const sync=renderMaterialSyncPanel();
      root.append(sync,box);
      return;
    }
    root.append(materialStatus('資料を読み込み中…'));
    const bundle=await materialStore('get',materialView.id);if(token!==materialRenderToken)return;
    root.replaceChildren();
    if(!bundle){materialGo('library');return;}
    if(materialView.screen==='detail'){
      const isSummary=bundle.kind==='summary';
      const card=materialCard(bundle.title);card.append(materialButton('‹ 資料一覧',()=>materialGo('library')),materialEl('p',bundle.subject+' · '+(isSummary?'まとめ資料':'スライド')+' · '+bundle.pages.length+'ページ'+(isSummary?'':' · '+bundle.questions.length+'問'),'settings-note'));
      const actions=materialEl('div',undefined,'material-actions');
      actions.append(materialButton(isSummary?'まとめ資料を読む':'スライドを読む',()=>materialGo('slide',{id:bundle.id,page:1,back:'detail'}),true));
      if(!isSummary&&bundle.pages.some(p=>p.summary))actions.append(materialButton('まとめを読む',()=>materialGo('summary',{id:bundle.id})));
      card.append(actions);
      if(bundle.questions.length){card.append(materialEl('h3','一問一答','material-heading'));
        const quiz=materialEl('div',undefined,'material-actions');
        quiz.append(materialButton('選択式で始める',()=>beginMaterialSession(bundle,'choice'),true),materialButton('記述式で始める',()=>beginMaterialSession(bundle,'written')));
        card.append(quiz,materialStatus('記述式は登録された正解・別表記との一致で採点します。AI生成問題の正誤は元資料で確認してください。'));
      }else if(!isSummary)card.append(materialStatus('生成済みの問題はありません。'));
      const more=materialEl('details');more.append(materialEl('summary','ファイル管理'));
      more.append(materialButton('原本PDFを保存',()=>materialSaveFile(new Blob([materialDecode(bundle.pdf)],{type:'application/pdf'}),isSummary?'summary.pdf':'slide.pdf')),
        materialButton('暗号化資料を再保存',()=>materialSaveFile(bundle.original,'study-material.mstudy')),
        materialButton('この端末から削除',async()=>{if(materialSyncRunning){alert('同期の終了後に削除してください。');return;}if(confirm('この端末内の資料を削除しますか？ 元のPCファイルは削除されません。PCに同期対象がある場合は次回再取得します。')){try{await materialStore('delete',bundle.id);materialGo('library');}catch(e){alert(e.message);}}}));
      card.append(more);root.append(card);return;
    }
    if(materialView.screen==='summary'){
      const card=materialCard('まとめ');card.append(materialButton('‹ 資料詳細',()=>materialGo('detail',{id:bundle.id})),materialEl('p',bundle.title,'settings-note'));
      card.append(materialStatus('ローカルAIによる要約です。重要な内容は元スライドで確認できます。'));
      for(const p of bundle.pages){const section=materialEl('section',undefined,'material-summary');section.append(materialEl('h3','p. '+p.number,'material-heading'),materialEl('p',p.summary||'文字を抽出できなかったページです。元スライドを確認してください。'),materialButton('元スライド p. '+p.number,()=>materialGo('slide',{id:bundle.id,page:p.number,back:'summary'})));card.append(section);}
      root.append(card);return;
    }
    if(materialView.screen==='slide'){
      const n=Math.max(1,Math.min(bundle.pages.length,materialView.page||1)),p=bundle.pages[n-1],back=materialView.back||'detail';
      const label=bundle.kind==='summary'?'まとめ資料':'スライド';
      const card=materialCard(label);card.append(materialButton('‹ 戻る',()=>materialGo(back,{id:bundle.id})),materialEl('p',bundle.title+' · '+n+' / '+bundle.pages.length,'settings-note'));
      const image=materialEl('img');image.alt=label+' '+n+' ページ';image.className='material-slide';
      materialImageURL=URL.createObjectURL(new Blob([materialDecode(p.image)],{type:'image/jpeg'}));image.src=materialImageURL;
      const frame=materialEl('div',undefined,'material-slide-frame');frame.append(image);const zoom=materialButton('拡大表示',()=>{const on=frame.classList.toggle('zoomed');zoom.textContent=on?'全体表示':'拡大表示';zoom.setAttribute('aria-pressed',String(on));if(!on)frame.scrollLeft=0;});zoom.setAttribute('aria-pressed','false');card.append(zoom,frame);
      const nav=materialEl('div',undefined,'material-actions'),prev=materialButton('‹ 前のページ',()=>materialGo('slide',{id:bundle.id,page:n-1,back})),next=materialButton('次のページ ›',()=>materialGo('slide',{id:bundle.id,page:n+1,back}));prev.disabled=n===1;next.disabled=n===bundle.pages.length;nav.append(prev,next);card.append(nav);root.append(card);return;
    }
    const session=materialSession;if(!session||session.bundleId!==bundle.id){materialGo('detail',{id:bundle.id});return;}
    if(materialView.screen==='finished'){
      const correct=session.results.filter(r=>r.correct).length,wrong=session.results.filter(r=>!r.correct).map(r=>r.index);
      const card=materialCard('学習結果');card.append(materialEl('p',correct+' / '+session.indices.length+' 問正解','material-score'));
      if(wrong.length)card.append(materialButton('間違えた問題だけもう一度',()=>beginMaterialSession(bundle,session.mode,wrong),true));
      card.append(materialButton('資料詳細に戻る',()=>{materialSession=null;materialGo('detail',{id:bundle.id});}));root.append(card);return;
    }
    const index=session.indices[session.position],q=bundle.questions[index],result=session.results[session.position];
    const card=materialCard(materialView.screen==='feedback'?'解答・解説':'一問一答');
    card.append(materialEl('p',(session.position+1)+' / '+session.indices.length+' 問 · '+(session.mode==='choice'?'選択式':'記述式'),'settings-note'));
    card.append(materialEl('h3',q.prompt,'material-question'));
    if(materialView.screen==='feedback'&&result){
      card.append(materialEl('p',result.correct?'○ 正解！':'× 不正解','material-result '+(result.correct?'correct':'incorrect')));
      card.append(materialEl('h3','あなたの回答','material-heading'),materialEl('p',result.answer),materialEl('h3','正解','material-heading'),materialEl('p',q.answer));
      card.append(materialEl('h3','解説','material-heading'),materialEl('p',q.explanation));
      for(const s of q.sources){const source=materialEl('div',undefined,'material-source');source.append(materialEl('strong','出典：スライド p. '+s.page),materialEl('p',s.quote),materialButton('該当ページを開く',()=>materialGo('slide',{id:bundle.id,page:s.page,back:'feedback'})));card.append(source);}
      card.append(materialButton(session.position+1===session.indices.length?'結果を見る':'次の問題へ',()=>{if(session.position+1===session.indices.length){materialGo('finished',{id:bundle.id});return;}session.position++;session.choiceOrder=null;materialGo('question',{id:bundle.id});},true));
    }else{
      const form=materialEl('form',undefined,'material-form');form.dataset.dirty='false';let chosen='';
      if(session.mode==='choice'){
        if(!session.choiceOrder)session.choiceOrder=materialShuffle(q.choices);
        for(const answer of session.choiceOrder){const label=materialEl('label',undefined,'material-option'),radio=materialEl('input');radio.type='radio';radio.name='material-answer';radio.value=answer;radio.required=true;radio.addEventListener('change',()=>{chosen=answer;form.dataset.dirty='true';});label.append(radio,materialEl('span',answer));form.append(label);}
      }else{const input=materialEl('textarea');input.rows=3;input.maxLength=600;input.required=true;input.placeholder='答えを入力';input.setAttribute('aria-label','答え');input.addEventListener('input',()=>{chosen=input.value;form.dataset.dirty='true';});form.append(input);}
      const submit=materialButton('回答する',()=>{},true);submit.type='submit';form.append(submit);
      form.addEventListener('submit',e=>{e.preventDefault();if(!chosen.trim()||session.results[session.position])return;session.results[session.position]={index,answer:chosen,correct:studyAnswerCorrect(q,chosen,session.mode)};form.dataset.dirty='false';materialGo('feedback',{id:bundle.id});});
      card.append(form);
    }
    card.append(materialButton('学習を終了',()=>{if(confirm('今回の一問一答を終了しますか？')){materialSession=null;materialGo('detail',{id:bundle.id});}}));root.append(card);
  }catch(e){if(token===materialRenderToken){root.replaceChildren(materialStatus(e.message||'資料を表示できません。'),materialButton('資料一覧に戻る',()=>materialGo('library')));}}
}
