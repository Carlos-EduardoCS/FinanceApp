import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { startServer } from '../server.mjs';

class Target {
  listeners = new Map();
  addEventListener(type, fn) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
  emit(type, event = {}) { for (const fn of this.listeners.get(type) ?? []) fn(event); }
}

async function updateFixture({ controlled = true, waiting = true, secure = true, reject = false } = {}) {
  const workers = new Target(), registration = new Target();
  const panel = { hidden: true }, now = new Target(), later = new Target();
  const document = new Target(), window = new Target();
  const messages = [], notices = [], reloads = [];
  let allowed = true, registrations = 0;
  workers.controller = controlled ? {} : null;
  registration.waiting = waiting ? { postMessage: message => messages.push(message.type) } : null;
  workers.register = async (url, options) => {
    registrations++;
    assert.equal(url, '/sw.js'); assert.equal(options.scope, '/'); assert.equal(options.updateViaCache, 'none');
    if (reject) throw new Error('blocked');
    return registration;
  };
  registration.update = async () => {};
  document.getElementById = id => ({ 'pwa-update': panel, 'pwa-update-now': now, 'pwa-update-later': later })[id];
  const source = (await readFile(new URL('../dist/pwa.mjs', import.meta.url), 'utf8')).replace('export async function', 'async function');
  const context = vm.createContext({ navigator: { serviceWorker: workers }, document, window, isSecureContext: secure,
    location: { pathname: '/', reload: () => reloads.push(true) }, Date,
  });
  vm.runInContext(`${source}\nglobalThis.setup = initializePWA;`, context);
  await context.setup({ canReload: () => allowed, notify: (...args) => notices.push(args) });
  return { panel, now, later, workers, registration, messages, notices, reloads,
    get registrations() { return registrations; }, set allowed(value) { allowed = value; } };
}

test('first install is silent; a waiting update needs user action and preserves drafts', async () => {
  const first = await updateFixture({ controlled: false, waiting: false });
  first.workers.emit('controllerchange');
  assert.equal(first.panel.hidden, true); assert.equal(first.reloads.length, 0);
  const f = await updateFixture();
  assert.equal(f.panel.hidden, false);
  f.allowed = false; f.now.emit('click');
  assert.deepEqual(f.messages, []); assert.equal(f.reloads.length, 0); assert.equal(f.notices.length, 1);
  f.allowed = true; f.now.emit('click');
  assert.deepEqual(f.messages, ['ACTIVATE_UPDATE']); assert.equal(f.now.disabled, true);
  f.workers.emit('controllerchange');
  assert.equal(f.reloads.length, 1);
});

test('a draft started during activation and updates in other tabs never force reload', async () => {
  const f = await updateFixture();
  f.now.emit('click'); f.allowed = false;
  f.registration.waiting = null;
  f.workers.emit('controllerchange');
  assert.equal(f.reloads.length, 0); assert.equal(f.now.disabled, false); assert.equal(f.panel.hidden, false);
  f.allowed = true; f.now.emit('click'); assert.equal(f.reloads.length, 1);
  const other = await updateFixture({ waiting: false });
  other.workers.emit('controllerchange');
  assert.equal(other.reloads.length, 0); assert.equal(other.panel.hidden, false);
  other.later.emit('click'); assert.equal(other.panel.hidden, true);
  other.now.emit('click'); assert.equal(other.reloads.length, 1);
});

test('new workers announce updates; denied registration and insecure contexts leave the app usable', async () => {
  const f = await updateFixture({ waiting: false });
  const installing = new Target(); installing.state = 'installing';
  f.registration.installing = installing; f.registration.emit('updatefound');
  assert.equal(f.panel.hidden, true);
  installing.state = 'installed'; installing.emit('statechange'); assert.equal(f.panel.hidden, false);
  const blocked = await updateFixture({ reject: true }); assert.equal(blocked.panel.hidden, true);
  const insecure = await updateFixture({ secure: false }); assert.equal(insecure.registrations, 0);
});

