// Aurora release: __AURORA_BUILD__ (stamped by scripts/prepare-deploy.mjs).
// Financial records, credentials and API responses never enter CacheStorage.
const OFFLINE_PAGE = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0b0c0b"><title>Aurora — Sem conexão</title>
<style>
html { color-scheme: dark; background: #0b0c0b; color: #f1eee7; font-family: -apple-system, system-ui, sans-serif; }
body { margin: 0; min-height: 100svh; display: grid; place-items: center; }
main { max-width: 28rem; padding: max(32px, env(safe-area-inset-top)) max(24px, env(safe-area-inset-right)) max(32px, env(safe-area-inset-bottom)) max(24px, env(safe-area-inset-left)); }
strong { color: #b8f34a; } h1 { font-size: 2rem; } p { line-height: 1.6; }
a { display: inline-flex; align-items: center; min-height: 44px; padding: 0 20px; border-radius: 12px; background: #b8f34a; color: #161715; font-weight: 600; text-decoration: none; }
a:focus-visible { outline: 3px solid #f1eee7; outline-offset: 5px; }
</style></head><body><main><strong>Aurora Finance App</strong>
<h1>Você está sem conexão</h1>
<p>Conecte-se à internet para entrar na sua conta e consultar ou salvar suas finanças.</p>
<p>Os dados já salvos continuam na sua conta.</p><a href="/">Tentar novamente</a>
</main></body></html>`;

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
});

// The old worker stays active until the user chooses to update or closes all tabs.
self.addEventListener('message', event => {
  if (event.data?.type === 'ACTIVATE_UPDATE') event.waitUntil(self.skipWaiting());
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  // APIs, downloads and assets use the browser's normal network path, including no-store.
  if (event.request.method !== 'GET' || event.request.mode !== 'navigate'
    || url.origin !== self.location.origin || !['/', '/index.html'].includes(url.pathname)) return;
  event.respondWith(fetch(event.request).catch(() => new Response(OFFLINE_PAGE, {
    status: 503,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    },
  })));
});
