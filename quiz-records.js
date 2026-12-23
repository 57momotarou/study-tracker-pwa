// 小テストは素点と満点を保存する。正式な成績と、評価配分による予測は分ける。
function validQuizScore(value) {
  return isPlainObject(value) && Number.isFinite(value.score) && Number.isFinite(value.max)
    && value.max > 0 && value.max <= 10000 && value.score >= 0 && value.score <= value.max;
}
function normalizeQuizScores(value, subject) {
  return Object.fromEntries(Object.entries(value).filter(([n,v])=>n!=='exam'&&validStudyUnit(n,subject)&&validQuizScore(v))
    .map(([n,v])=>[n,{score:v.score,max:v.max}]));
}
function validEvaluation(value) {
  if (!isPlainObject(value)) return false;
  const weights=['quizWeight','examWeight','otherWeight'];
  if (weights.some(k=>!Number.isFinite(value[k])||value[k]<0||value[k]>100)
      || Math.abs(weights.reduce((n,k)=>n+value[k],0)-100)>0.00001) return false;
  return ['examScore','otherScore'].every(k=>value[k]===undefined||(Number.isFinite(value[k])&&value[k]>=0&&value[k]<=100));
}
function gradeForScore(score) { return score>=90?'A':score>=80?'B':score>=70?'C':score>=60?'D':'F'; }
function getQuizSummary(semId,subject) {
  const record=getStudyRecord(semId,subject.code), scores=Object.values(record.quizScores||{}).filter(validQuizScore);
  const average=scores.length?scores.reduce((n,s)=>n+s.score/s.max*100,0)/scores.length:null;
  const evaluation=validEvaluation(record.evaluation)?record.evaluation:null;
  let predicted=null,requiredExam=null;
  if (evaluation && (evaluation.quizWeight===0||average!==null)) {
    predicted=((average??0)*evaluation.quizWeight+(evaluation.examScore??80)*evaluation.examWeight+(evaluation.otherScore??80)*evaluation.otherWeight)/100;
    if(evaluation.examWeight>0)requiredExam=(8000-(average??0)*evaluation.quizWeight-(evaluation.otherScore??80)*evaluation.otherWeight)/evaluation.examWeight;
  }
  return {count:scores.length,average,evaluation,predicted,requiredExam,
    grade:predicted===null?null:gradeForScore(predicted),low:average!==null&&average<80};
}
function getScholarshipSummary(semId=null) {
  const actual=getGradeSummary(semId);
  let weighted=(actual.gpa??0)*actual.gpaCredits,credits=actual.gpaCredits,unpredicted=0,predictedCourses=0,remainingCredits=0;
  const risks=[];
  for(const sem of SEMESTERS.filter(s=>semId===null||s.id===semId)) for(const s of getRecordedSubjects(sem.id)) {
    const record=getStudyRecord(sem.id,s.code),q=getQuizSummary(sem.id,s);
    if(q.low)risks.push({semId:sem.id,subject:s,average:q.average});
    if(record.grade)continue;
    remainingCredits+=s.credits;
    if(q.grade===null){unpredicted++;continue;}
    weighted+=GRADE_POINTS[q.grade]*s.credits;credits+=s.credits;predictedCourses++;
  }
  const requiredGP=remainingCredits?(3*(actual.gpaCredits+remainingCredits)-(actual.gpa??0)*actual.gpaCredits)/remainingCredits:null;
  return {actual,predicted:predictedCourses&&credits?weighted/credits:null,predictedCourses,unpredicted,risks,remainingCredits,requiredGP};
}
function scholarshipSummaryHTML(semId) {
  const semester=getScholarshipSummary(semId),all=getScholarshipSummary(),format=n=>n===null?'未計算':n.toFixed(2);
  const below=[semester.actual.gpa,all.actual.gpa,semester.predicted,all.predicted].some(n=>n!==null&&n<3);
  return `<div class="card scholarship-card${below?' needs-attention':''}"><div class="card-label">SCHOLARSHIP</div><h2 class="card-title">GPA 3.0をキープ</h2>
    <div class="record-stats"><div><strong>${format(semester.actual.gpa)}</strong><span>確定成績 · この学期</span></div><div><strong>${format(all.actual.gpa)}</strong><span>確定成績 · 累計</span></div><div><strong>3.00</strong><span>目標GPA</span></div></div>
    ${below?'<p class="plan-warning">登録済み成績または予測が3.0を下回っています。</p>':''}
    ${semester.predicted!==null?`<p class="record-caption">この学期の予測GPA <strong>${format(semester.predicted)}</strong> · ${semester.predictedCourses}科目を予測${semester.unpredicted?`／${semester.unpredicted}科目は予測未入力`:''}</p>`:`<p class="record-caption">評価配分を登録すると、小テストからGPAを予測できます。</p>`}
    ${all.predicted!==null?`<p class="record-caption">累計の予測GPA <strong>${format(all.predicted)}</strong>${all.unpredicted?` · ${all.unpredicted}科目は予測未入力`:''}</p>`:''}
    ${semester.requiredGP!==null?`<p class="record-caption">この学期の未確定${semester.remainingCredits}単位で必要な平均GP：<strong>${Math.max(0,semester.requiredGP).toFixed(2)}</strong>${semester.requiredGP>4?' · この学期の登録範囲では3.0に届きません':''}</p>`:''}
    ${semester.risks.length?`<p class="plan-warning">小テスト平均80点未満：${semester.risks.map(r=>`${escapeText(r.subject.name)} ${r.average.toFixed(1)}点`).join('、')}</p>`:''}
    <button type="button" class="inline-link" onclick="openStudyRecords()">点数・評価配分を管理 ›</button></div>`;
}
function quizCourseSummaryHTML(semId,subject) {
  const q=getQuizSummary(semId,subject);
  return `<div class="quiz-course-summary"><span>小テスト ${q.count}/${subject.lessons}</span>${q.average!==null?`<strong class="${q.low?'score-low':''}">平均 ${q.average.toFixed(1)}点</strong>`:''}
    ${q.predicted!==null?`<span>予測 ${q.predicted.toFixed(1)}点 · ${q.grade}</span>`:''}
    ${q.requiredExam!==null&&q.evaluation.examScore===undefined?`<span> B目標の期末 ${Math.max(0,q.requiredExam).toFixed(1)}点${q.requiredExam>100?'（期末だけでは届きません）':''}</span>`:''}
    <button type="button" class="inline-link" onclick="openStudyRecords('${subject.code}')">点数を確認 ›</button></div>`;
}
// 進捗の学習日はその日だけの入力用選択。日跨ぎでは当日に戻す。
let progressRecordingDate=null,progressRecordingDay=null;
function getProgressRecordingDate(now=new Date()) {
  const today=japanDate(now);
  if(progressRecordingDay!==today){
    progressRecordingDay=today;progressRecordingDate=today;
    const input=document.querySelector('[data-progress-study-date]');
    if(input){input.max=today;if(document.activeElement!==input)input.value=today;}
  }
  return validCalendarDate(progressRecordingDate)&&progressRecordingDate<=today?progressRecordingDate:today;
}
function setProgressRecordingDate(date) {
  getProgressRecordingDate();
  if(!validCalendarDate(date)||date>japanDate())return false;
  progressRecordingDate=date;return true;
}
function newCompletionStudyDate() {
  return document.querySelector('.page.active')?.id==='page-progress'?getProgressRecordingDate():japanDate();
}
function saveQuizResult(semId,code,lesson,score,markComplete=false,studyDate=undefined) {
  const subject=SUBJECT_BY_CODE.get(code);
  if(!subject||!SEMESTERS.some(s=>s.id===semId)||!Number.isInteger(lesson)||lesson<1||lesson>subject.lessons||(score!==null&&!validQuizScore(score)))return false;
  const record=getStudyRecord(semId,code),quizScores={...record.quizScores},change={};
  const alreadyDone=isLessonRecorded(semId,code,lesson);
  if(studyDate!==undefined&&((!alreadyDone&&!markComplete)||typeof studyDate!=='string'
    ||(studyDate===''?markComplete:!validCalendarDate(studyDate)||studyDate>japanDate())))return false;
  if(score!==null)quizScores[lesson]={score:score.score,max:score.max};else delete quizScores[lesson];
  change.quizScores=quizScores;
  const studyDates={...record.studyDates};
  if(markComplete){
    const done=new Set(getViewedLessons(semId,code));
    if(!done.has(lesson))studyDates[lesson]=japanDate();
    done.add(lesson);change.viewedLessons=[...done].sort((a,b)=>a-b);change.assignments=[...change.viewedLessons];change.studyDates=studyDates;
  }
  if(studyDate!==undefined){
    if(studyDate==='')delete studyDates[lesson];else studyDates[lesson]=studyDate;
    change.studyDates=studyDates;
  }
  return changeStudyRecord(semId,code,change);
}
let activeQuizClose=null;
function lockQuizBackground() {
  if(typeof window==='undefined'||!document.body?.style)return ()=>{};
  const style=document.body.style,keys=['overflow','position','top','left','width'],previous=Object.fromEntries(keys.map(k=>[k,style[k]]));
  const x=window.scrollX||0,y=window.scrollY||0;
  style.overflow='hidden';style.position='fixed';style.top=`${-y}px`;style.left=`${-x}px`;style.width='100%';
  return ()=>{for(const key of keys)style[key]=previous[key];window.scrollTo(x,y);};
}
function bindQuizViewport(modal) {
  if(typeof window==='undefined')return ()=>{};
  const viewport=window.visualViewport;let frame=null,closed=false;
  const update=()=>{
    frame=null;if(closed||!modal.isConnected)return;
    const height=viewport?.height||window.innerHeight,top=viewport?.offsetTop||0,left=viewport?.offsetLeft||0,width=viewport?.width||window.innerWidth;
    if(Number.isFinite(height)&&height>0){modal.style.top=`${Math.max(0,top)}px`;modal.style.height=`${height}px`;modal.dataset.compact=String(height<360);}
    if(Number.isFinite(width)&&width>0){modal.style.left=`${Math.max(0,left)}px`;modal.style.width=`${width}px`;}
    const input=document.activeElement,body=modal.querySelector('[data-quiz-body]');
    if(!input?.matches?.('input')||!modal.contains?.(input)||!body?.getBoundingClientRect||!input.getBoundingClientRect)return;
    const bounds=body.getBoundingClientRect(),field=input.getBoundingClientRect();
    if(field.top<bounds.top+8)body.scrollTop-=bounds.top+8-field.top;
    else if(field.bottom>bounds.bottom-8)body.scrollTop+=field.bottom-bounds.bottom+8;
  };
  const schedule=()=>{if(closed||frame!==null)return;if(window.requestAnimationFrame)frame=window.requestAnimationFrame(update);else update();};
  viewport?.addEventListener('resize',schedule);viewport?.addEventListener('scroll',schedule);window.addEventListener('resize',schedule);window.addEventListener('orientationchange',schedule);
  modal.addEventListener('focusin',schedule);update();
  return ()=>{closed=true;if(frame!==null)window.cancelAnimationFrame?.(frame);viewport?.removeEventListener('resize',schedule);viewport?.removeEventListener('scroll',schedule);window.removeEventListener('resize',schedule);window.removeEventListener('orientationchange',schedule);modal.removeEventListener('focusin',schedule);};
}
function showQuizModal(semId,code,lesson,markComplete=false) {
  const subject=SUBJECT_BY_CODE.get(code);if(!subject||!SEMESTERS.some(s=>s.id===semId)||!Number.isInteger(lesson)||lesson<1||lesson>subject.lessons)return;
  activeQuizClose?.(false);
  document.getElementById('quiz-modal')?.remove();
  const origin=document.activeElement,modal=document.createElement('div'),record=getStudyRecord(semId,code),old=record.quizScores?.[lesson],done=isLessonRecorded(semId,code,lesson);
  const previous=Object.values(record.quizScores||{}).filter(validQuizScore).at(-1),date=done?(record.studyDates?.[lesson]||''):(markComplete?newCompletionStudyDate():'');
  modal.id='quiz-modal';modal.className='badge-plan-modal';modal.setAttribute('role','dialog');modal.setAttribute('aria-modal','true');modal.setAttribute('aria-labelledby','quiz-modal-title');
  modal.innerHTML=`<form class="badge-plan-dialog quiz-dialog" data-quiz-form><header><div><p class="card-label">STUDY RECORD</p><h2 id="quiz-modal-title" tabindex="-1">${escapeText(subject.name)} · コマ${lesson}</h2></div><button type="button" data-quiz-close aria-label="閉じる">×</button></header>
    <div class="quiz-body" data-quiz-body><label class="quiz-date-label">学習日<input type="date" name="studyDate" value="${date}" min="2000-01-01" max="${japanDate()}" ${markComplete?'required':''} ${!done&&!markComplete?'disabled':''}></label>
    ${!done&&!markComplete?'<p class="record-caption">学習日は完了を記録してから変更できます。</p>':''}
    <div class="quiz-inputs"><label>点数<input type="number" name="score" min="0" max="10000" step="any" inputmode="decimal" value="${old?.score??''}" ${markComplete?'required':''}></label><label>満点<input type="number" name="max" min="0.01" max="10000" step="any" inputmode="decimal" value="${old?.max??previous?.max??100}" required></label></div>
    <p class="quiz-preview" data-quiz-preview>点数を入力してください</p><p class="plan-warning" data-quiz-error role="alert" hidden></p>
    </div><div class="quiz-actions"><button type="submit" class="data-transfer-btn primary">${markComplete?'保存して完了':'変更を保存'}</button><button type="button" class="data-transfer-btn" data-quiz-later>${markComplete?'点数は後で入力':'点数を削除'}</button><button type="button" class="inline-link" data-quiz-cancel>キャンセル</button></div></form>`;
  let releaseViewport=()=>{},releaseBackground=()=>{},closed=false;
  const close=(notify=true)=>{if(closed)return;closed=true;document.activeElement?.blur?.();releaseViewport();modal.remove();releaseBackground();activeQuizClose=null;if(origin?.isConnected)origin.focus({preventScroll:true});if(notify)applyPendingUpdate();};
  activeQuizClose=close;
  modal.querySelectorAll('[data-quiz-close],[data-quiz-cancel]').forEach(b=>b.addEventListener('click',close));
  modal.addEventListener('click',e=>{if(e.target===modal)close();});
  modal.addEventListener('keydown',e=>{
    if(e.key==='Escape'){e.stopPropagation();close();}
    if(e.key==='Tab'){
      const inputs=[...modal.querySelectorAll('button,input')].filter(el=>!el.disabled&&(el.getClientRects?.().length??1)),first=inputs[0],last=inputs.at(-1);
      if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}
      else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}
    }
  });
  const form=modal.querySelector('form'),error=modal.querySelector('[data-quiz-error]');
  const read=()=>({score:Number(form.elements.score.value),max:Number(form.elements.max.value)});
  form.addEventListener('input',()=>{
    const value=read(),preview=modal.querySelector('[data-quiz-preview]');
    preview.textContent=form.elements.score.value!==''&&validQuizScore(value)?`${(value.score/value.max*100).toFixed(1)}点 / 100点 · ${gradeForScore(value.score/value.max*100)}相当`:'点数と満点を確認してください';
  });
  const commit=value=>{
    const input=form.elements.studyDate,studyDate=input&&!input.disabled?input.value:undefined;
    if(studyDate!==undefined&&(studyDate===''?markComplete:!validCalendarDate(studyDate)||studyDate>japanDate())){error.hidden=false;error.textContent='今日以前の正しい学習日を選んでください。';return;}
    if(!saveQuizResult(semId,code,lesson,value,markComplete,studyDate)){error.hidden=false;error.textContent='保存できませんでした。入力を保持しています。';return;}
    close();rerenderAfterProgressChange();
  };
  form.addEventListener('submit',e=>{e.preventDefault();const empty=form.elements.score.value==='',value=read();if((empty&&markComplete)||(!empty&&!validQuizScore(value))){error.hidden=false;error.textContent='0点以上、満点以下の点数を入力してください。';return;}commit(empty?null:value);});
  modal.querySelector('[data-quiz-later]').addEventListener('click',()=>commit(markComplete&&validQuizScore(old)?old:null));
  document.body.appendChild(modal);releaseBackground=lockQuizBackground();releaseViewport=bindQuizViewport(modal);modal.querySelector('#quiz-modal-title')?.focus({preventScroll:true});
}
// 長押し後の合成クリックは止め、スクロール・複数指・通常タップはそのまま。
let lessonInteractionsReady=false;
function setupLessonInteractions() {
  if(lessonInteractionsReady)return;lessonInteractionsReady=true;
  let pressed=null,suppressed=null,cancelledMenu=null;
  const buttonFor=target=>target?.closest?.('button[data-lesson-number]');
  const cancel=(inhibitMenu=false)=>{if(pressed){clearTimeout(pressed.timer);if(inhibitMenu===true)cancelledMenu={button:pressed.button,at:Date.now()};}pressed=null;};
  const open=button=>{
    const {lessonCode,lessonSem,lessonNumber}=button.dataset;
    button.focus({preventScroll:true});
    const semId=Number(lessonSem),lesson=Number(lessonNumber);
    showQuizModal(semId,lessonCode,lesson,!isLessonRecorded(semId,lessonCode,lesson));
  };
  const begin=(event,point,id)=>{
    if(event.isPrimary===false){cancel(true);return;}
    cancel();if(event.button!==undefined&&event.button!==0){if(event.button===2)cancelledMenu=null;return;}
    const button=buttonFor(event.target);if(!button||button.disabled||document.getElementById('quiz-modal'))return;
    suppressed=null;cancelledMenu=null;
    pressed={button,id,x:point.clientX,y:point.clientY,timer:null};
    const own=pressed;
    own.timer=setTimeout(()=>{if(pressed!==own||!button.isConnected)return;suppressed={button,at:Date.now()};cancel();open(button);},550);
  };
  const move=(point,id)=>{if(pressed&&(id!==pressed.id||Math.hypot(point.clientX-pressed.x,point.clientY-pressed.y)>10))cancel(true);};
  if(typeof window!=='undefined'&&'PointerEvent' in window){
    document.addEventListener('pointerdown',e=>begin(e,e,e.pointerId),{passive:true});
    document.addEventListener('pointermove',e=>move(e,e.pointerId),{passive:true});
    document.addEventListener('pointerup',cancel,{passive:true});document.addEventListener('pointercancel',()=>cancel(true),{passive:true});
  }else{
    let lastTouchAt=-Infinity;
    document.addEventListener('touchstart',e=>{lastTouchAt=Date.now();if(e.touches.length!==1){cancel(true);return;}begin(e,e.touches[0],e.touches[0].identifier);},{passive:true});
    document.addEventListener('touchmove',e=>{if(e.touches.length!==1){cancel(true);return;}move(e.touches[0],e.touches[0].identifier);},{passive:true});
    document.addEventListener('touchend',()=>{lastTouchAt=Date.now();cancel();},{passive:true});document.addEventListener('touchcancel',()=>cancel(true),{passive:true});
    document.addEventListener('mousedown',e=>{if(Date.now()-lastTouchAt<1000)return;begin(e,e,'mouse');},{passive:true});document.addEventListener('mousemove',e=>move(e,'mouse'),{passive:true});document.addEventListener('mouseup',cancel,{passive:true});
  }
  document.addEventListener('click',e=>{
    const button=buttonFor(e.target);
    if(!suppressed||button!==suppressed.button||e.detail===0||Date.now()-suppressed.at>1500)return;
    suppressed=null;e.preventDefault();e.stopImmediatePropagation();
  },{capture:true});
  document.addEventListener('contextmenu',e=>{
    const button=buttonFor(e.target);if(!button)return;e.preventDefault();
    if(document.getElementById('quiz-modal'))return;
    if(cancelledMenu?.button===button&&Date.now()-cancelledMenu.at<1500)return;
    // タッチスクロールで長押し判定が取消済みなら、遅れたメニューで編集を開かない。
    if(e.pointerType==='touch'&&!pressed)return;
    suppressed={button,at:Date.now()};cancel();open(button);
  });
  document.addEventListener('keydown',e=>{
    const button=buttonFor(e.target);if(!button||!(e.key==='F2'||e.key==='ContextMenu'||(e.shiftKey&&e.key==='F10')))return;
    e.preventDefault();cancel();open(button);
  });
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')cancel();});
  if(typeof window!=='undefined')window.addEventListener('blur',cancel);
}
let studyRecordsFocusCode=null;
function openStudyRecords(code=null) {
  studyRecordsFocusCode=code;activatePage('settings');document.querySelector('[data-settings-tab="records"]')?.click();
  if(code)document.querySelector(`[data-record-course="${code}"]`)?.scrollIntoView({block:'start'});
}
function renderStudyRecords() {
  const root=document.getElementById('study-records-content');if(!root)return;
  const sem=getCurrentSemester(),opened=new Set([...root.querySelectorAll('[data-record-course][open]')].map(el=>el.dataset.recordCourse));
  if(studyRecordsFocusCode)opened.add(studyRecordsFocusCode);
  root.innerHTML=`<div class="card"><div class="card-label">STUDY RECORDS</div><h2 class="card-title">🍑 学習日と小テスト</h2><p>${escapeText(sem.name)}</p>
    ${getRecordedSubjects(sem.id).map(s=>{
      const record=getStudyRecord(sem.id,s.code),e=record.evaluation||{},done=getViewedLessons(sem.id,s.code);
      return `<details class="record-course" data-record-course="${s.code}" ${opened.has(s.code)?'open':''}><summary>${escapeText(s.name)}</summary>${quizCourseSummaryHTML(sem.id,s)}
        <div class="record-unit-list">${Array.from({length:s.lessons},(_,i)=>{const n=i+1,q=record.quizScores?.[n];return `<div class="record-unit-row"><span>コマ${n}${done.includes(n)?' ✓':''}</span>${done.includes(n)?studyDateInputHTML(sem.id,s.code,String(n)):'<span class="record-caption">学習日未記録</span>'}<button type="button" class="score-edit" data-edit-score="${s.code}" data-score-lesson="${n}">${q?`${q.score} / ${q.max}点`:'点数を入力'}</button></div>`;}).join('')}${record.examTaken?`<label class="study-date-row"><span>期末 ✓</span>${studyDateInputHTML(sem.id,s.code,'exam')}</label>`:''}</div>
        <form class="evaluation-form" data-evaluation="${s.code}"><h3>シラバスの評価配分</h3><div class="evaluation-grid">${[['quizWeight','小テスト %'],['examWeight','期末 %'],['otherWeight','その他 %'],['examScore','期末 100点換算'],['otherScore','その他 100点換算']].map(([key,label])=>`<label>${label}<input name="${key}" type="number" min="0" max="100" step="any" inputmode="decimal" value="${e[key]??''}" ${key.endsWith('Weight')?'required':''}></label>`).join('')}</div><button type="submit" class="data-transfer-btn">評価配分を保存</button><p data-evaluation-status role="status" class="record-caption">${record.evaluation?'登録済み':'未設定'}</p></form></details>`;
    }).join('')||'<p>履修科目を選ぶと、記録を管理できます。</p>'}</div>`;
  bindStudyDateInputs(root,()=>renderStudyRecords());
  root.querySelectorAll('[data-edit-score]').forEach(b=>b.addEventListener('click',()=>showQuizModal(sem.id,b.dataset.editScore,Number(b.dataset.scoreLesson))));
  root.querySelectorAll('[data-evaluation]').forEach(form=>{
    form.addEventListener('input',()=>{form.dataset.dirty='true';});
    form.addEventListener('submit',event=>{
      event.preventDefault();const evaluation={};
      for(const key of ['quizWeight','examWeight','otherWeight','examScore','otherScore'])if(form.elements[key].value!=='')evaluation[key]=Number(form.elements[key].value);
      const status=form.querySelector('[data-evaluation-status]');
      if(!validEvaluation(evaluation)){status.textContent='評価配分は合計100%にしてください。';return;}
      if(changeStudyRecord(sem.id,form.dataset.evaluation,{evaluation})){
        form.dataset.dirty='false';status.textContent='保存しました';
        form.closest('[data-record-course]').querySelector('.quiz-course-summary').outerHTML=quizCourseSummaryHTML(sem.id,SUBJECT_BY_CODE.get(form.dataset.evaluation));
        applyPendingUpdate();
      }
      else status.textContent='保存できませんでした。入力を保持しています。';
    });
  });
  studyRecordsFocusCode=null;
}
