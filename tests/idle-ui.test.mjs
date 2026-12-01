import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { FinanceClient, parseAccessToken, parseResetToken } from '../dist/client.mjs';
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
async function screenFixture({ restored = false, hasProfile = true, preferences = new Map([['aurora.hide-values', 'false']]), blockedPreferences = false, opening = Promise.resolve(), sessionError = false, hash = '' } = {}) {
  const html = await readFile(new URL('../dist/index.html', import.meta.url), 'utf8');
  const nodes = new Map([...html.matchAll(/<[^>]*\bid="([^"]+)"[^>]*>/g)].map(match => {
    const node = new Element(match[1]); node.hidden = /\bhidden\b/.test(match[0]);
    return [node.id, node];
  }));
  const node = id => nodes.get(id) ?? null;
  const doc = new Element(); doc.body = new Element(); doc.activeElement = new Element(); doc.hidden = false;
  doc.getElementById = node; doc.querySelector = selector => selector === 'form[aria-busy="true"]' ? null : new Element();
  node('auth-signup').dataset.authMode = 'signup'; node('auth-signin').dataset.authMode = 'signin';
  doc.querySelectorAll = selector => selector === '[data-auth-mode]' ? [node('auth-signup'), node('auth-signin')] : [];
  const window = new Element(), location = { hostname: 'test.example', pathname: '/', search: '', hash, href: 'https://test.example/' + hash };
  const reloads = [];
  location.reload = () => reloads.push(true);
  const navigations = [];
  const profile = M.findOrCreateProfile(M.createEmptyState(), 'Ana');
  M.setDefaultSalary(profile, 300000, '2026-10-08');
  const user = { id: 'user-ana', email: 'ana@example.test', name: 'Ana' };
  let signedIn = restored, currentProfile = hasProfile ? profile : null, time = 1000000, calls = [];
  const transitions = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    if (sessionError && url.endsWith('/auth/get-session')) throw new Error('Test network failure');
    let status = 200, body;
    if (url.endsWith('/auth/get-session')) body = signedIn ? { user, idleRemainingMs: IDLE_TIMEOUT_MS } : null;
    else if (url.endsWith('/auth/sign-out')) { signedIn = false; body = { success: true }; }
    else if (url.endsWith('/auth/sign-up/email')) { signedIn = true; body = { user }; }
    else if (url.endsWith('/auth/request-password-reset')) body = { status: true };
    else if (url.endsWith('/auth/reset-password')) { signedIn = false; body = { status: true }; }
    else if (url.endsWith('/auth/sign-in/email')) {
      const input = JSON.parse(options.body);
      if (input.email !== user.email || input.password !== 'Same-registration-password') { status = 401; body = { code: 'INVALID_EMAIL_OR_PASSWORD' }; }
      else { signedIn = true; body = { user }; }
    } else if (!signedIn) { status = 401; body = {}; }
    else if (url.endsWith('/profile')) { if(currentProfile) body = { profile: structuredClone(currentProfile), revision: 1 }; else { status = 404; body = {}; } }
    else if (url.endsWith('/profiles')) {
      const input = JSON.parse(options.body);
      currentProfile = M.findOrCreateProfile(M.createEmptyState(), input.name);
      M.setDefaultSalary(currentProfile, input.initialSalary.amount, input.initialSalary.date);
      status = 201; body = { profile: currentProfile, revision: 1 };
    }
    else if (url.endsWith('/session/activity')) body = { idleRemainingMs: IDLE_TIMEOUT_MS };
    else throw new Error('Unexpected request');
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  const noopTimer = () => 1;
  class Client extends FinanceClient { constructor() { super({ storage: null, fetchImpl }); } }
  class Idle extends IdleLockController { constructor(options) { super({ ...options, now: () => time, setTimer: noopTimer, clearTimer() {} }); } }
  const source = (await readFile(new URL('../dist/app.mjs', import.meta.url), 'utf8')).replace(/^import .*;\r?$/gm, '');
  const context = vm.createContext({
    M, FinanceClient: Client, parseAccessToken, parseResetToken, IdleLockController: Idle, IDLE_TIMEOUT_MS,
    document: doc, window, location, URL, URLSearchParams, Intl, Date, structuredClone,
    setTimeout: noopTimer, clearTimeout() {}, setInterval: noopTimer,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    history: { replaceState(_state, _title, path) { navigations.push(path); if (!path.includes('#')) location.hash = ''; } }, hydrateIcons() {}, enhanceFields() {}, icon: () => '', initializePWA() {},
    createTransitionController: () => ({ active: false, cancel() {}, async run(outgoing, commit, incoming, options = {}) {
      commit(); transitions.push({ target: incoming()?.id, ...options }); return true;
    } }),
    waitForSummaryLoader: () => opening,
    localStorage: {
      getItem(key) { if (blockedPreferences) throw new Error('blocked'); return preferences.get(key) ?? null; },
      setItem(key, value) { if (blockedPreferences) throw new Error('blocked'); preferences.set(key, value); },
    },
  });
  vm.runInContext(`${source}\nglobalThis.api={client,idleLock,lockApp,continueAccount,leaveProfile,chart,dashboard,goalsPage,view,money,toggleValueVisibility,renderRoute,canReloadForUpdate};`, context);
  await new Promise(resolve => setImmediate(resolve));
  return { node, api: context.api, calls, transitions, navigations, reloads, window, location, profile, user, jump(ms) { time += ms; },
    async enter() {
      node('auth-email').value = user.email; node('auth-password').value = 'Same-registration-password';
      await node('auth-form').emit('submit');
    },
    async unlock(password) { node('lock-password').value = password; await node('lock-form').emit('submit'); },
  };
}

