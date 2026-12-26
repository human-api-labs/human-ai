// No private API data, credentials or customer content are cached.
self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
self.addEventListener('fetch',event=>{
  const url=new URL(event.request.url);
  if(event.request.mode==='navigate'&&url.origin===self.location.origin&&url.pathname==='/admin'){
    event.respondWith(fetch(event.request).catch(()=>new Response('<!doctype html><html lang="de"><meta name="viewport" content="width=device-width,initial-scale=1"><title>HUMAN API · Offline</title><body style="font:18px system-ui;padding:30px;background:#f3f5f9;color:#17243b"><h1>Du bist gerade offline.</h1><p>Für deine geschützten Anfragen und Angebote ist eine Internetverbindung erforderlich.</p><button onclick="location.reload()">Erneut versuchen</button></body></html>',{headers:{'content-type':'text/html; charset=utf-8','cache-control':'no-store'}})));
  }
});
