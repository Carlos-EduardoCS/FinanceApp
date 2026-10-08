import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { FinanceClient, parseAccessToken } from '../dist/client.mjs';
import { IdleLockController, IDLE_TIMEOUT_MS } from '../dist/idle.mjs';
import * as M from '../dist/model.mjs';

// Exercise the actual screen orchestration without a browser, network or family data.
class Element {
  constructor(id = '') {
    Object.assign(this, { id, value: '', hidden: false, disabled: false, dataset: {}, listeners: {}, attributes: {}, innerHTML: '', textContent: '', open: false });
    const classes = new Set();
    this.classList = { contains: value => classes.has(value), add: value => classes.add(value), remove: value => classes.delete(value), toggle: (value, on) => on ? classes.add(value) : classes.delete(value) };
  }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  async emit(type, extra = {}) { await Promise.all((this.listeners[type] ?? []).map(fn => fn({ target: this, preventDefault() {}, stopImmediatePropagation() {}, ...extra }))); }
  setAttribute(key, value) { this.attributes[key] = value; }
  removeAttribute(key) { delete this.attributes[key]; }
  hasAttribute(key) { return key in this.attributes; }
  querySelectorAll() { return []; }
  querySelector() { return null; }
  contains() { return false; }
  closest() { return null; }
  focus() {}
  reset() {}
  close() { this.open = false; }
  replaceChildren() { this.innerHTML = ''; this.textContent = ''; }
  append() {}
}
async function screenFixture() {
  const html = await readFile(new URL('../dist/index.html', import.meta.url), 'utf8');
  const nodes = new Map([...html.matchAll(/<[^>]*\bid="([^"]+)"[^>]*>/g)].map(match => {
    const node = new Element(match[1]); node.hidden = /\bhidden\b/.test(match[0]);
    return [node.id, node];
  }));
  const node = id => nodes.get(id) ?? null;
  const doc = new Element(); doc.body = new Element(); doc.activeElement = new Element(); doc.hidden = false;
  doc.getElementById = node; doc.querySelector = () => new Element();
  const window = new Element(), location = { hostname: 'test.example', pathname: '/', search: '', hash: '', href: 'https://test.example/' };
  const profile = M.findOrCreateProfile(M.createEmptyState(), 'Ana');
  M.setDefaultSalary(profile, 300000, '2026-10-08');
  const user = { id: 'user-ana', email: 'ana@example.test', name: 'Ana' };
  let signedIn = false, time = 1000000, calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    let status = 200, body;
    if (url.endsWith('/auth/get-session')) body = signedIn ? { user, idleRemainingMs: IDLE_TIMEOUT_MS } : null;
    else if (url.endsWith('/auth/sign-out')) { signedIn = false; body = { success: true }; }
    else if (url.endsWith('/auth/sign-in/email')) {
      const input = JSON.parse(options.body);
      if (input.email !== user.email || input.password !== 'Same-registration-password') { status = 401; body = { code: 'INVALID_EMAIL_OR_PASSWORD' }; }
      else { signedIn = true; body = { user }; }
    } else if (!signedIn) { status = 401; body = {}; }
    else if (url.endsWith('/profile')) body = { profile: structuredClone(profile), revision: 1 };
    else if (url.endsWith('/session/activity')) body = { idleRemainingMs: IDLE_TIMEOUT_MS };
    else throw new Error('Unexpected request');
    return { ok: status === 200, status, json: async () => body };
  };
  const noopTimer = () => 1;
  class Client extends FinanceClient { constructor() { super({ storage: null, fetchImpl }); } }
  class Idle extends IdleLockController { constructor(options) { super({ ...options, now: () => time, setTimer: noopTimer, clearTimer() {} }); } }
  const source = (await readFile(new URL('../dist/app.mjs', import.meta.url), 'utf8')).replace(/^import .*;\r?$/gm, '');
  const context = vm.createContext({
    M, FinanceClient: Client, parseAccessToken, IdleLockController: Idle, IDLE_TIMEOUT_MS,
    document: doc, window, location, URL, URLSearchParams, Intl, Date, structuredClone,
    setTimeout: noopTimer, clearTimeout() {}, setInterval: noopTimer,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    history: { replaceState() {} }, hydrateIcons() {}, enhanceFields() {}, icon: () => '',
    createTransitionController: () => ({ active: false, cancel() {}, async run(outgoing, commit) { commit(); return true; } }),
    waitForSummaryLoader: async () => {},
  });
  vm.runInContext(`${source}\nglobalThis.api={client,idleLock,lockApp,continueAccount};`, context);
  await new Promise(resolve => setImmediate(resolve));
  return { node, api: context.api, calls, profile, user, jump(ms) { time += ms; },
    async enter() {
      node('auth-email').value = user.email; node('auth-password').value = 'Same-registration-password';
      await node('auth-form').emit('submit');
    },
    async unlock(password) { node('lock-password').value = password; await node('lock-form').emit('submit'); },
  };
}

test('inactivity hides financial screens and pending dialogs; wrong password stays locked and the original password restores summary', async () => {
  const f = await screenFixture(); await f.enter();
  assert.equal(f.node('app-shell').hidden, false); assert.ok(f.node('main-content').innerHTML.includes('Ana'));
  f.node('modal').innerHTML = 'Private draft'; f.node('modal').open = true; f.node('toast-container').textContent = 'Private amount';
  f.jump(IDLE_TIMEOUT_MS); f.api.idleLock.check();
  assert.equal(f.node('welcome-locked').hidden, false); assert.equal(f.node('app-shell').hidden, true);
  assert.equal(f.node('main-content').innerHTML, ''); assert.equal(f.node('modal').innerHTML, '');
  assert.equal(f.node('toast-container').textContent, ''); assert.equal(f.api.client.profile, null);
  await f.unlock('Incorrect-password');
  assert.equal(f.node('lock-error').hidden, false); assert.equal(f.node('lock-password').value, '');
  assert.equal(f.node('app-shell').hidden, true); assert.equal(f.api.client.profile, null);
  await f.unlock('Same-registration-password');
  assert.equal(f.node('app-shell').hidden, false); assert.equal(f.node('welcome-details').hidden, true);
  assert.deepEqual(f.api.client.profile, f.profile);
  assert.equal(f.calls.some(call => call.url.endsWith('/profiles')), false);
});

test('locking during the initial name and salary step safely clears the unfinished form', async () => {
  const f = await screenFixture(); await f.enter();
  f.api.client.profile = null; await f.api.continueAccount();
  assert.equal(f.node('welcome-details').hidden, false);
  f.jump(IDLE_TIMEOUT_MS); f.api.idleLock.check();
  assert.equal(f.node('welcome-locked').hidden, false); assert.equal(f.api.client.user, null);
  assert.equal(f.node('app-shell').hidden, true);
});