test('the animated chart preserves paid category proportions, totals and the empty state', async () => {
  const f = await screenFixture({ restored: true });
  f.api.view.month = '2026-11';
  assert.match(f.api.chart(), /Seu gráfico começa aqui/);
  const profile = f.api.client.profile;
  const categories = profile.categories.filter(category => category.type === 'expense');
  const add = (categoryId, amount, status = 'paid') => M.addTransaction(profile, {
    type: 'expense', description: 'Despesa fictícia', categoryId, amount, status,
    date: `${f.api.view.month}-08`,
  });
  add(categories[0].id, 10000);
  add(categories[1].id, 30000);
  add(categories[0].id, 90000, 'pending');
  const markup = f.api.chart();
  const portions = [...markup.matchAll(/stroke-dasharray="([\d.]+) ([\d.]+)"/g)]
    .map(match => Number(match[1])).sort((a, b) => a - b);
  assert.deepEqual(portions, [25, 75]);
  assert.match(markup, /Gastos pagos por categoria: R\$\s400,00/);
  assert.ok(markup.includes(categories[0].color));
  assert.ok(markup.includes(categories[1].color));
  assert.doesNotMatch(markup, /NaN|Infinity|900,00/);
  assert.match(f.api.dashboard(), /class="balance-value expense"/);
  assert.doesNotMatch(f.api.dashboard(), /NaN|Infinity/);
  f.api.view.month = '1900-01';
  assert.match(f.api.chart(), /Seu gráfico começa aqui/);
  assert.doesNotMatch(f.api.dashboard(), /NaN|Infinity/);
});

