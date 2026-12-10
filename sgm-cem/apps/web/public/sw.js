/* SGM-CEM Service Worker v2 */
const CACHE_NAME = 'sgm-cem-v3'

const PRECACHE_URLS = [
  '/',
]

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(PRECACHE_URLS)).then(() => self.skipWaiting())
  )
})

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  )
})

self.addEventListener('fetch', event => {
  const { request } = event
  const url = new URL(request.url)

  // Never intercept API calls or cross-origin
  if (url.pathname.startsWith('/api/') || url.origin !== self.location.origin) {
    return
  }

  // Navigation requests: network-first, fallback to cache
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(res => {
          const clone = res.clone()
          caches.open(CACHE_NAME).then(c => c.put(request, clone))
          return res
        })
        .catch(() => caches.match(request).then(cached => cached ?? caches.match('/')))
    )
    return
  }

  // Static assets: cache-first
  if (request.destination === 'script' || request.destination === 'style' || request.destination === 'image' || request.destination === 'font') {
    event.respondWith(
      caches.match(request).then(cached => {
        if (cached) return cached
        return fetch(request).then(res => {
          if (res.ok && res.type !== 'opaque') {
            const clone = res.clone()
            caches.open(CACHE_NAME).then(c => c.put(request, clone))
          }
          return res
        })
      })
    )
  }
})

/* ── WEB PUSH — notifications dans la barre système ─────────────────── */
self.addEventListener('push', event => {
  let payload = { title: 'SGM-CEM', body: 'Nouvelle notification' }
  try { payload = { ...payload, ...event.data.json() } } catch { /* payload texte ou vide */ }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      data: payload.data ?? {},
      ...(payload.data?.tag ? { tag: payload.data.tag, renotify: true } : {}),
    })
  )
})

/* Clic sur la notification système : ouvrir l’élément quand une cible existe. */
const NOTIFICATION_VIEWS = new Set([
  'contributions', 'mes-contributions', 'validations', 'litiges',
  'transfer-validations', 'collecteurs', 'collectes-publiques', 'rubriques',
])
self.addEventListener('notificationclick', event => {
  event.notification.close()
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async list => {
      const data = event.notification.data ?? {}
      let { targetView, targetId } = data
      let legacyFallback = false
      if (!NOTIFICATION_VIEWS.has(targetView)) {
        const text = `${event.notification.title ?? ''} ${event.notification.body ?? ''}`
          .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
        if (/paiement\s+a\s+confirmer|paiement.*attente.*confirmation/.test(text)) targetView = 'validations'
        else if (/mobile money.*bloqu|transaction.*processing/.test(text)) targetView = 'contributions'
        else if (/litige|contestation/.test(text)) targetView = 'litiges'
        else if (/transfert|fonds a receptionner|remis au tresorier/.test(text)) targetView = 'transfer-validations'
        else if (/collecte publique/.test(text)) targetView = 'collectes-publiques'
        legacyFallback = NOTIFICATION_VIEWS.has(targetView)
        targetId = data.contributionId ?? data.transferId ?? data.collecteId
      }
      const url = new URL('/dashboard', self.location.origin)
      if (NOTIFICATION_VIEWS.has(targetView)) {
        url.searchParams.set('notificationView', targetView)
        if (typeof targetId === 'string' && targetId.length <= 128) url.searchParams.set('notificationId', targetId)
        if (legacyFallback) url.searchParams.set('notificationFallback', '1')
      }
      const existing = list.find(client => new URL(client.url).origin === self.location.origin)
      if (existing && !url.search) return existing.focus()
      if (existing) {
        const navigated = await existing.navigate(url.href).catch(() => null)
        if (navigated) return navigated.focus()
      }
      return clients.openWindow(url.href)
    })
  )
})
