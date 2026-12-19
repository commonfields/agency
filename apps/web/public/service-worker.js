// Network-only phone shell. Never cache API replies, authentication, private
// conversations, evidence, attachments, pairing tokens or generated pages.
self.addEventListener("install",()=>self.skipWaiting())
self.addEventListener("activate",event=>event.waitUntil(self.clients.claim()))
self.addEventListener("fetch",event=>{
 const url=new URL(event.request.url)
 if(event.request.mode!=="navigate" || url.origin!==self.location.origin || url.pathname.startsWith("/api/"))return
 event.respondWith(fetch(event.request).catch(()=>new Response('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark"><title>OpenRecord is offline</title><main style="font:16px system-ui;max-width:32rem;margin:15vh auto;padding:1.5rem"><h1>OpenRecord cannot reach your server</h1><p>Check your connection and that the server is running. Queued agent work stays on the server. This device keeps no offline copy of your conversations.</p><a href="/">Try again</a></main></html>',{status:503,headers:{"content-type":"text/html; charset=utf-8","cache-control":"no-store","content-security-policy":"default-src 'none'; style-src 'unsafe-inline'","referrer-policy":"no-referrer"}})))
})
