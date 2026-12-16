// Network only: the app always comes fresh from the server, so a deploy is live at once.
// Offline, page loads get a small friendly notice instead of the browser's error page.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  if (event.request.mode !== 'navigate') return;
  event.respondWith(fetch(event.request).catch(() => new Response(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>PostFax</title><body style="font:18px/1.5 system-ui;background:#f2ecd9;color:#202020;padding:40px"><h1 style="font-size:40px">Geen verbinding.</h1><p>PostFax heeft internet nodig. Probeer het zo opnieuw.</p>',
    {headers:{'content-type':'text/html; charset=utf-8'}})));
});
