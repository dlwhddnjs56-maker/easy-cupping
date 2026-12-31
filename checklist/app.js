/* 카페 체크리스트
   - 체크는 기록을 쌓는 방식입니다. 업무(task)와 원래 날짜(due)마다 마지막 기록이 현재 상태입니다.
   - 날짜가 바뀌면 새 날짜의 기록이 비어 있으므로 자정에 저절로 초기화됩니다. */
{
const $=i=>document.getElementById(i),esc=s=>String(s??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
const DN='일월화수목금토',P=n=>String(n).padStart(2,'0');

/* ---------- 날짜 (항상 한국 시간) ---------- */
const kst=ms=>new Date(ms+324e5).toISOString(),dayOf=ms=>kst(ms).slice(0,10),timeOf=ms=>kst(ms).slice(11,16);
const D=k=>new Date(k+'T00:00:00Z'),plus=(k,n)=>new Date(+D(k)+n*864e5).toISOString().slice(0,10);
const dow=k=>D(k).getUTCDay(),mon=k=>plus(k,-((dow(k)+6)%7)),md=k=>+k.slice(5,7)+'/'+ +k.slice(8);

/* ---------- 구역 ---------- */
const BL={
open:[['o0','7:00',420,450],['o1','7:00~8:00',420,480],['o2','8:00~9:00',480,540]],
lunch:[['l1','10:00~11:00',600,660],['l2','11:30~12:00',690,720]],
close:[['c1','13:00',780,810],['c2','13:30',810,870],['c3','14:30',870,900],['c4','15:00',900,930],['c5','15:30',930,990],['c6','16:30',990,1020],['c7','17:00',1020,1050],['c8','17:30',1050,1080],['c9','18:00',1080,1110],['c10','18:30',1110,1140],['c11','19:00',1140,1170],['c12','19:30',1170,1200]],
etc:[['e1','기타',0,1440]]};
const TAB={open:'오픈',lunch:'점심 러시 전',close:'마감',etc:'기타',week:'주간',set:'설정'};
const blockOf=b=>{for(const k in BL){const x=BL[k].find(z=>z[0]===b);if(x)return[k,x]}return['week',['w','주간']]};

/* ---------- 저장소 ---------- */
const LS='chk1',KEEP_D=8,KEEP_W=45;
let S={token:'',ver:0,seq:0,off:0,start:'',cfg:{tasks:[],staff:[],off:[]},ev:[],out:[]};
try{const x=JSON.parse(localStorage.getItem(LS));if(x)S={...S,...x}}catch(e){}
const nowMs=()=>Date.now()+S.off,now=()=>{const t=timeOf(nowMs());return +t.slice(0,2)*60+ +t.slice(3)};
let TODAY=dayOf(nowMs());
const keep=()=>{const a=plus(TODAY,-KEEP_D),b=plus(TODAY,-KEEP_W);
 S.ev=[...EV.values()].filter(e=>e.kind==='o'||(e.kind==='d'?e.day>=a:e.due>=b||e.day>=b));
 try{localStorage.setItem(LS,JSON.stringify(S))}catch(e){toast('이 기기의 저장 공간이 부족합니다')}};
const EV=new Map(),LAST=new Map();
const newer=(a,b)=>a.at-b.at||(a.s||1e15)-(b.s||1e15);
const addEv=e=>{const old=EV.get(e.id);if(old&&old.s)return;EV.set(e.id,e);const k=e.k+'|'+e.due,c=LAST.get(k);if(!c||c.id===e.id||newer(e,c)>=0)LAST.set(k,e)};
const dropEv=id=>{const e=EV.get(id);if(!e)return;EV.delete(id);const k=e.k+'|'+e.due;LAST.delete(k);for(const x of EV.values())if(x.k+'|'+x.due===k)addEv(x),LAST.set(k,!LAST.get(k)||newer(x,LAST.get(k))>=0?x:LAST.get(k))};
S.ev.forEach(addEv);S.out.forEach(addEv);
const rec=(t,due)=>{const e=LAST.get(t.id+'|'+due);return e&&e.act!=='undo'?e:null};

/* ---------- 업무 규칙 ---------- */
/* 휴무 = 주말 + 빨간날(자동 계산) + 직접 넣은 휴무일 - 영업하기로 한 빨간날.  off 한 줄: [날짜, 이름, 영업함, 넣은 날] */
const isOff=k=>{const o=S.cfg.off.find(o=>o[0]===k);if(o)return o[2]?null:o;const n=redDays(+k.slice(0,4)).get(k);return n?[k,n]:null};
const closed=k=>dow(k)%6===0||!!isOff(k);
const def=(t,k)=>{const h=(t.hist||[]).find(h=>h.until>=k);return h?{...t,...h.v}:t};   // 그 날짜에 쓰던 내용
const alive=(t,k)=>k>=(t.created||'')&&(!t.ended||k<t.ended||!!rec(t,k));
const occurs=(t,k)=>!t.once&&(!t.days?!closed(k):t.days.includes(dow(k))&&(!t.monthly||+k.slice(8)<=7));
/* 휴무일의 주간 청소(spread)는 같은 주의 남은 영업일에 나눕니다. 그날 청소가 적은 날부터, 같으면 휴무일에 가까운 날로 */
let PL={};
const plan=m=>{const key=[S.ver,S.start,S.cfg.tasks.length,TODAY].join();if(PL.key!==key)PL={key};if(PL[m])return PL[m];
 const r=PL[m]={},ds=[0,1,2,3,4].map(n=>plus(m,n)),open=ds.filter(k=>!closed(k)),load={},name={};if(open.length===5||!open.length)return r;
 const at=k=>S.cfg.tasks.filter(x=>!x.once&&alive(x,k)).map(x=>[x,def(x,k)]).filter(([,t])=>t.b==='w'&&occurs(t,k));
 open.forEach(k=>{const a=at(k);load[k]=a.length;name[k]=new Set(a.map(x=>x[1].t))});
 for(const h of ds.filter(closed)){const made=S.cfg.off.find(o=>o[0]===h)?.[3]||'',a=at(h);
  a.forEach(([,t])=>{const e=moved(t,h)||(!t.spread&&t.pull?eff(t,h):null);if(load[e]!==undefined)load[e]++});
  const c1=open.filter(k=>k>=S.start&&k>=made),c=c1.length?c1:open;
  a.filter(([,t])=>t.spread&&!moved(t,h)).forEach(([x,t])=>{const s=k=>[name[k].has(t.t)?1:0,load[k],Math.abs(D(k)-D(h)),k<h?0:1];
   const k=c.slice().sort((p,q)=>{const a=s(p),b=s(q);for(let i=0;i<4;i++)if(a[i]!==b[i])return a[i]-b[i];return 0})[0];r[x.id+'|'+h]=k;load[k]++;name[k].add(t.t)})}
 return r};
const moved=(t,due)=>{const k=t.move?.[due];return k&&!closed(k)?k:null};
const eff=(t,due)=>{if(!closed(due))return due;const mv=moved(t,due);if(mv)return mv;if(t.b==='w'&&t.spread)return plan(mon(due))[t.id+'|'+due]||null;if(!t.pull)return null;let k=due;for(let i=0;i<15&&closed(k);i++)k=plus(k,-1);return k};
const dues=k=>{if(closed(k))return[];const r=[k];let n=plus(k,1);while(closed(n)&&r.length<15){r.push(n);n=plus(n,1)}return r};
const kindOf=t=>t.once?'o':t.b==='w'?'w':'d';
const items=(tab,k)=>{const r=[];if(closed(k))return r;const ds=dues(k);if(tab==='week')for(let n=0;n<12;n++){const d=plus(mon(k),n);if(closed(d)&&!ds.includes(d))ds.push(d)}const bs=tab==='week'?['w']:BL[tab].map(b=>b[0]);
 for(const raw of S.cfg.tasks){
  if(raw.once){const t=def(raw,k);if(!bs.includes(t.b))continue;const c=rec(raw,raw.once);
   if(raw.ended&&raw.ended<=k&&!(c&&c.day===k))continue;
   if(raw.once===k||(raw.once<k&&k<=TODAY&&(!c||c.day>=k)))r.push({t,due:raw.once,r:c&&c.day<=k?c:null});continue}
  for(const d of ds){const t=def(raw,d);if(!bs.includes(t.b)||t.once||!alive(raw,d)||(!occurs(t,d)&&!rec(raw,d))||(d!==k&&eff(t,d)!==k))continue;r.push({t,due:d,r:rec(raw,d)})}}
 r.sort((a,b)=>a.t.sort-b.t.sort);
 return tab==='week'?[...r.filter(i=>i.due===k),...r.filter(i=>i.due!==k)]:r};
/* 밀린 주간 청소: 다음 차례가 오기 전까지 따라다닙니다 */
const overdue=()=>{const r=[],nowIds=new Set(items('week',TODAY).map(i=>i.t.id));for(const raw of S.cfg.tasks){if(raw.ended)continue;let hit=null;
  for(let i=-6;i<=35;i++){const d=plus(TODAY,-i);const t=def(raw,d);if(t.b!=='w'||!alive(raw,d)||!occurs(t,d))continue;const e=eff(t,d);if(!e||e>=TODAY||e<S.start)continue;hit={t,due:d,on:e,r:rec(raw,d)};break}
  if(!hit)continue;if(hit.r?hit.r.day===TODAY:!nowIds.has(raw.id))r.push(hit)}
 return r};
const BUSY=()=>!closed(TODAY);
const stat=(tb,k)=>{const it=items(tb,k),d=it.filter(i=>i.r).length;let late=0;
 if(k===TODAY&&tb==='week')late=overdue().filter(i=>!i.r).length;
 else if(k===TODAY&&BL[tb]&&tb!=='etc')late=it.filter(i=>BL[tb].find(b=>b[0]===i.t.b)[3]<=now()&&!i.r).length;
 return{n:it.length,d,late}};

/* ---------- 서버 ---------- */
const C=window.CUPPING_CONFIG||{};
const rpc=async(fn,args)=>{const c=new AbortController(),t=setTimeout(()=>c.abort(),15000);
 try{const r=await fetch(C.url.trim()+'/rest/v1/rpc/'+fn,{method:'POST',signal:c.signal,headers:{apikey:C.anonKey.trim(),'Content-Type':'application/json'},body:JSON.stringify(args)});
  const j=await r.json().catch(()=>null);if(!r.ok)return{error:r.status===404?'setup':'server',msg:j?.message||''};return j}
 catch(e){return{error:'net'}}finally{clearTimeout(t)}};
const MSG={net:'인터넷에 연결되어 있지 않습니다',setup:'Supabase에서 설치 SQL을 아직 실행하지 않았습니다',server:'서버에서 오류가 났습니다. 잠시 뒤 다시 해 주세요',too_many:'비밀번호를 여러 번 틀렸습니다. 10분 뒤에 다시 해 주세요',bad_pass:'비밀번호가 맞지 않습니다',no_pass:'Supabase에 비밀번호가 아직 저장되지 않았습니다',manager:'매니저 비밀번호가 필요합니다',short:'비밀번호가 너무 짧습니다 (매장 6자, 매니저 4자 이상)',bad:'입력한 내용을 확인해 주세요'};
let net=true,syncing=false,again=false,mgr=0;
const setMgr=v=>{if(v!==undefined)mgr=v||0},isMgr=()=>mgr>nowMs();
const NO={locked:'다른 기기에서 먼저 끝낸 지난 기록이라 반영하지 않았습니다',date:'날짜가 지난 체크라 반영하지 않았습니다. 매니저 모드에서 수정해 주세요',task:'삭제된 업무라 반영하지 않았습니다',bad:'잘못된 기록이라 반영하지 않았습니다'};
const sync=async()=>{if(!S.token)return;if(syncing){again=true;return}syncing=true;let changed=false;
 try{do{again=false;
  while(S.out.length){const b=S.out.slice(0,200),r=await rpc('chk_push',{p_token:S.token,p_events:b});
   if(r?.error){net=r.error!=='net';if(r.error==='device'){leave();return}if(r.error==='net'||r.error==='server'||r.error==='setup')throw 0;}
   const no=r?.no||[];const ids=new Set(b.map(e=>e.id));S.out=S.out.filter(e=>!ids.has(e.id));
   if(no.length){no.forEach(x=>dropEv(x.id));toast(NO[no[0].why]||NO.bad)}changed=true}
  for(;;){const t0=Date.now(),r=await rpc('chk_pull',{p_token:S.token,p_ver:S.ver,p_seq:S.seq,p_from:plus(TODAY,-KEEP_D),p_wfrom:plus(TODAY,-KEEP_W)});
   if(!r||r.error){net=r?.error!=='net';if(r?.error==='device'){leave();return}throw 0}
   if(!net||!S.start)changed=true;net=true;S.off=Math.round(r.now-(t0+Date.now())/2);if(S.start!==r.start){S.start=r.start;changed=true}
   if(mgr!==r.mgr){setMgr(r.mgr);changed=true}
   if(r.cfg){S.cfg=r.cfg;S.ver=r.ver;changed=true}
   if(r.ev.length){r.ev.forEach(e=>{EV.delete(e.id);addEv(e)});changed=true}
   S.seq=r.seq;if(!r.more)break}
 }while(again)}catch(e){if(e!==0)console.error(e);changed=true}
 finally{syncing=false}
 keep();tick();if(changed)redraw()};
const pullRange=async(kind,from,to)=>{let q=0;for(;;){const r=await rpc('chk_range',{p_token:S.token,p_kind:kind,p_from:from,p_to:to,p_seq:q});if(!r||r.error)return r?.error||'server';r.ev.forEach(e=>{EV.delete(e.id);addEv(e)});if(!r.more)return'';q=r.seq}};
const HAVE=new Set();let loading='';
/* 오래된 날짜는 볼 때 불러옵니다. 아직 없으면 false */
const ready=(kind,from,to)=>{const k=kind+from+to,edge=plus(TODAY,-(kind==='d'?KEEP_D:KEEP_W));if(from>=edge||to<S.start&&kind==='d'||HAVE.has(k))return true;
 if(loading!==k){loading=k;pullRange(kind,from,to).then(e=>{if(e){loading='x'+k;failed=k}else{HAVE.add(k);loading=''}redraw()})}return false};
let failed='';
const save=async(kind,row)=>{const r=await rpc('chk_save',{p_token:S.token,p_kind:kind,p_row:row});if(!r||r.error){toast((MSG[r?.error]||MSG.server)+(r?.msg?` (${r.msg})`:''));if(r?.error==='manager'){mgr=0;edit=false;redraw()}return false}if(r.mgr)setMgr(r.mgr);await sync();return true};
const leave=()=>{S.token='';keep();join('이 기기의 등록이 풀렸습니다. 매장 비밀번호를 다시 입력해 주세요')};

/* ---------- 화면 ---------- */
let tab='open',day=TODAY,edit=false,only=false,view='week',who=null,whoT=0,pick=null,F=null,tt,touch=Date.now(),started=false,xm=TODAY.slice(0,7);
const autoTab=()=>{const m=now();return m<570?'open':m<750?'lunch':'close'};
const byline=(r,due,full)=>{const d=dayOf(r.at),na=r.act==='na',when=(r.day!==due&&r.kind!=='d'?`${md(r.day)} ${DN[dow(r.day)]} `:'')+(r.src==='paper'?'종이 기록':r.day!==d?`${md(d)} 입력`:timeOf(r.at));
 return`<span class="by">${full?esc(r.names.join(', '))+' ':''}<small>${na?'해당 없음 ':''}${when}</small></span>`};
/* 체크 칸에는 체크 표시 대신 이름을 적습니다. 둘이면 두 줄, 셋부터는 '외 n' */
const boxOf=r=>{if(!r)return'<span class="box"></span>';const n=r.names,v=n.length>2?[n[0],`외 ${n.length-1}`]:n;return`<span class="box ${v.length>1?'m':v[0].length>3?'xl':v[0].length>2?'l':''}">${v.map(x=>`<b>${esc(x.length>4?x.slice(0,3)+'…':x)}</b>`).join('')}</span>`};
const row=(i,wk,late)=>{const{r,t,due}=i,at=wk||day,tag=t.once?(t.once<day?`<span class="tag">${md(t.once)}부터</span>`:''):late?`<span class="tag red">${md(i.on)} ${DN[dow(i.on)]}요일 못 한 것</span>`:due!==at?`<span class="tag">${DN[dow(due)]}요일분</span>`:'';
 const by=r?byline(r,due===at?at:due,edit&&!late):'',txt=`<span class="t"><span>${esc(t.t)} ${tag}${t.monthly?' <span class="tag">월 1회</span>':''}</span>${t.n?`<small class="${t.warn?'w':''}">${esc(t.n)}</small>`:''}${wk?by:''}`;
 if(edit&&!late)return`<button class="row mv" data-mv data-a="edit" data-i="${t.id}" data-due="${due}"><span class="grip" aria-hidden="true"></span>${txt}</span>${wk?'':by}</button>`;
 return`<button class="row ${r?r.act==='na'?'done na':'done':''}" role="checkbox" aria-checked="${!!r}" data-a="chk" data-i="${t.id}" data-due="${due}">${boxOf(r)}${txt}</span>${wk?'':by}</button>`};
const offName=k=>isOff(k)?isOff(k)[1]+' 휴무':'주말';
const waitMsg=()=>`<p class="empty">${loading[0]==='x'?'지난 기록은 인터넷에 연결되면 볼 수 있습니다.':'기록을 불러오는 중입니다.'}</p>`;

const drawNav=()=>{$('nav').innerHTML=Object.keys(TAB).map(k=>{let s='';if(k==='set')s='<small>직원, 휴무일, 엑셀</small>';else{const c=stat(k,day);s=c.late?`<small class="late">${k==='week'?'밀린 청소':'지난 업무'} ${c.late}개</small>`:c.n?`<small>${c.d===c.n?'완료':c.d+' / '+c.n}</small>`:'<small>없음</small>'}return`<button data-a="tab" data-i="${k}" class="${k==='set'?'end':''}" ${tab===k?'aria-current="page"':''}>${TAB[k]}${s}</button>`}).join('')+`<p class="${net&&!S.out.length?'':'net'}">${net?S.out.length?`${S.out.length}개 저장하는 중`:'모두 저장됨':`인터넷 끊김${S.out.length?`, ${S.out.length}개 대기`:''}`}</p>`};
const draw=()=>{if(!S.token)return;drawNav();
 const wk=tab==='week',m=mon(day),lbl=wk?(view==='week'?`${md(m)} ~ ${md(plus(m,4))}`:`${+plus(m,2).slice(0,4)}년 ${+plus(m,2).slice(5,7)}월`):`${+day.slice(5,7)}월 ${+day.slice(8)}일 ${DN[dow(day)]}요일`;
 $('head').innerHTML=`<h1>${TAB[tab]}</h1>`+(tab==='set'?'':`<div class="date"><button data-a="mv" data-i="-1" aria-label="이전">‹</button><span>${lbl}</span><button data-a="mv" data-i="1" aria-label="다음">›</button>${day!==TODAY?'<button class="today" data-a="today">오늘로</button>':''}</div>`)+`<span class="sp"></span><span id="clock">${timeOf(nowMs())}</span>`+(tab==='set'?'':(wk?`<button class="btn" data-a="view" aria-pressed="${view==='month'}">월별 표</button>`:`<button class="btn" data-a="only" aria-pressed="${only}">남은 것만</button>`)+`<button class="btn" data-a="mode" aria-pressed="${edit}">${edit?'편집 끝내기':'편집'}</button>`);
 let b='';if(isMgr())b+=`<div class="mgr"><span>매니저 모드 (${timeOf(mgr)}까지)</span><button data-a="mgroff">끄기</button></div>`;
 if(tab!=='set'&&!edit)b+=`<div class="who"><span>${who?'체크하는 사람':'본인을 먼저 고르면 한 번에 체크됩니다'}</span>${S.cfg.staff.map(n=>`<button data-a="who" data-i="${esc(n)}" aria-pressed="${who===n}">${esc(n)}</button>`).join('')}</div>`;
 if(!wk&&tab!=='set'){const f=[...new Set(items(tab,day).filter(i=>!i.t.once&&i.due!==day).map(i=>i.due))].filter(isOff);if(f.length)b+=`<p class="note">${f.map(d=>`${md(d)}(${DN[dow(d)]}) ${esc(isOff(d)[1])}`).join(', ')} 휴무라서 그날 업무 일부를 ${day===TODAY?'오늘':'이날'} 합니다.</p>`}
 if(edit&&tab!=='set')b+=`<p class="tip">${wk?'끌면 다른 요일이나 순서로 옮기고, 누르면 내용을 고칩니다. 옮긴 요일은 매주 적용됩니다.':tab==='etc'?'끌면 순서를 바꾸고, 누르면 내용을 고칩니다.':'끌면 다른 시간대나 순서로 옮기고, 누르면 내용을 고칩니다. 다른 탭으로 보내려면 눌러서 "넣을 곳"을 바꾸세요.'}</p>`;
 $('bar').innerHTML=b;
 $('list').innerHTML=tab==='set'?setup():wk?(view==='week'?week(m):month(m)):list()};
/* 입력 중이거나 창이 열려 있으면 화면을 갈아엎지 않습니다 */
const redraw=()=>{if(!S.token||G?.on)return;const a=document.activeElement;if(tab==='set'&&a&&/INPUT|SELECT/.test(a.tagName)&&$('list').contains(a)){drawNav();return}const y=$('list').scrollTop;draw();$('list').scrollTop=y};
const list=()=>{
 if(!S.cfg.tasks.length)return'<p class="empty">업무 목록을 불러오는 중입니다.</p>';
 if(closed(day))return`<p class="empty">${esc(offName(day))}입니다. 이날의 주간 청소는 같은 주 다른 날에 나눠서 표시됩니다.</p>`;
 if(day<S.start)return'<p class="empty">앱을 쓰기 전 날짜입니다.</p>';
 if(!ready('d',day,day))return waitMsg();
 const it=items(tab,day),add=b=>edit?`<div class="add" style="grid-column:1/-1;padding:10px 14px"><button class="btn" data-a="new" data-i="${b}">업무 추가</button></div>`:'';
 if(tab==='etc'){const v=it.filter(i=>!only||!i.r);return`<div class="rows" style="border:0" data-b="e1">${v.map(i=>row(i)).join('')}</div>${v.length?'':'<p class="empty">남은 기타 업무가 없습니다.</p>'}${day>=TODAY?'<div class="add"><button class="btn main" data-a="new" data-i="e1">업무 추가</button></div>':''}`}
 return BL[tab].map(b=>{
  const all=it.filter(i=>i.t.b===b[0]),v=all.filter(i=>!only||edit||!i.r);let left=all.filter(i=>!i.r).length,sp='';
  if(b[0]==='c3'){const w=items('week',day),d=w.filter(i=>i.r).length,o=day===TODAY&&!edit?overdue().filter(i=>!only||!i.r):[],ol=o.filter(i=>!i.r).length;left+=w.length-d+ol;
   if(o.length)sp+=`<div class="role">밀린 주간 청소. 지금 하면 오늘 한 것으로 기록됩니다.</div>`+o.map(i=>row(i,null,true)).join('');
   if(w.length&&(!only||w.length>d))sp+=`<button class="row" style="grid-column:1/-1" data-a="tab" data-i="week"><span class="t"><span>오늘의 주간 청소 ${w.length}개 중 ${d}개 완료</span><small>${w.filter(i=>!i.r).map(i=>esc(i.t.t)).join(' / ')||'모두 끝났습니다'}</small></span><span class="btn">주간 탭 열기</span></button>`}
  if(!v.length&&!sp&&!edit)return'';
  let role='';const rows=v.map(i=>{const x=i.t.role&&i.t.role!==role?`<div class="role">${esc(i.t.role)}</div>`:'';role=i.t.role||'';return x+row(i)}).join('');
  const cur=day===TODAY&&now()>=b[2]&&now()<b[3],late=day===TODAY&&b[3]<=now()&&left;
  return`<section class="blk ${cur?'now':''}" ${cur?'id="cur"':''} ${b[0]==='c3'?'':`data-b="${b[0]}"`}><h2>${b[1]}<small class="${late?'late':''}">${left?left+'개 남음':'완료'}</small></h2><div class="rows">${sp}${rows}${b[0]==='o1'&&!only?'<div class="meet">8:00 안전미팅</div>':''}${b[0]==='c3'?'':add(b[0])}</div></section>`}).join('')||'<p class="empty">남은 업무가 없습니다.</p>'};
const week=m=>{if(!S.cfg.tasks.length||!ready('w',m,plus(m,6)))return waitMsg();
 const o=!edit&&m===mon(TODAY)?overdue().filter(i=>i.due<m):[];
 return(o.length?`<div class="over"><div class="role">지난주에 못 한 청소</div><div class="rows" style="border:0">${o.map(i=>row(i,null,true)).join('')}</div></div>`:'')+`<div class="week" ${o.length?'style="min-height:0"':''}>${[0,1,2,3,4].map(n=>{const k=plus(m,n),f=isOff(k),it=items('week',k);
 return`<section data-k="${k}" class="${k===TODAY?'today':''} ${f?'off':''}"><h2>${DN[dow(k)]} ${md(k)}<small>${f?'휴무':it.filter(i=>i.r).length+' / '+it.length}</small></h2>${f?`<p>${esc(f[1])} 휴무. ${[0,1,2,3,4].some(x=>!closed(plus(m,x)))?'이날 청소는 이번 주 다른 날로 나눴습니다.':'이번 주는 모두 휴무입니다.'}</p>`:it.map(i=>row(i,k)).join('')}${edit&&!f?`<div class="add" style="padding:12px"><button class="btn" data-a="new" data-i="w" data-d="${dow(k)}">업무 추가</button></div>`:''}</section>`}).join('')}</div>`};
const weeksOf=mo=>{let s=mon(mo+'-01');const ws=[];for(let i=0;i<7;i++,s=plus(s,7))if(plus(s,2).slice(0,7)===mo)ws.push(s);return ws};
/* 월별 표의 한 칸 */
const cell=(raw,k)=>{const t=def(raw,k);if(t.b!=='w'||!alive(raw,k))return['',''];const r=rec(raw,k);if(r)return[r.act==='na'?'해당 없음':r.names.join(', ')+(r.day!==k?` (${md(r.day)})`:''),''];
 if(!occurs(t,k))return['',''];const e=eff(t,k);if(!e)return['휴무','pre'];if(e!==k&&e>=TODAY)return[`${md(e)} 예정`,'pre'];if(e<S.start)return['-','pre'];if(e<TODAY)return[overdue().some(i=>i.t.id===raw.id&&i.due===k)?'밀림':'미실시','miss'];return e===TODAY?['오늘','nowk']:['','']};
const weekTasks=(d,ws)=>S.cfg.tasks.filter(raw=>ws.some(w=>{const k=plus(w,d-1),t=def(raw,k);return t.b==='w'&&t.days?.includes(d)&&alive(raw,k)}));
const month=m=>{const ws=weeksOf(plus(m,2).slice(0,7)),a=ws[0],z=plus(ws.at(-1),6);if(!ready('w',a,z))return waitMsg();
 return`<div class="scroll"><table><thead><tr><th>요일</th><th>청소 업무</th>${ws.map(w=>`<th>${md(w)}~${md(plus(w,4))}</th>`).join('')}</tr></thead><tbody>${[1,2,3,4,5].map(d=>{const ts=weekTasks(d,ws);return ts.map((t,j)=>`<tr class="${j?'':'top'}">${j?'':`<th class="d" rowspan="${ts.length}">${DN[d]}</th>`}<th class="n">${esc(def(t,plus(ws.at(-1),d-1)).t)}</th>${ws.map(w=>{const[x,c]=cell(t,plus(w,d-1));return`<td class="${c}">${esc(x)}</td>`}).join('')}</tr>`).join('')}).join('')}</tbody></table></div>`};
const offList=()=>{const y=+TODAY.slice(0,4),r=[...S.cfg.off];for(const a of[y,y+1])for(const[k,n]of redDays(a))if(dow(k)%6&&!r.some(o=>o[0]===k))r.push([k,n,false,'','red']);return r.filter(o=>o[0]>=TODAY).sort((a,b)=>a[0]<b[0]?-1:1).slice(0,20)};
const setup=()=>`<div class="set"><section><h2>직원 명단</h2><p>체크할 때 고르는 이름입니다. 빼도 지난 기록은 남습니다.</p><ul>${S.cfg.staff.map((n,i)=>`<li>${esc(n)}<button class="btn quiet" data-a="sdel" data-i="${i}">빼기</button></li>`).join('')}</ul><form data-f="staff"><input type="text" id="sname" maxlength="8" placeholder="이름" aria-label="직원 이름" autocomplete="off"><button class="btn main">추가</button></form>
<h2>엑셀로 받기</h2><p>고른 달의 일일 기록과 주간 청소 표를 받습니다.</p><form data-f="xlsx"><input type="month" id="xm" value="${xm}" max="${TODAY.slice(0,7)}" aria-label="받을 달"><button class="btn main">받기</button></form>
<h2>화면 켜짐 유지</h2><p class="gap" id="wl">${wlText()}</p></section>
<section><h2>휴무일</h2><p>주말과 빨간날은 자동으로 휴무입니다. 임시공휴일과 매장 휴무만 직접 넣어 주세요. 휴무일의 주간 청소는 같은 주 다른 날로 나뉩니다.</p><ul>${offList().map(o=>`<li>${o[0].slice(0,4)!==TODAY.slice(0,4)?o[0].slice(0,4)+'년 ':''}${md(o[0])} ${DN[dow(o[0])]}요일, ${esc(o[1])}${o[2]?' (영업)':''}<button class="btn quiet" data-a="${o[2]||o[4]!=='red'?'odel':'oopen'}" data-i="${o[0]}">${o[2]?'휴무로':o[4]==='red'?'영업함':'빼기'}</button></li>`).join('')}</ul><form data-f="off"><input type="date" id="odate" min="${TODAY}" aria-label="휴무 날짜"><input type="text" id="oname" maxlength="12" placeholder="이유" aria-label="휴무 이유" autocomplete="off"><button class="btn main">추가</button></form>
<h2>비밀번호 바꾸기</h2><p>매장 비밀번호를 바꾸면 다른 기기는 새 비밀번호로 다시 등록해야 합니다.</p><div class="acts gap"><button class="btn" data-a="pw" data-i="store">매장 비밀번호</button><button class="btn" data-a="pw" data-i="manager">매니저 비밀번호</button></div></section></div>`;

const toast=(m,...acts)=>{const e=$('toast');e.textContent='';const s=document.createElement('span');s.textContent=m;e.append(s);acts.forEach(([n,f])=>{const b=document.createElement('button');b.textContent=n;b.onclick=()=>{e.hidden=true;f()};e.append(b)});e.hidden=false;clearTimeout(tt);tt=setTimeout(()=>e.hidden=true,acts.length?7000:4000)};
const uuid=()=>crypto.randomUUID?crypto.randomUUID():'10000000-1000-4000-8000-100000000000'.replace(/[018]/g,c=>(+c^crypto.getRandomValues(new Uint8Array(1))[0]&15>>+c/4).toString(16));
const put=(t,due,act,names,d)=>{const e={id:uuid(),k:t.id,t:t.t,due,day:d||TODAY,kind:kindOf(t),act,names,at:nowMs(),src:'app'};addEv(e);S.out.push(e);keep();redraw();sync();return e};
const mark=(t,due,names,act='done',d)=>{const old=rec(t,due);put(t,due,act,names,d);
 const a=[['되돌리기',()=>old?put(t,due,old.act,old.names,old.day):put(t,due,'undo',[],d)]];if(act==='done'&&!d)a.push(['오늘은 해당 없음',()=>mark(t,due,names,'na')]);
 toast(act==='na'?`${t.t}: 해당 없음으로 기록했습니다`:`${names.join(', ')} 기록했습니다`,...a)};
const open=()=>{if(!$('dlg').open)$('dlg').showModal()},shut=()=>{if($('dlg').open)$('dlg').close()};
const task=i=>S.cfg.tasks.find(t=>t.id===i);

/* 매니저 확인 */
let after=null;
const needMgr=(f,why)=>{if(isMgr())return f();after=f;$('dlg').innerHTML=`<form class="dlg" data-f="mgr"><h2>매니저 비밀번호</h2><p>${esc(why||'매니저만 바꿀 수 있습니다.')}</p><input type="password" id="mp" autocomplete="off" aria-label="매니저 비밀번호"><p class="err" id="me"></p><div class="acts"><span class="sp"></span><button type="button" class="btn quiet" data-a="x">닫기</button><button class="btn main">확인</button></div></form>`;open();$('mp').focus()};

/* 이름 고르기 */
const picker=()=>{const{t,due,r,multi,sel,chg}=pick,past=pick.past;
 $('dlg').innerHTML=`<div class="dlg"><h2>${esc(t.t)}</h2><p>${r&&!chg?(r.act==='na'?`해당 없음 (${esc(r.names.join(', '))})`:`${esc(r.names.join(', '))} 완료`)+`, ${md(r.day)} ${r.src==='paper'?'종이 기록':timeOf(r.at)}${r.mgr?', 매니저가 수정':''}`:t.two?'2인 1조 업무입니다. 두 명을 골라 주세요.':multi?'함께 한 사람을 모두 골라 주세요.':'누가 하셨나요?'}</p>`+
 (r&&!chg?`<div class="acts"><button class="btn main" data-a="chg">이름 바꾸기</button>${r.act==='na'?'':'<button class="btn" data-a="na">해당 없음으로</button>'}<button class="btn del" data-a="unchk">체크 취소</button><span class="sp"></span><button class="btn quiet" data-a="x">닫기</button></div>`:
 `${past?`<div class="f"><label for="pd">실제로 한 날</label><input type="date" id="pd" value="${pick.d}" max="${TODAY}"></div>`:''}<div class="names">${S.cfg.staff.map(n=>`<button data-a="name" data-i="${esc(n)}" aria-pressed="${sel.includes(n)}">${esc(n)}</button>`).join('')}</div><div class="acts">${t.two?'':`<button class="btn quiet" data-a="multi" aria-pressed="${multi}">여러 명이 함께</button>`}<button class="btn quiet" data-a="nam" aria-pressed="${!!pick.na}">오늘은 해당 없음</button><span class="sp"></span>${multi&&!pick.na?`<button class="btn main" data-a="ok" ${sel.length<(t.two?2:1)?'disabled':''}>완료</button>`:''}<button class="btn quiet" data-a="x">닫기</button></div>${pick.na?'<p>확인한 사람의 이름을 눌러 주세요.</p>':''}`)+'</div>';open()};
const doneBy=names=>{const p=pick;let d;if(p.past){d=$('pd')?.value||p.d;if(d>TODAY)d=TODAY}shut();mark(p.t,p.due,names,p.na?'na':'done',d&&d!==TODAY?d:undefined)};
/* 마감 전 요약 */
const summary=()=>{const g=['open','lunch','close','etc'].map(k=>[TAB[k],items(k,TODAY).filter(i=>!i.r&&i.t.id!==pick.t.id)]);g.push(['주간 청소',[...overdue(),...items('week',TODAY)].filter(i=>!i.r)]);const n=g.reduce((a,x)=>a+x[1].length,0);if(!n)return go();
 $('dlg').innerHTML=`<div class="dlg"><h2>아직 체크하지 않은 업무가 ${n}개 있습니다</h2><div class="miss">${g.filter(x=>x[1].length).map(x=>`<h3>${x[0]} ${x[1].length}개</h3><ul>${x[1].map(i=>`<li>${esc(i.t.t)}</li>`).join('')}</ul>`).join('')}</div><div class="acts"><button class="btn main" data-a="x">돌아가서 확인</button><span class="sp"></span><button class="btn" data-a="go">이대로 마감</button></div></div>`;open()};
const go=()=>{const p=pick;if(who&&!p.t.two&&!p.past&&!p.r){whoT=Date.now();shut();return mark(p.t,p.due,[who])}if(who&&p.t.two)p.sel=[who];picker()};

const form=()=>{const w=F.b==='w',m=isMgr();$('dlg').innerHTML=`<form class="dlg" data-f="task"><h2>${F.id?'업무 수정':'업무 추가'}</h2>
<div class="f"><label for="ft">업무</label><input type="text" id="ft" maxlength="60" value="${esc(F.t)}" autocomplete="off"></div>
<div class="f"><label for="fn">설명 (선택)</label><input type="text" id="fn" maxlength="160" value="${esc(F.n)}" autocomplete="off"></div>`+(m?`
<div class="two"><div class="f"><label for="fb">넣을 곳</label><select id="fb">${['open','lunch','close'].map(k=>BL[k].filter(b=>b[0]!=='c3').map(b=>`<option value="${b[0]}" ${F.b===b[0]?'selected':''}>${TAB[k]} ${b[1]}</option>`).join('')).join('')}<option value="e1" ${F.b==='e1'?'selected':''}>기타</option><option value="w" ${w?'selected':''}>주간</option></select></div>
<div class="f"><span>인원</span><button type="button" class="btn quiet" data-a="ftog" data-i="two" aria-pressed="${!!F.two}">두 명 필수</button></div></div>
<div class="f"><span>반복</span><div class="days">${w?'':`<button type="button" class="btn quiet" data-a="frep" data-i="once" aria-pressed="${!!F.once}">하루만</button><button type="button" class="btn quiet" data-a="frep" data-i="all" aria-pressed="${!F.once&&!F.days}">매일</button>`}${[1,2,3,4,5].map(d=>`<button type="button" class="btn quiet" data-a="fday" data-i="${d}" aria-pressed="${!!F.days?.includes(d)}">${DN[d]}</button>`).join('')}</div></div>
${F.days?`<div class="days"><button type="button" class="btn quiet" data-a="ftog" data-i="monthly" aria-pressed="${!!F.monthly}">매월 첫 주에만</button>${w?`<button type="button" class="btn quiet" data-a="ftog" data-i="spread" aria-pressed="${!!F.spread}">휴무면 같은 주 다른 날에</button>`:''}<button type="button" class="btn quiet" data-a="ftog" data-i="pull" aria-pressed="${!!F.pull}">휴무면 전 영업일에</button></div>`:''}`:'<p>하루짜리 업무로 추가됩니다. 못 끝내면 다음 날로 넘어갑니다. 반복 업무는 매니저 모드에서 추가합니다.</p>')+`
<p class="err" id="fe"></p><div class="acts">${F.id?'<button type="button" class="btn del" data-a="tdel">삭제</button>':''}<span class="sp"></span><button type="button" class="btn quiet" data-a="x">닫기</button><button class="btn main">저장</button></div></form>`;open()};
const grab=()=>{F.t=$('ft').value;F.n=$('fn').value;if($('fb'))F.b=$('fb').value};
const FIELDS=['b','role','t','n','warn','days','once','monthly','pull','spread','two','sort'];
/* 내용이 바뀌면 from 날짜부터만 적용하고, 그 전 내용은 hist 에 남겨 지난 기록이 바뀌지 않게 합니다 */
const since=(raw,from,patch)=>{const pick=o=>Object.fromEntries(FIELDS.map(f=>[f,o[f]??null])),seg=[...(raw.hist||[]).map(h=>({until:h.until,v:pick({...raw,...h.v})})),{until:'9999-12-31',v:pick(raw)}],i=seg.findIndex(s=>s.until>=from);
 if(from>(raw.created||'')&&(!i||seg[i-1].until<plus(from,-1)))seg.splice(i,0,{until:plus(from,-1),v:{...seg[i].v}});
 seg.forEach(s=>{if(s.until>=from)Object.assign(s.v,patch)});
 const keepS=seg.filter((s,j)=>!seg[j+1]||JSON.stringify(s.v)!==JSON.stringify(seg[j+1].v)),last=keepS.pop();return{...raw,...last.v,hist:keepS}};
const commit=(old,neu)=>since(old,TODAY,Object.fromEntries(FIELDS.filter(f=>JSON.stringify(old[f]??null)!==JSON.stringify(neu[f]??null)).map(f=>[f,neu[f]??null])));

/* ---------- 끌어서 옮기기 (편집 상태에서만) ---------- */
const local=x=>{S.cfg.tasks=S.cfg.tasks.map(t=>t.id===x.id?x:t).sort((a,b)=>a.sort-b.sort||(a.id<b.id?-1:1));PL={};redraw()};
/* ref 업무의 바로 앞이나 뒤에 오도록 하는 순서 값 */
const sortBy=(raw,ref,after)=>{const L=S.cfg.tasks.filter(t=>t.id!==raw.id),i=L.findIndex(t=>t.id===ref);if(i<0)return raw.sort;const p=L[after?i:i-1],q=L[after?i+1:i];return p&&q?(+p.sort+ +q.sort)/2:p?+p.sort+10:+q.sort-10};
const beside=(ids,id,ref,after)=>ids.includes(id)&&ids.indexOf(id)===ids.indexOf(ref)+(after?1:-1);
const store=async(raw,x,msg)=>{local(x);if(await save('tasks',[x]))toast(msg,['되돌리기',async()=>{local(raw);await save('tasks',[raw])}]);else local(raw)};
/* 일일 탭: 시간대(b)와 순서를 바꿉니다. 맡는 사람 구분(role)은 놓은 자리의 옆 업무를 따라갑니다 */
const moveIn=async(id,b,ref,after)=>{
 const raw=task(id);if(!raw)return;const t=def(raw,day),n=ref&&def(task(ref),day),role=n?n.role||'':t.b===b?t.role||'':'';
 if(!ref&&t.b===b)return;if(t.b===b&&role===(t.role||'')&&beside(items(tab,day).filter(i=>i.t.b===b).map(i=>i.t.id),id,ref,after))return;
 const x=since(raw,TODAY,{b,role,sort:ref?sortBy(raw,ref,after):raw.sort});
 await store(raw,x,t.b!==b?`${blockOf(b)[1][1]}로 옮겼습니다`:role!==(t.role||'')&&role?`${role} 업무로 옮겼습니다`:'순서를 바꿨습니다')};
const moveTo=async(id,due,k,ref,after)=>{
 const raw=task(id);if(!raw)return;const t=def(raw,due),cur=eff(t,due),temp=cur!==due;let x={...raw},msg='순서를 바꿨습니다',later=false;
 if(closed(k))return toast('휴무일로는 옮길 수 없습니다');
 if(k!==cur){const done=rec(raw,due);
  if(temp){if(done)return toast('이미 끝낸 청소라 옮기지 않았습니다');if(k<TODAY)return toast('지난 날로는 옮길 수 없습니다');
   x.move={...Object.fromEntries(Object.entries(raw.move||{}).filter(([d])=>d>plus(TODAY,-60))),[due]:k};msg=`${md(due)} 휴무분을 이번만 ${md(k)} ${DN[dow(k)]}요일에 합니다`}
  else{const a=dow(due),b=dow(k);if(!t.days)return;if(t.days.includes(b))return toast(`${DN[b]}요일에 이미 있는 청소입니다`);
   later=!!done||k<TODAY;x=since(raw,later?plus(mon(k),7):due<k?due:k,{days:t.days.map(d=>d===a?b:d).sort()});
   msg=`${later?(done?'이번 주는 이미 끝내서 ':'지난 요일이라 ')+'다음 주부터 ':''}${t.monthly?'매월 첫':'매주'} ${DN[b]}요일에 합니다`}}
 else if(temp)return;
 if(!temp&&!later){if(k===cur&&(!ref||beside(items('week',k).filter(i=>i.due===k).map(i=>i.t.id),id,ref,after)))return;if(ref)x=since(x,k===cur||k<due?k:due,{sort:sortBy(raw,ref,after)})}
 await store(raw,x,msg)};
let G=null,dropAt=0;
const dragEnd=()=>{if(!G)return;clearTimeout(G.t);cancelAnimationFrame(G.f);G.ghost?.remove();G.line?.remove();G.el.classList.remove('lift');document.querySelectorAll('#list .to').forEach(e=>e.classList.remove('to'));const g=G;G=null;return g};
const dragOn=()=>{if(!G||!G.el.isConnected)return dragEnd();clearTimeout(G.t);const r=G.el.getBoundingClientRect(),c=G.ghost=G.el.cloneNode(true);c.classList.add('ghost');c.style.width=r.width+'px';c.style.left=r.left+'px';c.style.top=r.top+'px';$('list').append(c);G.el.classList.add('lift');G.line=document.createElement('div');G.line.className='drop';G.line.hidden=true;$('list').append(G.line);G.on=true;G.sx=G.px;G.sy=G.py;
 const loop=()=>{if(!G?.on)return;const l=$('list'),b=l.getBoundingClientRect(),v=G.py<b.top+70?-9:G.py>b.bottom-70?9:0;if(v){l.scrollTop+=v;dragAt()}G.f=requestAnimationFrame(loop)};dragAt();loop()};
const dragAt=()=>{G.ghost.style.transform=`translate(${G.px-G.sx}px,${G.py-G.sy}px)`;const wk=tab==='week',s=document.elementFromPoint(G.px,G.py)?.closest(wk?'.week section':'#list [data-b]');
 document.querySelectorAll('#list .to').forEach(e=>e!==s&&e.classList.remove('to'));G.k=G.ref=null;G.line.hidden=true;if(!s||s.classList.contains('off'))return;
 s.classList.add('to');G.k=wk?s.dataset.k:s.dataset.b;
 /* 가장 가까운 업무를 찾아 그 앞이나 뒤에 놓습니다. 두 줄 배치면 왼쪽/오른쪽, 한 줄이면 위/아래 */
 let n=null,far=1e9;for(const e of s.querySelectorAll('.row[data-mv]')){if(e===G.el||(wk&&e.dataset.due!==G.k))continue;const r=e.getBoundingClientRect(),d=Math.hypot(Math.max(r.left-G.px,0,G.px-r.right),Math.max(r.top-G.py,0,G.py-r.bottom));if(d<far){far=d;n=[e,r]}}
 if(!n)return;const[e,r]=n,two=!wk&&getComputedStyle(e.parentElement).gridTemplateColumns.split(' ').length>1;
 G.ref=e.dataset.i;G.after=two?G.py>r.bottom||(G.py>=r.top&&G.px>r.left+r.width/2):G.py>r.top+r.height/2;
 const l=$('list').getBoundingClientRect(),b=two?[G.after?r.right-4:r.left,r.top,4,r.height]:[r.left,(G.after?r.bottom:r.top)-2,r.width,4],top=Math.max(b[1],l.top),h=Math.min(b[1]+b[3],l.bottom)-top;
 if(h>0){G.line.hidden=false;G.line.style.cssText=`left:${b[0]}px;top:${top}px;width:${b[2]}px;height:${h}px`}};
document.addEventListener('pointerdown',e=>{touch=Date.now();if(G||!edit||(tab==='week'&&view!=='week')||e.button||!e.isPrimary)return;const el=e.target.closest('.row[data-mv]');if(!el)return;
 const free=e.pointerType==='mouse'||!!e.target.closest('.grip');G={el,id:el.dataset.i,due:el.dataset.due,pid:e.pointerId,x:e.clientX,y:e.clientY,px:e.clientX,py:e.clientY,free};if(!free)G.t=setTimeout(dragOn,300);else e.preventDefault()});
document.addEventListener('pointermove',e=>{if(!G||e.pointerId!==G.pid)return;touch=Date.now();G.px=e.clientX;G.py=e.clientY;if(G.on)return dragAt();if(Math.hypot(G.px-G.x,G.py-G.y)>8)G.free?dragOn():dragEnd()});
document.addEventListener('pointerup',e=>{if(!G||e.pointerId!==G.pid)return;const g=dragEnd();if(g?.on)dropAt=Date.now();if(g.on&&g.k)tab==='week'?moveTo(g.id,g.due,g.k,g.ref,g.after):moveIn(g.id,g.k,g.ref,g.after);else if(g.on)redraw()});
document.addEventListener('pointercancel',()=>dragEnd());
document.addEventListener('keydown',e=>{if(e.key==='Escape')dragEnd()});
document.addEventListener('touchmove',e=>{if(G?.on)e.preventDefault()},{passive:false});
document.addEventListener('contextmenu',e=>{if(G)e.preventDefault()});
/* 휴무일에 편집하면 다음 영업일 목록을 보여 줍니다 */
const editDay=()=>{if(edit&&tab!=='week')for(let g=0;closed(day)&&g<20;g++)day=plus(day,1)};

const A={
tab:i=>{if((tab==='week'&&i!=='week')||(i!=='week'&&closed(day)))day=TODAY;tab=i;if(edit){if(i==='week')view='week';editDay()}draw();$('list').scrollTop=0;jump()},
mv:i=>{const n=+i;if(tab==='week')day=view==='week'?plus(day,7*n):plus(mon(day),n>0?35:-28);else{let g=0;do day=plus(day,n);while(closed(day)&&++g<20)}if(tab==='week'?view!=='week'||mon(day)<mon(TODAY):day<TODAY)edit=false;draw()},
today:()=>{day=TODAY;editDay();draw();jump()},view:()=>{view=view==='week'?'month':'week';edit=false;draw()},only:()=>{only=!only;draw()},
mode:()=>{if(edit){edit=false;return draw()}needMgr(()=>{edit=true;view='week';if(day<TODAY)day=TODAY;editDay();shut();draw()},'업무 편집은 매니저만 할 수 있습니다.')},
mgroff:()=>{mgr=0;edit=false;draw();rpc('chk_manager',{p_token:S.token,p_pass:null})},
who:i=>{who=who===i?null:i;whoT=Date.now();redraw()},
chk:(i,el)=>{const raw=task(i),due=el.dataset.due,t=def(raw,due),r=rec(raw,due),k=kindOf(t);
 if(k==='w'?!r&&mon(due)>mon(TODAY)&&!dues(TODAY).includes(due):day>TODAY)return toast('아직 오지 않은 날입니다');
 const on=k==='w'?eff(t,due)||due:due,od=k==='w'&&!r&&overdue().some(x=>x.t.id===i&&x.due===due);
 const past=r?r.day!==TODAY:k==='w'?on<TODAY&&!od:k==='o'?day<TODAY:day<TODAY;
 const run=()=>{pick={t,due,r,multi:!!t.two,sel:[],past,d:r?r.day:k==='w'?on:day};if(t.last&&!r&&!past)return summary();if(r)return picker();go()};
 past?needMgr(run,'지난 날짜 기록은 매니저만 고칠 수 있습니다.'):run()},
go:()=>go(),
name:i=>{if(!pick.multi||pick.na)return doneBy([i]);const s=pick.sel;s.includes(i)?s.splice(s.indexOf(i),1):s.push(i);keepD();picker()},
multi:()=>{pick.multi=!pick.multi;pick.na=false;pick.sel=[];keepD();picker()},nam:()=>{pick.na=!pick.na;keepD();picker()},ok:()=>doneBy(pick.sel),
chg:()=>{pick.chg=true;if(pick.r.names.length>1){pick.multi=true;pick.sel=pick.r.names.filter(n=>S.cfg.staff.includes(n))}picker()},
na:()=>{const{t,due,r,past}=pick;shut();mark(t,due,r.names,'na',past?r.day:undefined)},
unchk:()=>{const{t,due,r,past}=pick;shut();put(t,due,'undo',[],past?r.day:undefined);toast('체크를 취소했습니다',['되돌리기',()=>put(t,due,r.act,r.names,past?r.day:undefined)])},
x:()=>shut(),
new:(i,el)=>{const dd=el.dataset.d;F={t:'',n:'',b:i,days:dd?[+dd]:null,once:i==='e1'?(day>TODAY?day:TODAY):null,pull:false,spread:!!dd};form()},edit:i=>{F={...task(i)};form()},
ftog:i=>{grab();F[i]=!F[i];if(F[i]&&i==='pull')F.spread=false;if(F[i]&&i==='spread')F.pull=false;form()},frep:i=>{grab();F.days=null;F.monthly=false;F.once=i==='once'?(day>TODAY?day:TODAY):null;form()},
fday:i=>{grab();F.once=null;const s=new Set(F.days||[]);s.has(+i)?s.delete(+i):s.add(+i);F.days=s.size?[...s].sort():null;if(!F.days)F.monthly=false;form()},
tdel:async()=>{const t=task(F.id);shut();if(await save('tasks',[{...t,ended:TODAY}]))toast('오늘부터 목록에서 뺐습니다. 지난 기록은 남습니다.',['되돌리기',()=>{const{ended,...x}=t;save('tasks',[x])}])},
sdel:i=>needMgr(async()=>{shut();const n=S.cfg.staff[+i];if(who===n)who=null;if(await save('staff',S.cfg.staff.filter(x=>x!==n)))toast(`${n} 이름을 뺐습니다`)}),
odel:i=>needMgr(async()=>{shut();const o=S.cfg.off.find(o=>o[0]===i);if(await save('off_del',{day:i}))toast(o?.[2]?'다시 휴무로 바꿨습니다':'휴무일을 뺐습니다')}),
oopen:i=>needMgr(async()=>{shut();if(await save('off',{day:i,name:redDays(+i.slice(0,4)).get(i),open:true}))toast(`${md(i)}은 영업일로 바꿨습니다`)}),
pw:i=>needMgr(()=>{$('dlg').innerHTML=`<form class="dlg" data-f="pw" data-k="${i}"><h2>${i==='store'?'매장':'매니저'} 비밀번호 바꾸기</h2><p>${i==='store'?'6자':'4자'} 이상으로 정해 주세요.</p><input type="password" id="np" autocomplete="off" aria-label="새 비밀번호" placeholder="새 비밀번호"><input type="password" id="np2" autocomplete="off" aria-label="새 비밀번호 확인" placeholder="한 번 더"><p class="err" id="pe"></p><div class="acts"><span class="sp"></span><button type="button" class="btn quiet" data-a="x">닫기</button><button class="btn main">바꾸기</button></div></form>`;open();$('np').focus()})};
const keepD=()=>{if($('pd'))pick.d=$('pd').value||pick.d};
const jump=()=>{const c=$('cur');if(c&&day===TODAY)$('list').scrollTop=c.offsetTop-$('list').offsetTop};

const SUB={
join:async f=>{const b=f.querySelector('button');b.disabled=true;const r=await rpc('chk_join',{p_pass:$('jp').value});b.disabled=false;if(!r||r.error){$('je').textContent=MSG[r?.error]||MSG.server;return}S.token=r.token;S.seq=0;S.ver=0;keep();begin()},
mgr:async()=>{const r=await rpc('chk_manager',{p_token:S.token,p_pass:$('mp').value});if(!r||r.error){if($('me'))$('me').textContent=MSG[r?.error]||MSG.server;return}setMgr(r.mgr);const f=after;after=null;draw();f&&f()},
staff:()=>{const n=$('sname').value.trim();if(!n)return;if(S.cfg.staff.includes(n))return toast('이미 있는 이름입니다');needMgr(async()=>{shut();if(await save('staff',[...S.cfg.staff,n])){draw();toast(`${n} 이름을 넣었습니다`)}})},
off:()=>{const k=$('odate').value,n=$('oname').value.trim();if(!k)return toast('날짜를 골라 주세요');needMgr(async()=>{shut();if(await save('off',{day:k,name:n})){draw();toast('휴무일을 넣었습니다')}})},
task:async()=>{grab();const f=F;f.t=f.t.trim();f.n=(f.n||'').trim();if(!f.t){$('fe').textContent='업무 이름을 적어 주세요';return}
 if(f.b==='w'){f.once=null;if(!f.days)f.days=[dow(day)%6?dow(day):1]}if(!f.days){f.monthly=false;if(!f.once)f.pull=false}
 const old=f.id&&task(f.id);let x;const l=S.cfg.tasks.filter(t=>t.b===f.b&&t.id!==f.id&&!t.ended).at(-1);if(old){const go=old.b!==f.b;x=commit(old,{...old,...f,...(go?{role:l?.role||'',sort:l?sortBy(old,l.id,true):old.sort}:{})})}else{x={...f,id:'n'+uuid().slice(0,13),created:TODAY,role:l?.role||'',sort:(S.cfg.tasks.at(-1)?.sort||0)+10}}
 const r=await save('tasks',[x]);if(r){shut();draw();toast('저장했습니다')}},
pw:async f=>{const a=$('np').value;if(a!==$('np2').value){$('pe').textContent='두 비밀번호가 다릅니다';return}const r=await rpc('chk_save',{p_token:S.token,p_kind:'pass_'+f.dataset.k,p_row:{new:a}});if(!r||r.error){$('pe').textContent=MSG[r?.error]||MSG.server;return}shut();toast('비밀번호를 바꿨습니다')},
xlsx:async f=>{const b=f.querySelector('button');xm=$('xm').value||xm;b.disabled=true;await excel(xm);b.disabled=false}};

/* ---------- 엑셀 ---------- */
const excel=async mo=>{toast('기록을 모으는 중입니다');await sync();const ws=weeksOf(mo),a=ws[0]<mo+'-01'?ws[0]:mo+'-01',z=plus(ws.at(-1),6);
 for(const k of['d','w','o']){const e=await pullRange(k,k==='w'?a:mo+'-01',k==='w'?z:mo+'-31'.replace('31',P(new Date(Date.UTC(+mo.slice(0,4),+mo.slice(5),0)).getUTCDate())));if(e)return toast(MSG[e]||MSG.server)}
 const A1=[['날짜','요일','구분','시간','업무','결과','이름','시각']],last=P(new Date(Date.UTC(+mo.slice(0,4),+mo.slice(5),0)).getUTCDate());
 for(let k=mo+'-01';k<=mo+'-'+last&&k<=TODAY;k=plus(k,1)){if(k<S.start||closed(k))continue;for(const tb of['open','lunch','close','etc'])for(const i of items(tb,k)){const r=i.r;A1.push([k,DN[dow(k)],TAB[tb],blockOf(i.t.b)[1][1],i.t.t,r?r.act==='na'?'해당 없음':'완료':k===TODAY?'':'미실시',r?r.names.join(', '):'',r?dayOf(r.at)===r.day?timeOf(r.at):`${md(dayOf(r.at))} 입력`:''])}}
 const A2=[['요일','청소 업무',...ws.map(w=>`${md(w)}~${md(plus(w,4))}`)]];for(const d of[1,2,3,4,5])for(const t of weekTasks(d,ws))A2.push([DN[d],def(t,plus(ws.at(-1),d-1)).t,...ws.map(w=>cell(t,plus(w,d-1))[0])]);
 const u=URL.createObjectURL(xlsxBlob([{name:'일일 기록',rows:A1},{name:'주간 청소',rows:A2}])),l=document.createElement('a');l.href=u;l.download=`체크리스트_${mo}.xlsx`;document.body.append(l);l.click();l.remove();setTimeout(()=>URL.revokeObjectURL(u),6e4);toast('엑셀 파일을 받았습니다')};

/* ---------- 화면 켜짐 유지 ---------- */
let wl=null,wlBad='';
const wlText=()=>!('wakeLock' in navigator)?'이 브라우저는 지원하지 않습니다. 태블릿의 개발자 옵션에서 켜 주세요.':wl?'작동 중입니다. 이 앱을 띄워 둔 동안 화면이 꺼지지 않습니다.':'지금은 꺼져 있습니다. 화면을 한 번 누르면 다시 켜집니다.'+(wlBad?' 절전 모드나 배터리 부족이면 태블릿이 막을 수 있습니다.':'');
const lock=async()=>{if(wl||!navigator.wakeLock||document.visibilityState!=='visible')return;try{const w=await navigator.wakeLock.request('screen');wl=w;wlBad='';w.addEventListener('release',()=>{if(wl===w)wl=null;if($('wl'))$('wl').textContent=wlText()})}catch(e){wlBad='x'}if($('wl'))$('wl').textContent=wlText()};

/* ---------- 시간 흐름 ---------- */
const tick=()=>{const k=dayOf(nowMs());if(k!==TODAY){dragEnd();TODAY=k;day=k;who=null;edit=false;tab='open';HAVE.clear();shut();keep();if(started){draw();$('list').scrollTop=0;toast(`${md(k)} 체크리스트로 바뀌었습니다`)}}};
let min=-1;
const every=()=>{tick();if(!started||!S.token)return;const c=$('clock');if(c)c.textContent=timeOf(nowMs());
 if(who&&Date.now()-whoT>18e4){who=null;redraw()}
 if(mgr&&!isMgr()){mgr=0;edit=false;redraw()}
 if(Date.now()-touch>3e5&&!$('dlg').open&&(day!==TODAY||edit)){day=TODAY;edit=false;draw();jump()}
 const m=now();if(m!==min){min=m;if(!edit)redraw();lock()}};

/* ---------- 시작 ---------- */
const join=msg=>{started=false;document.body.className='solo';$('main').hidden=true;$('nav').innerHTML='';$('nav').hidden=true;let j=$('join');if(!j){j=document.createElement('div');j.id='join';j.className='join';document.body.append(j)}
 j.innerHTML=`<form data-f="join"><h1>카페 체크리스트</h1><p>이 기기를 처음 쓸 때 한 번만 매장 비밀번호를 입력합니다.</p><input type="password" id="jp" aria-label="매장 비밀번호" placeholder="매장 비밀번호" autocomplete="off"><p class="err" id="je"></p><button class="btn main">시작하기</button></form>`;$('je').textContent=msg||''};
const begin=()=>{$('join')?.remove();document.body.className='';$('main').hidden=false;$('nav').hidden=false;started=true;tab=autoTab();day=TODAY;draw();jump();lock();sync().then(()=>{if(started&&tab===autoTab()){redraw();jump()}})};
document.addEventListener('click',e=>{touch=Date.now();lock();const b=e.target.closest('[data-a]');if(b?.dataset.mv!==undefined&&Date.now()-dropAt<300)return;if(b&&!b.disabled)A[b.dataset.a]?.(b.dataset.i,b);else if(e.target===$('dlg'))shut()});
document.addEventListener('input',()=>touch=Date.now());
document.addEventListener('scroll',()=>touch=Date.now(),true);
document.addEventListener('change',e=>{if(e.target.id==='fb'){grab();if(F.b==='w'){F.once=null;F.days??=[dow(day)%6?dow(day):1];F.spread=true;F.pull=false}else F.spread=false;form()}});
document.addEventListener('submit',e=>{e.preventDefault();SUB[e.target.dataset.f]?.(e.target)});
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'){every();lock();sync()}});
addEventListener('online',sync);addEventListener('offline',()=>{net=false;if(started)drawNav()});
setInterval(every,5000);setInterval(()=>{if(started&&document.visibilityState==='visible')sync()},30000);
if('serviceWorker' in navigator)navigator.serviceWorker.register('sw.js').catch(()=>{});
if(!C.url||!C.anonKey)join('config.js에 Supabase 주소가 없습니다');else S.token?begin():join();
}
