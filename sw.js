/*
 * FluxPlay — Service Worker
 * Guarda apenas o "casco" do app (HTML, CSS, JS, fontes e ícones) para abrir offline.
 * Listas, guias, vídeos e qualquer outro endereço externo nunca passam pelo cache daqui.
 */
const CACHE_NAME = 'fluxplay-shell-v1';

const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/base.css',
  './css/onboarding.css',
  './css/shell.css',
  './css/cards.css',
  './css/modals.css',
  './css/guide.css',
  './css/player.css',
  './js/m3u.js',
  './js/epg.js',
  './js/store.js',
  './js/player.js',
  './js/app.js',
  './vendor/hls.min.js',
  './vendor/fonts/inter-var.woff2',
  './vendor/fonts/outfit-var.woff2',
  './assets/favicon.svg',
  './assets/logo.svg',
  './assets/icons/favicon-32.png',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/maskable-512.png',
  './assets/icons/apple-touch-icon.png'
];

const SHELL_URLS = new Set(SHELL.map(function (path) { return new URL(path, self.location.href).href; }));
const INDEX_URL = new URL('./index.html', self.location.href).href;

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(function (cache) { return cache.addAll(SHELL.map(function (path) { return new Request(new URL(path, self.location.href).href, { cache: 'reload' }); })); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys()
      .then(function (keys) {
        return Promise.all(keys.filter(function (key) {
          return key.indexOf('fluxplay-shell-') === 0 && key !== CACHE_NAME;
        }).map(function (key) { return caches.delete(key); }));
      })
      .then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  const request = event.request;
  if (request.method !== 'GET') return;

  let url;
  try { url = new URL(request.url); } catch (err) { return; }

  // Somente o próprio app: listas, EPG, proxies e streams externos seguem direto para a rede.
  if (url.origin !== self.location.origin) return;
  if (request.headers.has('range')) return;

  const full = url.origin + url.pathname;

  // Navegação: rede primeiro (para pegar atualizações) e cache como reserva offline.
  if (request.mode === 'navigate') {
    if (full !== INDEX_URL && full !== self.registration.scope) return;
    event.respondWith(
      fetch(request).then(function (response) {
        if (response && response.ok) {
          const copy = response.clone();
          event.waitUntil(
            caches.open(CACHE_NAME).then(function (cache) { return cache.put(INDEX_URL, copy); }).catch(function () {})
          );
        }
        return response;
      }).catch(function () {
        return caches.match(INDEX_URL).then(function (cached) {
          return cached || new Response('FluxPlay precisa de conexão na primeira abertura.', {
            status: 503,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' }
          });
        });
      })
    );
    return;
  }

  // Arquivos do casco: cache primeiro, rede como reserva.
  if (!SHELL_URLS.has(full)) return;
  event.respondWith(
    caches.match(full, { ignoreSearch: true }).then(function (cached) {
      if (cached) return cached;
      return fetch(request).then(function (response) {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(function (cache) { return cache.put(full, copy); }).catch(function () {});
        }
        return response;
      });
    })
  );
});
