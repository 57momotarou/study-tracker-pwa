// All entries are fictional. No real school, courses, class materials or personal records.
const blocks=[
  {title:'Sample rest',kind:'sleep',start:'00:00',end:'08:00'},
  {title:'Sample day',kind:'life',start:'08:00',end:'18:00'},
  {title:'Sample study',kind:'study',start:'18:00',end:'20:00'},
  {title:'Sample rest',kind:'sleep',start:'20:00',end:'24:00'}
];
function course(code,name,category,credits,extra={}) {
  return {code,name,category,type:'Sample type',credits,lessons:3,open_type:'一斉',term:'通期',attendanceKey:'sample',...extra};
}
const semester=(id,season,start,end,year)=>({
  id,name:'架空学期 '+id,season,start,end,year,
  lectureStart:start+'T12:00:00+09:00',
  attendance:{sample:[null,...[2,9,16].map((day,i)=>({start:start+'T12:00:00+09:00',end:start.slice(0,8)+String(day).padStart(2,'0')+'T12:00:00+09:00'}))]},
  exams:[{label:'架空期末',date:end+'T12:00:00+09:00',keys:['sample']}]
});
const fixture={
  subjects:[course('DEMO-001','架空科目A','専門',2),course('DEMO-002','架空科目B','教養',1),
    course('DEMO-003','架空科目C','外国語',1),course('DEMO-004','架空科目D','専門',1),
    course('DEMO-005','架空科目E','専門',1,{offered_from:'2031-秋'}),course('DEMO-006','架空科目F','教養',1,{retired_from:'2031-秋'})],
  semesters:[semester(1,'春','2031-04-01','2031-07-31',2031),semester(2,'秋','2031-10-01','2032-01-31',2031)],
  badges:[{id:'demo-basic',name:'架空バッジ',category:'専門',level:'bronze',requirements:{codes:['DEMO-001']}}],
  guide:[{title:'架空ガイド',tags:'テスト',source:'架空資料',html:'<p>試験専用の架空データです。</p>'}],
  rules:{specialized:2,liberal:1,foreignRequired:1,foreignElective:0,foreignCommonMax:0,common:1,total:5},
  requiredCodes:['DEMO-001'],
  planner:{note:'テスト用',lessonMinutes:30,assignmentMinutes:5,examMinutes:30,wake:'08:00',bed:'20:00',latestBed:'20:00',workday:blocks,holiday:blocks,holidays:{},holidayYears:[2031,2032]}
};
module.exports={fixture,payload:{format:'my-study-tracker-private',version:1,data:fixture}};