test('goals render empty legacy profiles and real progress with escaped names and no month filter', async () => {
  const f = await screenFixture({ restored: true });
  f.api.view.page = 'metas';
  assert.match(f.api.goalsPage(), /Criar minha primeira meta/);
  const goal = M.addGoal(f.api.client.profile, { name: '<script>alert(1)</script>', targetAmount: 1000000, targetDate: '2027-04-30' });
  M.addGoalContribution(f.api.client.profile, goal.id, { amount: 250000, date: '2026-11-26' });
  const markup = f.api.goalsPage();
  assert.match(markup, /value="25" max="100"/);
  assert.ok(markup.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.doesNotMatch(markup, /<script>|id="month-select"|NaN|Infinity/);
  assert.match(markup, /Aportes \(1\)/);
});

test('eye toggle masks money, chart details and goal percentages without changing or sending financial data', async () => {
  const preferences = new Map([['aurora.hide-values', 'false']]);
  const f = await screenFixture({ restored: true, preferences });
  f.api.view.month = '2026-10';
  const profile = f.api.client.profile;
  const goal = M.addGoal(profile, { name: 'Reserva', targetAmount: 1000000, targetDate: null });
  M.addGoalContribution(profile, goal.id, { amount: 250000, date: '2026-10-08' });
  const before = structuredClone(profile), requests = f.calls.length;
  assert.match(f.api.money(12345), /123,45/);
  f.api.toggleValueVisibility();
  assert.equal(f.api.money(12345), 'R$ ••••');
  assert.equal(f.api.money(-12345), 'R$ ••••');
  assert.match(f.api.dashboard(), /Mostrar valores/);
  assert.match(f.api.dashboard(), /Valores ocultos/);
  assert.doesNotMatch(f.api.dashboard(), /balance-svg|activity-bars|category-chart|3\.000,00/);
  assert.match(f.api.goalsPage(), /goal-progress" hidden/);
  assert.doesNotMatch(f.api.goalsPage(), /25%|2\.500,00/);
  f.api.view.page = 'metas';
  f.api.renderRoute();
  assert.match(f.node('main-content').innerHTML, /Mostrar valores/);
  assert.equal(preferences.get('aurora.hide-values'), 'true');
  assert.deepEqual(profile, before);
  assert.equal(f.calls.length, requests);
  f.api.toggleValueVisibility();
  assert.match(f.api.money(12345), /123,45/);
  assert.match(f.api.goalsPage(), /25%/);
  assert.deepEqual(profile, before);
});

test('visibility survives reload, accepts only a boolean preference and works with blocked storage', async () => {
  const preferences = new Map([['aurora.hide-values', 'true']]);
  const f = await screenFixture({ restored: true, preferences });
  assert.equal(f.api.money(900), 'R$ ••••');
  f.api.toggleValueVisibility();
  const reload = await screenFixture({ restored: true, preferences });
  assert.match(reload.api.money(900), /9,00/);
  const blocked = await screenFixture({ restored: true, blockedPreferences: true });
  assert.equal(blocked.api.money(900), 'R$ ••••');
  blocked.api.toggleValueVisibility();
  assert.match(blocked.api.money(900), /9,00/);
});

test('values start hidden without a saved choice or with an invalid preference', async () => {
  for (const preferences of [new Map(), new Map([['aurora.hide-values', 'invalid']])]) {
    const f = await screenFixture({ restored: true, preferences });
    assert.equal(f.api.money(12345), 'R$ ••••');
    assert.match(f.api.dashboard(), /Mostrar valores/);
    f.api.toggleValueVisibility();
    assert.match(f.api.money(12345), /123,45/);
    assert.equal(preferences.get('aurora.hide-values'), 'false');
  }
});

test('toggling visibility preserves the existing profile form and unsaved edits', async () => {
  const f = await screenFixture({ restored: true });
  f.api.view.page = 'perfil';
  const main = f.node('main-content');
  main.innerHTML = '<form>unsaved profile edits</form>';
  f.api.toggleValueVisibility();
  assert.equal(main.innerHTML, '<form>unsaved profile edits</form>');
  f.api.toggleValueVisibility();
  assert.equal(main.innerHTML, '<form>unsaved profile edits</form>');
});

test('the app opens directly on login and has no welcome or return-to-intro controls', async () => {
  const f = await screenFixture();
  assert.equal(f.node('welcome-auth').hidden, false);
  assert.equal(f.node('welcome-intro'), null);
  assert.equal(f.node('welcome-start'), null);
  assert.equal(f.node('auth-back'), null);
  assert.equal(f.node('auth-submit').disabled, false);
  assert.equal(f.node('app-shell').hidden, true);
  assert.equal(f.calls.filter(call => call.url.endsWith('/auth/get-session')).length, 1);
});

test('signup confirms the password, asks name and salary once, then opens summary; logout returns to login', async () => {
  const f = await screenFixture({ hasProfile: false });
  await f.node('auth-signup').emit('click');
  assert.equal(f.node('auth-title').textContent, 'Criar conta');
  assert.equal(f.node('auth-confirm').disabled, false);
  f.node('auth-email').value = f.user.email;
  f.node('auth-password').value = 'Same-registration-password';
  f.node('auth-confirm').value = 'Not-the-same-password';
  await f.node('auth-form').emit('submit');
  assert.equal(f.node('auth-error').hidden, false);
  assert.equal(f.calls.some(call => call.url.endsWith('/auth/sign-up/email')), false);
  f.node('auth-confirm').value = 'Same-registration-password';
  await f.node('auth-form').emit('submit');
  assert.equal(f.node('welcome-details').hidden, false);
  f.node('welcome-name').value = 'Ana'; f.node('welcome-salary').value = '3000';
  await f.node('welcome-form').emit('submit');
  assert.equal(f.node('app-shell').hidden, false);
  assert.equal(M.getDefaultSalary(f.api.client.profile), 300000);
  await f.api.leaveProfile();
  assert.equal(f.node('welcome-auth').hidden, false);
  assert.equal(f.node('app-shell').hidden, true);
});

test('an existing valid session opens summary directly without showing setup', async () => {
  const f = await screenFixture({ restored: true });
  assert.equal(f.node('app-shell').hidden, false);
  assert.equal(f.node('welcome-screen').hidden, true);
  assert.equal(f.node('welcome-details').hidden, true);
});

test('forgot password validates email and shows the same recovery confirmation without opening private screens', async () => {
  const f = await screenFixture();
  await f.node('auth-forgot').emit('click');
  assert.equal(f.node('welcome-forgot').hidden, false);
  f.node('forgot-email').value = 'invalid';
  await f.node('forgot-form').emit('submit');
  assert.equal(f.node('forgot-error').hidden, false);
  assert.equal(f.calls.some(call => call.url.endsWith('/request-password-reset')), false);
  f.node('forgot-email').value = ' Ana@Example.Test ';
  await f.node('forgot-form').emit('submit');
  assert.equal(f.node('forgot-success').hidden, false);
  const request = f.calls.find(call => call.url.endsWith('/request-password-reset'));
  assert.deepEqual(JSON.parse(request.options.body), { email: 'ana@example.test' });
  assert.equal(f.node('app-shell').hidden, true);
  await f.node('forgot-back').emit('click');
  assert.equal(f.node('welcome-auth').hidden, false);
});

test('reset link clears its URL, skips saved sessions, confirms passwords and returns to login without changing profile data', async () => {
  const token = 'x'.repeat(24);
  const f = await screenFixture({ restored: true, hash: '#redefinir=' + token });
  assert.equal(f.node('welcome-reset').hidden, false);
  assert.equal(f.api.canReloadForUpdate(), false);
  assert.equal(f.api.client.user, null);
  assert.equal(f.calls.some(call => call.url.endsWith('/auth/get-session')), false);
  assert.ok(f.navigations.length > 0);
  assert.ok(f.navigations.every(path => !path.includes(token)));
  f.node('reset-password').value = 'New-registration-password';
  f.node('reset-confirm').value = 'Mismatch';
  await f.node('reset-form').emit('submit');
  assert.equal(f.node('reset-error').hidden, false);
  assert.equal(f.calls.some(call => call.url.endsWith('/reset-password')), false);
  f.node('reset-confirm').value = 'New-registration-password';
  await f.node('reset-form').emit('submit');
  assert.equal(f.node('welcome-auth').hidden, false);
  assert.equal(f.node('auth-notice').hidden, false);
  assert.equal(f.api.client.profile, null);
  const request = f.calls.find(call => call.url.endsWith('/reset-password'));
  assert.deepEqual(JSON.parse(request.options.body), { token, newPassword: 'New-registration-password' });
  assert.equal(f.calls.some(call => call.url.endsWith('/profiles')), false);
});

test('malformed reset links cannot submit and allow requesting another link', async () => {
  const f = await screenFixture({ hash: '#redefinir=invalid' });
  assert.equal(f.node('reset-submit').disabled, true);
  assert.equal(f.node('reset-error').hidden, false);
  await f.node('reset-request-new').emit('click');
  assert.equal(f.node('welcome-forgot').hidden, false);
});

test('a recovery link opened in the current tab reloads into the reset flow while unrelated fragments do not', async () => {
  const f = await screenFixture();
  f.location.hash = '#other';
  await f.window.emit('hashchange');
  assert.equal(f.reloads.length, 0);
  f.location.hash = '#redefinir=' + 'a'.repeat(24);
  await f.window.emit('hashchange');
  assert.equal(f.reloads.length, 1);
});

test('item entrance runs after login, without animating the login form or repeating on data refresh', async () => {
  const f = await screenFixture();
  assert.equal(f.transitions.some(transition => transition.enterSelector), false);
  await f.enter();
  const entrances = f.transitions.filter(transition => transition.enterSelector);
  assert.equal(entrances.length, 1);
  assert.equal(entrances[0].target, 'app-shell');
  assert.match(entrances[0].enterSelector, /overview-grid/);
  f.api.renderRoute();
  assert.equal(f.transitions.filter(transition => transition.enterSelector).length, 1);
});

test('opening keeps account screens hidden until the reveal finishes, then restores the existing profile', async () => {
  let finish;
  const opening = new Promise(resolve => { finish = resolve; });
  const f = await screenFixture({ restored: true, opening });
  assert.equal(f.node('welcome-transition').hidden, false);
  assert.equal(f.node('welcome-screen').hidden, true);
  assert.equal(f.node('app-shell').hidden, true);
  assert.equal(f.api.canReloadForUpdate(), false);
  assert.ok(f.calls.some(call => call.url.endsWith('/auth/get-session')));
  finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.node('welcome-transition').hidden, true);
  assert.equal(f.node('welcome-screen').hidden, true);
  assert.equal(f.node('app-shell').hidden, false);
  assert.deepEqual(f.api.client.profile, f.profile);
  assert.equal(f.calls.some(call => call.url.endsWith('/profiles')), false);
});

test('opening releases login after connection failure instead of covering the error indefinitely', async () => {
  let finish;
  const opening = new Promise(resolve => { finish = resolve; });
  const f = await screenFixture({ opening, sessionError: true });
  assert.equal(f.node('welcome-transition').hidden, false);
  finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.node('welcome-transition').hidden, true);
  assert.equal(f.node('welcome-screen').hidden, false);
  assert.equal(f.node('auth-error').hidden, false);
  assert.equal(f.node('auth-submit').disabled, false);
  assert.equal(f.node('app-shell').hidden, true);
});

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

test('PWA updates cannot reload profile drafts, open dialogs, setup, login or writes in progress', async () => {
  const f = await screenFixture({ restored: true });
  assert.equal(f.api.canReloadForUpdate(), true);
  f.node('modal').open = true;
  assert.equal(f.api.canReloadForUpdate(), false);
  f.node('modal').open = false;
  f.api.client.status = 'saving';
  assert.equal(f.api.canReloadForUpdate(), false);
  f.api.client.status = 'saved';
  await f.node('main-content').emit('input', { target: { id: 'profile-name', closest: () => true } });
  assert.equal(f.api.canReloadForUpdate(), false);
  const login = await screenFixture();
  assert.equal(login.api.canReloadForUpdate(), true);
  login.node('auth-email').value = 'draft@example.test';
  assert.equal(login.api.canReloadForUpdate(), false);
  const setup = await screenFixture({ restored: true, hasProfile: false });
  setup.node('welcome-salary').value = '1234,00';
  assert.equal(setup.api.canReloadForUpdate(), false);
});
