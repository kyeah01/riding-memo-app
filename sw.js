// 승마 일지 — 오프라인에서도 열리도록 앱 파일을 저장해 둡니다.
const VERSION = "riding-pinto-editor-v10";
const SHELL = ["./", "./index.html", "./file-sync.js", "./body-shapes.js", "./manifest.webmanifest", "./icons/icon-192.png", "./icons/icon-512.png", "./icons/maskable-512.png", "./icons/apple-touch-icon.png", "./assets/short-atlas.webp", "./assets/medium-atlas.webp", "./assets/base.webp", "./assets/pinto-long.webp", "./assets/pinto-short.webp", "./assets/pinto-medium.webp", "./assets/blaze.webp", "./assets/coat0.webp", "./assets/coat1.webp", "./assets/coat2.webp", "./assets/coat3.webp", "./assets/coat4.webp", "./assets/coat5.webp", "./assets/coat6.webp", "./assets/coat7.webp", "./assets/mane0.webp", "./assets/mane1.webp", "./assets/mane2.webp", "./assets/mane3.webp", "./assets/mane4.webp", "./assets/mane5.webp", "./assets/snip.webp", "./assets/socks-front.webp", "./assets/socks-rear.webp", "./assets/star.webp", "./assets/stripe.webp"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL.map(path=>new Request(path,{cache:"reload"})))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith("riding-") && k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // 앱 화면: 새 버전을 먼저 받고, 인터넷이 없으면 저장해 둔 것으로
  if (req.mode === "navigate") {
    e.respondWith(fetch(req,{cache:"reload"}).then(r => { if(r.ok){const copy = r.clone(); caches.open(VERSION).then(c => c.put("./index.html", copy));} return r; })
      .catch(() => caches.match("./index.html")));
    return;
  }
  // 글꼴·아이콘 등: 저장해 둔 것을 먼저 쓰고, 없으면 받아서 저장
  if (url.origin === location.origin || url.hostname.endsWith("gstatic.com") || url.hostname.endsWith("googleapis.com")) {
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(r => {
      if (r.ok || r.type === "opaque") { const copy = r.clone(); caches.open(VERSION).then(c => c.put(req, copy)); }
      return r;
    })));
  }
});