async function workerFixture() {
  const worker = new Target(); worker.location = { origin: 'https://aurora.example.test' };
  let online = true, claims = 0, skips = 0;
  worker.clients = { claim: async () => { claims++; } };
  worker.skipWaiting = async () => { skips++; };
  const source = await readFile(new URL('../dist/sw.js', import.meta.url), 'utf8');
  const context = vm.createContext({ self: worker, URL, Response,
    fetch: async () => { if (!online) throw new TypeError('offline'); return new Response('network document'); },
    // Any attempt to cache financial state fails this fixture.
    caches: new Proxy({}, { get() { throw new Error('CacheStorage must not be used'); } }),
  });
  vm.runInContext(source, context);
  return { worker, set online(value) { online = value; }, get claims() { return claims; }, get skips() { return skips; },
    navigate(path = '/', extra = {}) {
      let response;
      worker.emit('fetch', { request: { method: 'GET', mode: 'navigate', url: `https://aurora.example.test${path}`, ...extra }, respondWith(value) { response = value; } });
      return response;
    },
  };
}

test('service worker uses network documents and only a generic no-store fallback offline', async () => {
  const f = await workerFixture();
  assert.equal(await (await f.navigate('/?aba=metas')).text(), 'network document');
  f.online = false;
  const offline = await f.navigate('/index.html?aba=perfil');
  assert.equal(offline.status, 503); assert.equal(offline.headers.get('cache-control'), 'no-store');
  assert.match(offline.headers.get('content-security-policy'), /default-src 'none'/);
  const body = await offline.text();
  assert.match(body, /Você está sem conexão/); assert.match(body, /Tentar novamente/);
  assert.doesNotMatch(body, /<script|password|salário|@/i);
});

test('APIs, authentication, mutations, exports and cross-origin requests are never intercepted', async () => {
  const f = await workerFixture(); f.online = false;
  for (const path of ['/api/profile', '/api/auth/get-session', '/api/auth/sign-in/email', '/app.mjs', '/backup.json'])
    assert.equal(f.navigate(path), undefined, path);
  assert.equal(f.navigate('/', { method: 'POST' }), undefined);
  assert.equal(f.navigate('/', { mode: 'cors' }), undefined);
  assert.equal(f.navigate('/', { url: 'https://other.example.test/' }), undefined);
  assert.equal(f.skips, 0);
  f.worker.emit('message', { data: { type: 'unrelated' }, waitUntil() { assert.fail(); } });
  let completion;
  f.worker.emit('message', { data: { type: 'ACTIVATE_UPDATE' }, waitUntil(value) { completion = value; } });
  await completion; assert.equal(f.skips, 1);
  f.worker.emit('activate', { waitUntil(value) { completion = value; } });
  await completion; assert.equal(f.claims, 1);
});

test('real HTTP serves an installable manifest, PNG icons and revalidated worker without exposing accounts', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'aurora-pwa-'));
  const server = await startServer({ dataDir: directory, databaseURL: '', cloud: false,
    authSecret: 'test-only-pwa-isolated-secret-over-32-characters', host: '127.0.0.1', port: 0 });
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await rm(directory, { recursive: true, force: true }); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const page = await (await fetch(origin)).text();
  assert.match(page, /rel="manifest"/); assert.match(page, /apple-touch-icon/); assert.match(page, /viewport-fit=cover/);
  const manifestResponse = await fetch(`${origin}/manifest.webmanifest`);
  assert.match(manifestResponse.headers.get('content-type'), /^application\/manifest\+json/);
  const manifest = await manifestResponse.json();
  assert.equal(manifest.id, '/'); assert.equal(manifest.start_url, '/'); assert.equal(manifest.scope, '/');
  assert.equal(manifest.display, 'standalone'); assert.equal(manifest.name, 'Aurora Finance App');
  for (const icon of [...manifest.icons, { src: '/assets/icons/apple-touch-icon.png', sizes: '180x180' }]) {
    const response = await fetch(origin + icon.src);
    assert.equal(response.status, 200); assert.match(response.headers.get('content-type'), /^image\/png/);
    const png = Buffer.from(await response.arrayBuffer());
    assert.equal(png.subarray(1, 4).toString(), 'PNG');
    assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, icon.sizes);
  }
  const worker = await fetch(`${origin}/sw.js`);
  assert.equal(worker.status, 200); assert.match(worker.headers.get('content-type'), /^text\/javascript/);
  assert.equal(worker.headers.get('cache-control'), 'no-cache');
  assert.equal((await fetch(`${origin}/api/profile`)).status, 401);
});
