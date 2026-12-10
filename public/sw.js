// Service worker del gestionale (24/11/2026): serve solo per le notifiche push. Non salva pagine né dati sul dispositivo.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { d = { titolo: 'Salzillo Hospitality', testo: event.data ? event.data.text() : '' }; }
  event.waitUntil(self.registration.showNotification(d.titolo || 'Salzillo Hospitality', {
    body: d.testo || '',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    tag: d.tag || undefined,
    data: { url: d.url || '/nuovo' },
  }));
});

// Tocco sulla notifica (10/12/2026): porta alla sezione giusta. Se il gestionale è già aperto gli si
// chiede di cambiare pagina (postMessage: funziona anche su iPhone, dove navigate() spesso non va);
// altrimenti si apre direttamente all'indirizzo della notifica.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || '/nuovo', self.location.origin).href;
  event.waitUntil((async () => {
    const aperte = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const app = aperte.find((c) => new URL(c.url).pathname.startsWith('/nuovo')) || aperte[0];
    if (app) {
      try { await app.focus(); } catch { /* */ }
      app.postMessage({ tipo: 'vai', url });
      return;
    }
    return self.clients.openWindow(url);
  })());
});
