const V="hexgame-v10",FILES=["./","./index.html","./app.html","./board.html","./board-install.html","./hexnet.js","./peerjs.min.js","./manifest.webmanifest","./board.webmanifest","./icon-192.png","./icon-512.png","./icon-512-maskable.png","./board-icon-192.png","./board-icon-512.png","./board-icon-512-maskable.png"];
self.addEventListener("install",e=>{e.waitUntil(caches.open(V).then(c=>c.addAll(FILES)).then(()=>self.skipWaiting()))});
self.addEventListener("activate",e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==V).map(x=>caches.delete(x)))).then(()=>self.clients.claim()))});
self.addEventListener("fetch",e=>{if(e.request.method!=="GET")return;
 const u=new URL(e.request.url);
 if(u.origin!==location.origin&&!/^fonts\.(googleapis|gstatic)\.com$/.test(u.hostname))return;
 e.respondWith(caches.match(e.request,{ignoreSearch:true}).then(r=>{
  const net=fetch(e.request).then(res=>{if(res&&(res.ok||res.type==="opaque")){const cp=res.clone();caches.open(V).then(c=>c.put(e.request,cp))}return res}).catch(()=>r);
  return r||net}))});
