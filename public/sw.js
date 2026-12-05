// Network first, so every open gets the newest version; the cached copy is only for opening offline.
// Also shows the manager's push notifications (clock in / clock out, till reports).
const CACHE = 'sheeta-v2'
const SHELL = ['/', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/apple-touch-icon.png']
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).catch(() => {})); self.skipWaiting() })
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())) })
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url)
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/') || u.pathname.startsWith('/manage/')) return
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const cp = r.clone(); caches.open(CACHE).then(c => c.put(e.request, cp)) }
    return r
  }).catch(() => caches.match(e.request).then(r => r || caches.match('/'))))
})
self.addEventListener('push', e => {
  let d = {}
  try { d = e.data ? e.data.json() : {} } catch (err) { d = { title: 'שיטה', body: e.data ? e.data.text() : '' } }
  e.waitUntil(Promise.all([
    self.registration.showNotification(d.title || 'שיטה', {
      body: d.body || '', icon: '/icons/icon-192.png', badge: '/icons/icon-192.png',
      tag: d.tag || 'sheeta', renotify: true, dir: 'rtl', lang: 'he', data: { url: d.url || '/' },
    }),
    self.clients.matchAll({ type: 'window' }).then(cs => cs.forEach(c => c.postMessage({ t: 'refresh' }))),
  ]))
})
self.addEventListener('notificationclick', e => {
  e.notification.close()
  const url = (e.notification.data && e.notification.data.url) || '/'
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => {
    for (const c of cs) if ('focus' in c) return c.focus().then(w => (w && 'navigate' in w ? w.navigate(url) : w)).catch(() => {})
    return self.clients.openWindow(url)
  }))
})
