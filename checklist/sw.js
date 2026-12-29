/* 인터넷이 끊겨도 앱이 열리게 파일을 보관합니다. 연결돼 있으면 항상 새 파일을 먼저 씁니다. */
const C='chk-v5',F=['./','app.css','app.js','xlsx.js','holidays.js','../config.js','manifest.webmanifest','icon-192.png','icon-512.png'];
self.addEventListener('install',e=>{self.skipWaiting();e.waitUntil(caches.open(C).then(c=>c.addAll(F.map(u=>new Request(u,{cache:'reload'})))))});
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(n=>n.startsWith('chk-')&&n!==C).map(n=>caches.delete(n)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
 const u=new URL(e.request.url);if(e.request.method!=='GET')return;
 const mine=u.origin===location.origin,font=/^fonts\.(googleapis|gstatic)\.com$/.test(u.host);if(!mine&&!font)return;
 const put=r=>{if(r&&(r.ok||r.type==='opaque')){const k=r.clone();e.waitUntil(caches.open(C).then(c=>c.put(e.request,k)))}return r};
 const old=()=>caches.match(e.request,{ignoreSearch:mine}).then(r=>r||(e.request.mode==='navigate'?caches.match('./'):undefined));
 if(font){e.respondWith(old().then(r=>r||fetch(e.request).then(put)));return}
 e.respondWith(new Promise((ok,no)=>{let done=0;const back=()=>old().then(r=>{if(r&&!done){done=1;ok(r)}return r});
  const t=setTimeout(back,4000);
  fetch(e.request,{cache:'no-cache'}).then(r=>{clearTimeout(t);put(r);if(!done){done=1;ok(r)}},()=>{clearTimeout(t);back().then(r=>{if(!r&&!done)no(new TypeError('offline'))})})}))});
