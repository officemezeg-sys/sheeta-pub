// Network first, so every open gets the newest version; the cached copy is only for opening offline.
// The API is never cached: money and orders always come fresh from the server.
const CACHE = 'sheeta-manage-v1'
const SHELL = ['/manage/', '/manage/app.js', '/manage/app.css', '/manage/manifest.webmanifest']
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).catch(() => {})); self.skipWaiting() })
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('sheeta-manage') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())) })
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url)
  if (e.request.method !== 'GET' || u.origin !== location.origin || !u.pathname.startsWith('/manage/') || u.pathname.startsWith('/manage/api/')) return
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const cp = r.clone(); caches.open(CACHE).then(c => c.put(e.request, cp)) }
    return r
  }).catch(() => caches.match(e.request).then(r => r || caches.match('/manage/'))))
})
