// Run: TZ=Asia/Tokyo node tests/regression.cjs
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {fixture}=require('./demo-fixture.cjs'),root=path.join(__dirname,'..'),storage=new Map();
const now=new Date('2031-04-03T12:00:00+09:00').getTime();
class Clock extends Date{constructor(...args){super(...(args.length?args:[now]))}static now(){return now;}}
let failKey=null;
const context=vm.createContext({console:{warn(){},error(){},log:console.log},Date:Clock,TextEncoder,setTimeout,clearTimeout,
 document:{addEventListener(){},querySelector(){return null;},querySelectorAll(){return []}},
 localStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>{if(k===failKey){failKey=null;throw Error('synthetic quota');}storage.set(k,v);},removeItem:k=>storage.delete(k)}});
const run=s=>vm.runInContext(s,context),json=s=>JSON.parse(JSON.stringify(run(s)));
for(const [,file] of fs.readFileSync(path.join(root,'index.html'),'utf8').matchAll(/<script src="\.\/(.+?)"><\/script>/g)){
 vm.runInContext(fs.readFileSync(path.join(root,file),'utf8'),context,{filename:file});
}
run('globalThis.demo='+JSON.stringify(fixture));
let count=0;function test(name,fn){fn();count++;console.log('PASS '+name);}
test('初回：学校別データなしでも既存記録を消さない',()=>{
 storage.set('cp-enrollments','{"1":["DEMO-001"]}');run('loadState()');
 assert.equal(run('privateDataReady'),false);assert.deepEqual(json('state.enrollments'),{1:['DEMO-001']});
});
test('架空マスターを検証して端末データを復元',()=>{
 run('loadState(demo,false)');assert.equal(run('privateDataReady'),true);assert.equal(run('ALL_SUBJECTS.length'),6);
 assert.equal(run('SUBJECT_BY_CODE.get("DEMO-001").name'),'架空科目A');
 assert.throws(()=>run('validatePrivateData({...demo,requiredCodes:["NONEXISTENT"]})'));
 assert.throws(()=>run('validatePrivateData({...demo,subjects:[...demo.subjects,demo.subjects[0]]})'));
});
test('開講条件・科目選択の正規化',()=>{
 assert.equal(run('getSubjectAvailability(SUBJECT_BY_CODE.get("DEMO-005"),SEMESTERS[0]).selectable'),false);
 assert.equal(run('getSubjectAvailability(SUBJECT_BY_CODE.get("DEMO-005"),SEMESTERS[1]).selectable'),true);
 assert.equal(run('getSubjectAvailability(SUBJECT_BY_CODE.get("DEMO-006"),SEMESTERS[1]).selectable'),false);
 assert.deepEqual(json('normalizeEnrollments({1:["DEMO-001","DEMO-001","BAD"],3:["DEMO-001"]})'),{1:['DEMO-001']});
});
test('卒業計画は架空マスターの指定条件を読み込む',()=>{
 const a=json('getGraduationPlan(["DEMO-001","DEMO-002","DEMO-003","DEMO-004","DEMO-001"])');
 assert.equal(a.total,5);assert.equal(a.counted,5);assert.equal(a.meetsPlan,true);
 assert.equal(run('getGraduationPlan(["DEMO-001"]).meetsPlan'),false);
});
test('架空の確定締切・期末を参照する',()=>{
 assert.equal(run('getLessonDeadline(1,SUBJECT_BY_CODE.get("DEMO-001"),SEMESTERS[0]).toISOString()'),'2031-04-02T03:00:00.000Z');
 assert.equal(run('isLessonAvailable(1,SUBJECT_BY_CODE.get("DEMO-001"),SEMESTERS[0])'),true);
 run('state.enrollments={1:["DEMO-001","DEMO-002"]};state.currentSemesterId=1');
 assert.equal(run('getRelevantExams(SEMESTERS[0]).length'),1);
});
test('成績・学習記録を区別し保存する',()=>{
 run('state.records={};state.progress={};saveState()');
 assert.equal(run('setLessonCompletion(1,"DEMO-001",1,true)'),true);
 assert.equal(run('isLessonRecorded(1,"DEMO-001",1)'),true);
 assert.equal(run('getStudyRecord(1,"DEMO-001").examTaken'),false);
 assert.equal(run('changeStudyRecord(1,"DEMO-001",{grade:"A"})'),true);
 assert.equal(run('changeStudyRecord(1,"DEMO-002",{grade:"F"})'),true);
 const summary=json('getGradeSummary(1)');assert.equal(summary.gpa,8/3);
 run('loadState()');assert.equal(run('getStudyRecord(1,"DEMO-001").grade'),'A');
 assert.equal(run('isLessonRecorded(1,"DEMO-001",1)'),true);
});
test('保存失敗のロールバック',()=>{
 const before=json('snapshotStudyState()');failKey='cp-records-v1';
 assert.equal(run('changeStudyRecord(1,"DEMO-001",{grade:"B"})'),false);
 assert.deepEqual(json('snapshotStudyState()'),before);
 assert.equal(storage.has('cp-save-journal-v1'),false);
});
test('架空バッジは選択要件と正式記録を区別',()=>{
 assert.equal(run('getBadgePlan(BADGES[0],new Set(["DEMO-001"])).satisfied'),true);
 assert.equal(run('getBadgePlan(BADGES[0],new Set()).satisfied'),false);
});
test('旧／現行バックアップ形式と識別子保持',()=>{
 const old=json('parseBackupPayload({format:BACKUP_FORMAT,version:1,data:{enrollments:{1:["DEMO-001"]},progress:{"DEMO-001":4},currentSemesterId:1}})');
 assert.deepEqual(old.enrollments,{1:['DEMO-001']});assert.deepEqual(old.records,{});
 const latest=json('parseBackupPayload({format:BACKUP_FORMAT,version:BACKUP_VERSION,data:snapshotStudyState()})');
 assert.equal(latest.records[1]['DEMO-001'].grade,'A');
 assert.throws(()=>run('parseBackupPayload({format:BACKUP_FORMAT,version:99,data:{}})'));
 assert.throws(()=>run('parseBackupPayload({format:BACKUP_FORMAT,version:6,data:{...snapshotStudyState(),enrollments:{1:["INVALID"]}}})'));
});
test('新規端末でバックアップからマスター・記録を復元',()=>{
 const backup=json('({format:BACKUP_FORMAT,version:BACKUP_VERSION,data:snapshotStudyState()})');
 storage.clear();run('loadState()');assert.equal(run('privateDataReady'),false);
 run('globalThis.coldBackup='+JSON.stringify(backup));
 run('Object.assign(state,parseBackupPayload(coldBackup));hydratePrivateData(state.privateData)');
 assert.equal(run('privateDataReady'),true);
 assert.equal(run('saveState()'),true);
 run('loadState()');assert.equal(run('getStudyRecord(1,"DEMO-001").grade'),'A');
 assert.match(fs.readFileSync(path.join(root,'index.html'),'utf8'),/id="initial-restore-btn"/);
});
test('資料機能は同じ保存形式と回答判定を維持',()=>{
 assert.equal(run('MATERIAL_FORMAT'),'my-study-tracker-materials');
 assert.equal(run('APP_VERSION'),'80');
 assert.equal(run('studyAnswerCorrect({answer:"ABC",aliases:[]}," ＡＢＣ。 ","written")'),true);
 assert.equal(run('studyAnswerCorrect({answer:"ABC",aliases:[]},"AB","written")'),false);
});
test('モバイル：キーボード時だけナビを隠し、閉じたら復元',()=>{
 const t=(extra)=>run('keyboardViewportOpen('+JSON.stringify({baseline:850,layoutHeight:850,visibleHeight:500,scale:1,editing:true,wasOpen:false,touch:true,...extra})+')');
 assert.equal(t({}),true);
 assert.equal(t({visibleHeight:850}),false);
 assert.equal(t({editing:false,wasOpen:true}),true);
 assert.equal(t({editing:false,wasOpen:true,visibleHeight:840}),false);
 assert.equal(t({touch:false}),false);
 assert.equal(t({scale:2}),false);
 assert.equal(t({editing:false}),false);
});
console.log(count+' tests passed');
