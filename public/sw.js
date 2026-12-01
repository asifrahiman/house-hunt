// House Hunt service worker: makes the app installable and lets it open offline with the last list it saw.
const CACHE = 'house-hunt-v3';
const INBOX = 'house-hunt-share-inbox'; // holds a shared message/photos until the page picks them up
const SHELL = ['/', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png'];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== INBOX).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
// Android "Share → House Hunt" (from WhatsApp etc.): keep the text and photos, then open the app
async function receiveShare(req) {
  const form = await req.formData();
  const inbox = await caches.open(INBOX);
  for (const k of await inbox.keys()) await inbox.delete(k);
  const text = ['title', 'text', 'url'].map((k) => form.get(k)).filter(Boolean).join('\n').trim();
  await inbox.put('/share-inbox/text', new Response(text));
  let i = 0;
  for (const f of form.getAll('photos')) {
    if (!(f instanceof File) || !f.type.startsWith('image/')) continue;
    await inbox.put('/share-inbox/photo-' + i++, new Response(f, { headers: { 'Content-Type': f.type, 'X-Name': encodeURIComponent(f.name || 'photo.jpg') } }));
  }
  return Response.redirect('/?share=1', 303);
}

self.addEventListener('fetch', (e) => {
  const req = e.request, u = new URL(req.url);
  if (req.method === 'POST' && u.origin === location.origin && u.pathname === '/share-target') { e.respondWith(receiveShare(req)); return; }
  if (req.method !== 'GET' || u.origin !== location.origin || u.searchParams.has('since')) return;
  // Photos never change: serve from cache first
  if (u.pathname === '/api/photo') {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => { if (res.ok) { const c = res.clone(); caches.open(CACHE).then((x) => x.put(req, c)); } return res; })));
    return;
  }
  e.respondWith(
    fetch(req).then((res) => { if (res.ok) { const c = res.clone(); caches.open(CACHE).then((x) => x.put(req, c)); } return res; })
      .catch(() => caches.match(req).then((hit) => hit || (req.mode === 'navigate' ? caches.match('/') : Response.error())))
  );
});
