import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { startServer } from '../server.mjs';
import { createSQLiteStore } from '../storage/sqlite.mjs';
import { addTransaction, createEmptyState, findOrCreateProfile } from '../dist/model.mjs';

const AUTH_SECRET = 'finance-test-secret-2026-only-local-fixtures-very-long';
const PASSWORD = 'Testing-2026!Password';
const email = () => `finance-${randomBytes(8).toString('hex')}@example.com`;
const accountIDs = new Map();
const authorized = (cookie, extra = {}) => ({ Cookie: cookie, ...(accountIDs.has(cookie) ? { 'X-Finance-Account': accountIDs.get(cookie) } : {}), ...extra });
const writeHeaders = (url, cookie, extra = {}) => authorized(cookie, { Origin: url, 'Content-Type': 'application/json', ...extra });
const cookies = response => response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');

async function fixture(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'financas-http-'));
  const dataDir = join(directory, 'data');
  const staticDir = join(directory, 'public');
  await mkdir(staticDir);
  await writeFile(join(staticDir, 'index.html'), '<!doctype html><title>Finanças</title>');
  await writeFile(join(staticDir, 'app.mjs'), 'export const ready = true;');
  await writeFile(join(directory, 'private.txt'), 'outside-public-folder');
  const servers = [];
  async function start() {
    const server = await startServer({ dataDir, staticDir, host: '127.0.0.1', port: 0,
      databaseURL: '', authSecret: AUTH_SECRET, authBaseURL: undefined, ...options });
    servers.push(server);
    return { server, url: `http://127.0.0.1:${server.address().port}` };
  }
  t.after(async () => {
    for (const server of servers) if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  return { ...await start(), start, dataDir, staticDir };
}

async function authRequest(url, path, body, cookie = '') {
  return fetch(`${url}/api/auth/${path}`, { method: 'POST', headers: writeHeaders(url, cookie), body: JSON.stringify(body) });
}
async function signUp(url, name = 'Ana', address = email()) {
  const response = await authRequest(url, 'sign-up/email', { name, email: address, password: PASSWORD });
  assert.equal(response.status, 200, await response.clone().text());
  const body = await response.json();
  const cookie = cookies(response);
  assert.ok(cookie.includes('finance.session_token='));
  accountIDs.set(cookie, body.user.id);
  return { ...body, cookie, email: address, response };
}
async function signIn(url, address, password = PASSWORD) {
  const response = await authRequest(url, 'sign-in/email', { email: address, password });
  const cookie = cookies(response);
  if (response.status === 200 && cookie) accountIDs.set(cookie, (await response.clone().json()).user.id);
  return { response, cookie };
}
async function createProfile(url, name = 'Ana', initialSalary = undefined, account = undefined) {
  const owner = account ?? await signUp(url);
  const response = await fetch(`${url}/api/profiles`, {
    method: 'POST', headers: writeHeaders(url, owner.cookie),
    body: JSON.stringify({ name, ...(initialSalary === undefined ? {} : { initialSalary }) }),
  });
  assert.equal(response.status, 201, await response.clone().text());
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return { ...await response.json(), cookie: owner.cookie, account: owner };
}
async function putProfile(url, cookie, profile, revision) {
  return fetch(`${url}/api/profile`, { method: 'PUT', headers: writeHeaders(url, cookie), body: JSON.stringify({ profile, revision }) });
}
async function getProfile(url, cookie) {
  return fetch(`${url}/api/profile`, { headers: authorized(cookie) });
}

async function insertLegacy(dataDir, name = 'Perfil antigo') {
  const store = createSQLiteStore(dataDir);
  const profile = findOrCreateProfile(createEmptyState(), name);
  const token = randomBytes(32).toString('base64url');
  const hash = createHash('sha256').update(token).digest('hex');
  try {
    await store.insert(profile, hash);
    profile.displayName = 'Histórico preservado';
    await store.update(profile, hash, 1);
  } finally { store.close(); }
  return { profile, token, hash };
}

function ageSessions(dataDir, userId, ageMs, oldSevenDayExpiry = false) {
  const database = new DatabaseSync(join(dataDir, 'financas.sqlite'));
  try {
    database.prepare('UPDATE finance_auth_session SET updatedAt = ? WHERE userId = ?').run(Date.now() - ageMs, userId);
    if (oldSevenDayExpiry) database.prepare('UPDATE finance_auth_session SET expiresAt = ? WHERE userId = ?').run(Date.now() + 7 * 86400000, userId);
    return database.prepare('SELECT updatedAt, expiresAt FROM finance_auth_session WHERE userId = ?').get(userId);
  } finally { database.close(); }
}

test('idle expiration blocks reads, writes, reload and heartbeat; original password restores the existing salary', async t => {
  const { url, dataDir } = await fixture(t);
  const created = await createProfile(url, 'Ana', { amount: 300000, date: '2026-10-08' });
  ageSessions(dataDir, created.account.user.id, 300001, true);
  assert.equal((await getProfile(url, created.cookie)).status, 401);
  assert.equal((await putProfile(url, created.cookie, created.profile, created.revision)).status, 401);
  const reload = await fetch(`${url}/api/auth/get-session?disableRefresh=false`, { headers: authorized(created.cookie) });
  assert.equal(await reload.json(), null);
  const heartbeat = await fetch(`${url}/api/session/activity`, { method: 'POST', headers: writeHeaders(url, created.cookie), body: '{}' });
  assert.equal(heartbeat.status, 401);
  const change = await authRequest(url, 'change-password', { currentPassword: PASSWORD, newPassword: 'AnotherPassword123!' }, created.cookie);
  assert.equal(change.status, 401);
  assert.equal((await signIn(url, created.account.email, 'IncorrectPassword123!')).response.status, 401);
  const unlocked = await signIn(url, created.account.email);
  assert.equal(unlocked.response.status, 200);
  const restored = await (await getProfile(url, unlocked.cookie)).json();
  assert.deepEqual(restored.profile, created.profile);
  assert.equal(restored.revision, created.revision);
});

test('background polling and session restore never refresh; remaining budget survives reload', async t => {
  const { url, dataDir } = await fixture(t);
  const created = await createProfile(url);
  const aged = ageSessions(dataDir, created.account.user.id, 280000);
  for (let n = 0; n < 3; n++) assert.equal((await getProfile(url, created.cookie)).status, 200);
  const response = await fetch(`${url}/api/auth/get-session`, { headers: authorized(created.cookie) });
  const session = await response.json();
  assert.equal(session.user.id, created.account.user.id);
  assert.ok(session.idleRemainingMs > 15000 && session.idleRemainingMs <= 20000);
  assert.equal('session' in session, false); assert.equal('token' in session, false);
  assert.equal(response.headers.getSetCookie().length, 0);
  const database = new DatabaseSync(join(dataDir, 'financas.sqlite'));
  try { assert.equal(database.prepare('SELECT updatedAt FROM finance_auth_session WHERE userId = ?').get(created.account.user.id).updatedAt, aged.updatedAt); }
  finally { database.close(); }
});

test('activity renews the cookie only for a live session with correct account, origin and empty JSON body', async t => {
  const { url, dataDir } = await fixture(t);
  const account = await signUp(url);
  ageSessions(dataDir, account.user.id, 120000);
  const activity = (headers = {}, body = '{}', method = 'POST') => fetch(`${url}/api/session/activity`, { method, headers: writeHeaders(url, account.cookie, headers), ...(method === 'GET' ? {} : { body }) });
  assert.equal((await activity({ Origin: 'https://foreign.example' })).status, 403);
  assert.equal((await activity({ 'X-Finance-Account': 'another-account' })).status, 401);
  assert.equal((await activity({}, '{"value":1}')).status, 400);
  assert.equal((await activity({}, '{}', 'GET')).status, 405);
  const response = await activity();
  assert.equal(response.status, 200, await response.clone().text());
  const result = await response.json();
  assert.ok(result.idleRemainingMs > 295000 && result.idleRemainingMs <= 300000);
  const cookie = response.headers.getSetCookie().find(value => value.startsWith('finance.session_token='));
  assert.match(cookie, /HttpOnly/i); assert.match(cookie, /Max-Age=300/i);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const database = new DatabaseSync(join(dataDir, 'financas.sqlite'));
  try {
    const row = database.prepare('SELECT updatedAt, expiresAt FROM finance_auth_session WHERE userId = ?').get(account.user.id);
    assert.ok(new Date(row.updatedAt).getTime() > Date.now() - 5000);
    assert.ok(new Date(row.expiresAt).getTime() <= Date.now() + 300000);
  } finally { database.close(); }
});

test('repeated incorrect unlock passwords are rate limited by the existing authentication service', async t => {
  const { url } = await fixture(t);
  const account = await signUp(url);
  const statuses = [];
  for (let n = 0; n < 6; n++) statuses.push((await signIn(url, account.email, 'Incorrect-password-123')).response.status);
  assert.ok(statuses.includes(401)); assert.equal(statuses.at(-1), 429);
});

test('email/password registration starts a private session without verification and asks for profile only once', async t => {
  const { url, dataDir } = await fixture(t);
  const account = await signUp(url, 'Ana');
  assert.equal(account.user.email, account.email);
  assert.equal(account.user.emailVerified, false);
  const cookieHeader = account.response.headers.getSetCookie().find(value => value.startsWith('finance.session_token='));
  assert.match(cookieHeader, /HttpOnly/i);
  assert.match(cookieHeader, /SameSite=Lax/i);
  assert.match(cookieHeader, /Path=\//i);
  assert.equal((await getProfile(url, account.cookie)).status, 404);
  const session = await fetch(`${url}/api/auth/get-session`, { headers: authorized(account.cookie) });
  assert.equal(session.status, 200);
  assert.equal((await session.json()).user.id, account.user.id);
  const wrong = await signIn(url, account.email, 'WrongPassword123!');
  assert.equal(wrong.response.status, 401);
  assert.equal(wrong.cookie, '');
  const correct = await signIn(url, account.email);
  assert.equal(correct.response.status, 200);
  assert.ok(correct.cookie);
  const duplicate = await authRequest(url, 'sign-up/email', { name: 'Outra pessoa', email: account.email, password: PASSWORD });
  assert.ok([400, 422].includes(duplicate.status));
  const database = new DatabaseSync(join(dataDir, 'financas.sqlite'), { readOnly: true });
  try {
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM finance_auth_user').get().count, 1);
    const stored = database.prepare('SELECT password FROM finance_auth_account').get();
    assert.equal(typeof stored.password, 'string');
    assert.notEqual(stored.password, PASSWORD);
    assert.equal(stored.password.includes(PASSWORD), false);
  } finally { database.close(); }
});

test('a new profile is empty and accessible only through its account cookie', async t => {
  const { url, dataDir } = await fixture(t);
  const created = await createProfile(url, '  Ana   Maria ');
  assert.equal(created.profile.name, 'Ana Maria');
  assert.equal(created.revision, 1);
  assert.equal(Object.hasOwn(created, 'accessToken'), false);
  assert.equal(created.profile.transactions.length, 0);
  assert.equal(created.profile.recurrences.length, 0);
  const response = await getProfile(url, created.cookie);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { profile: created.profile, revision: 1 });
  const database = new DatabaseSync(join(dataDir, 'financas.sqlite'), { readOnly: true });
  try {
    const row = database.prepare('SELECT * FROM profiles').get();
    assert.equal(row.token_hash.length, 64);
    assert.equal(row.owner_user_id, created.account.user.id);
    assert.equal(JSON.stringify(row).includes(created.cookie), false);
  } finally { database.close(); }
});

test('initial salary is atomic and repeating setup or login never adds it again', async t => {
  const { url, dataDir } = await fixture(t);
  const created = await createProfile(url, 'Ana', { amount: 347850, date: '2026-10-06' });
  assert.equal(created.revision, 1);
  assert.equal(created.profile.transactions.length, 1);
  const salary = created.profile.transactions[0];
  assert.equal(salary.description, 'Salário');
  assert.equal(salary.type, 'income');
  assert.equal(salary.amount, 347850);
  assert.equal(salary.date, '2026-10-06');
  assert.equal(salary.status, 'paid');
  assert.equal(salary.recurrenceId, null);
  assert.equal(salary.occurrence, null);
  assert.equal(created.profile.categories.find(category => category.id === salary.categoryId).name, 'Salário');
  for (let index = 0; index < 3; index += 1) {
    const retry = await fetch(`${url}/api/profiles`, { method: 'POST', headers: writeHeaders(url, created.cookie),
      body: JSON.stringify({ name: 'Nome de tentativa', initialSalary: { amount: 999, date: '2026-10-07' } }) });
    assert.equal(retry.status, 200);
    assert.deepEqual(await retry.json(), { profile: created.profile, revision: 1 });
  }
  const returning = await signIn(url, created.account.email);
  assert.equal(returning.response.status, 200);
  const returned = await (await getProfile(url, returning.cookie)).json();
  assert.equal(returned.profile.transactions.length, 1);
  assert.equal(returned.profile.transactions[0].id, salary.id);
  assert.equal(returned.revision, 1);
  const database = new DatabaseSync(join(dataDir, 'financas.sqlite'), { readOnly: true });
  try {
    const row = database.prepare('SELECT revision, data FROM profiles').get();
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM profiles').get().count, 1);
    assert.equal(row.revision, 1);
    assert.deepEqual(JSON.parse(row.data), created.profile);
  } finally { database.close(); }
});

test('zero salary creates no transaction but still requires a real calendar date', async t => {
  const { url } = await fixture(t);
  const account = await signUp(url);
  const invalid = await fetch(`${url}/api/profiles`, { method: 'POST', headers: writeHeaders(url, account.cookie),
    body: JSON.stringify({ name: 'Data impossível', initialSalary: { amount: 0, date: '2026-02-29' } }) });
  assert.equal(invalid.status, 400);
  const created = await createProfile(url, 'Sem salário', { amount: 0, date: '2024-02-29' }, account);
  assert.equal(created.profile.transactions.length, 0);
  assert.equal(created.revision, 1);
});

test('invalid initial salaries never insert a financial profile', async t => {
  const { url, dataDir } = await fixture(t);
  const account = await signUp(url);
  const valid = { amount: 500000, date: '2026-10-06' };
  const invalid = [null, [], {}, { amount: 1 }, { date: valid.date },
    { ...valid, amount: -1 }, { ...valid, amount: 1.5 }, { ...valid, amount: '100' },
    { ...valid, amount: null }, { ...valid, amount: 1_000_000_000_001 },
    { ...valid, date: '2026-02-29' }, { ...valid, date: '2026-04-31' },
    { ...valid, date: '1899-12-31' }, { ...valid, date: '10000-01-01' },
    { ...valid, date: '2026-10-06T00:00:00Z' }, { ...valid, date: 20261006 },
    { ...valid, status: 'paid' }, { ...valid, accessToken: 'secret' },
    JSON.parse('{"amount":100,"date":"2026-10-06","__proto__":{"polluted":true}}')];
  await fetch(`${url}/api/health`);
  const database = new DatabaseSync(join(dataDir, 'financas.sqlite'), { readOnly: true });
  try {
    for (const initialSalary of invalid) {
      const response = await fetch(`${url}/api/profiles`, { method: 'POST', headers: writeHeaders(url, account.cookie),
        body: JSON.stringify({ name: 'Não inserir', initialSalary }) });
      assert.equal(response.status, 400, JSON.stringify(initialSalary));
      assert.equal(database.prepare('SELECT COUNT(*) AS count FROM profiles').get().count, 0);
    }
    assert.equal({}.polluted, undefined);
    await createProfile(url, 'Válido após erros', { amount: 1_000_000_000_000, date: '9999-12-31' }, account);
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM profiles').get().count, 1);
  } finally { database.close(); }
});

test('family accounts with the same name remain isolated and cannot alter another account profile', async t => {
  const { url } = await fixture(t);
  const first = await createProfile(url, 'Ana');
  const second = await createProfile(url, 'Ana');
  assert.notEqual(first.profile.id, second.profile.id);
  assert.notEqual(first.account.user.id, second.account.user.id);
  first.profile.displayName = 'Ana principal';
  assert.equal((await putProfile(url, first.cookie, first.profile, 1)).status, 200);
  assert.deepEqual(await (await getProfile(url, second.cookie)).json(), { profile: second.profile, revision: 1 });
  assert.equal((await putProfile(url, first.cookie, second.profile, 2)).status, 403);
  const tampered = first.cookie.slice(0, -1) + (first.cookie.endsWith('a') ? 'b' : 'a');
  assert.equal((await getProfile(url, tampered)).status, 401);
});

test('a cookie switched in another tab cannot read, create or change the expected account', async t => {
  const { url } = await fixture(t);
  const first = await createProfile(url, 'Conta original', { amount: 300000, date: '2026-10-07' });
  const second = await signUp(url);
  assert.equal((await fetch(`${url}/api/profile`, { headers: { Cookie: first.cookie } })).status, 401);
  const switched = writeHeaders(url, second.cookie, { 'X-Finance-Account': first.account.user.id });
  assert.equal((await fetch(`${url}/api/profile`, { headers: switched })).status, 401);
  assert.equal((await fetch(`${url}/api/profiles`, { method: 'POST', headers: switched,
    body: JSON.stringify({ name: 'Não criar na conta errada', initialSalary: { amount: 12345, date: '2026-10-07' } }) })).status, 401);
  assert.equal((await fetch(`${url}/api/profile`, { method: 'PUT', headers: switched,
    body: JSON.stringify({ profile: { ...first.profile, displayName: 'Não modificar' }, revision: 1 }) })).status, 401);
  assert.equal((await fetch(`${url}/api/profile/claim`, { method: 'POST', headers: switched,
    body: JSON.stringify({ legacyToken: 'a'.repeat(43) }) })).status, 401);
  assert.equal((await getProfile(url, second.cookie)).status, 404);
  assert.deepEqual(await (await getProfile(url, first.cookie)).json(), { profile: first.profile, revision: 1 });
});
test('independent email/password sessions synchronize financial changes', async t => {
  const { url } = await fixture(t);
  const created = await createProfile(url);
  const secondSession = await signIn(url, created.account.email);
  assert.equal(secondSession.response.status, 200);
  const clientOne = await (await getProfile(url, created.cookie)).json();
  addTransaction(clientOne.profile, { description: 'Mercado', type: 'expense', amount: 18450, date: '2026-10-05',
    categoryId: clientOne.profile.categories.find(category => category.name === 'Alimentação').id, status: 'paid' });
  assert.equal((await putProfile(url, created.cookie, clientOne.profile, clientOne.revision)).status, 200);
  const clientTwo = await (await getProfile(url, secondSession.cookie)).json();
  assert.equal(clientTwo.revision, 2);
  assert.equal(clientTwo.profile.transactions[0].description, 'Mercado');
  assert.equal(clientTwo.profile.transactions[0].amount, 18450);
});

test('a stale revision cannot overwrite another device’s changes', async t => {
  const { url } = await fixture(t);
  const created = await createProfile(url);
  const first = { ...created.profile, displayName: 'Primeiro aparelho' };
  const stale = { ...created.profile, displayName: 'Versão antiga' };
  assert.equal((await putProfile(url, created.cookie, first, 1)).status, 200);
  const conflict = await putProfile(url, created.cookie, stale, 1);
  assert.equal(conflict.status, 409);
  const current = await conflict.json();
  assert.equal(current.revision, 2);
  assert.equal(current.profile.displayName, 'Primeiro aparelho');
  assert.equal((await (await getProfile(url, created.cookie)).json()).profile.displayName, 'Primeiro aparelho');
});

test('simultaneous saves of one revision allow only one update', async t => {
  const { url } = await fixture(t);
  const created = await createProfile(url);
  const responses = await Promise.all(['Celular', 'Computador'].map(displayName => putProfile(url, created.cookie, { ...created.profile, displayName }, 1)));
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
  assert.equal((await (await getProfile(url, created.cookie)).json()).revision, 2);
});

test('invalid financial data cannot change a profile or include credentials in its backup', async t => {
  const { url } = await fixture(t);
  const created = await createProfile(url);
  for (const profile of [{ ...created.profile, accessToken: 'secret' }, { ...created.profile, password: PASSWORD },
    { ...created.profile, sessionToken: created.cookie }, { ...created.profile, name: '' },
    { ...created.profile, categories: [], transactions: [{ amount: -100 }] }]) {
    assert.equal((await putProfile(url, created.cookie, profile, 1)).status, 400);
  }
  for (const revision of [0, -1, 1.5, '1', null]) assert.equal((await putProfile(url, created.cookie, created.profile, revision)).status, 400);
  assert.deepEqual(await (await getProfile(url, created.cookie)).json(), { profile: created.profile, revision: 1 });
});

test('accounts, cookies and completed profile survive a server restart', async t => {
  const fixtureData = await fixture(t);
  const created = await createProfile(fixtureData.url, 'Ana', { amount: 300000, date: '2026-10-07' });
  created.profile.displayName = 'Ana persistida';
  assert.equal((await putProfile(fixtureData.url, created.cookie, created.profile, 1)).status, 200);
  await new Promise(resolve => fixtureData.server.close(resolve));
  const restarted = await fixtureData.start();
  assert.deepEqual(await (await getProfile(restarted.url, created.cookie)).json(), { profile: created.profile, revision: 2 });
  const returning = await signIn(restarted.url, created.account.email);
  assert.equal(returning.response.status, 200);
  const response = await getProfile(restarted.url, returning.cookie);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).profile.transactions.length, 1);
});

test('logout revokes the saved session cookie', async t => {
  const { url } = await fixture(t);
  const created = await createProfile(url);
  const response = await authRequest(url, 'sign-out', {}, created.cookie);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('set-cookie'), /Max-Age=0/i);
  assert.equal((await getProfile(url, created.cookie)).status, 401);
  const session = await fetch(`${url}/api/auth/get-session`, { headers: authorized(created.cookie) });
  assert.equal(await session.json(), null);
  const returning = await signIn(url, created.account.email);
  assert.equal(returning.response.status, 200);
  assert.equal((await getProfile(url, returning.cookie)).status, 200);
});

test('Bearer tokens, names and URL parameters never replace account authentication', async t => {
  const { url, dataDir } = await fixture(t);
  const legacy = await insertLegacy(dataDir);
  for (const headers of [{}, { Authorization: `Bearer ${legacy.token}` }, { Authorization: legacy.token }]) {
    assert.equal((await fetch(`${url}/api/profile`, { headers })).status, 401);
  }
  assert.equal((await fetch(`${url}/api/profiles`, { method: 'POST', headers: { Origin: url, 'Content-Type': 'application/json' }, body: '{"name":"Ana"}' })).status, 401);
  for (const query of ['name=Ana', `key=${legacy.token}`, `token=${legacy.token}`, `accessToken=${legacy.token}`]) {
    const response = await fetch(`${url}/api/profile?${query}`);
    assert.equal(response.status, 400);
    assert.equal((await response.text()).includes(legacy.token), false);
  }
  assert.equal((await fetch(`${url}/api/profiles`)).status, 405);
});

test('financial writes and authentication reject foreign or missing Origin', async t => {
  const { url } = await fixture(t);
  const created = await createProfile(url);
  for (const origin of ['https://attacker.example', undefined]) {
    const headers = authorized(created.cookie, { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) });
    for (const [path, method, body] of [
      ['/api/profile', 'PUT', { profile: { ...created.profile, name: 'Modificado' }, revision: 1 }],
      ['/api/profiles', 'POST', { name: 'Intruso' }], ['/api/profile/claim', 'POST', { legacyToken: 'a'.repeat(43) }],
      ['/api/auth/sign-in/email', 'POST', { email: created.account.email, password: PASSWORD }],
      ['/api/auth/sign-out', 'POST', {}],
    ]) assert.equal((await fetch(`${url}${path}`, { method, headers, body: JSON.stringify(body) })).status, 403);
  }
  assert.deepEqual(await (await getProfile(url, created.cookie)).json(), { profile: created.profile, revision: 1 });
});

test('legacy history is linked only after login, preserves data and revokes link access', async t => {
  const { url, dataDir } = await fixture(t);
  const legacy = await insertLegacy(dataDir);
  const body = JSON.stringify({ legacyToken: legacy.token });
  assert.equal((await fetch(`${url}/api/profile/claim`, { method: 'POST', headers: { Origin: url, 'Content-Type': 'application/json' }, body })).status, 401);
  const account = await signUp(url);
  const claim = await fetch(`${url}/api/profile/claim`, { method: 'POST', headers: writeHeaders(url, account.cookie), body });
  assert.equal(claim.status, 200);
  assert.deepEqual(await claim.json(), { profile: legacy.profile, revision: 2 });
  assert.deepEqual(await (await getProfile(url, account.cookie)).json(), { profile: legacy.profile, revision: 2 });
  const repeat = await fetch(`${url}/api/profile/claim`, { method: 'POST', headers: writeHeaders(url, account.cookie), body });
  assert.equal(repeat.status, 200);
  const another = await signUp(url);
  const denied = await fetch(`${url}/api/profile/claim`, { method: 'POST', headers: writeHeaders(url, another.cookie), body });
  assert.equal(denied.status, 422);
  assert.equal((await getProfile(url, another.cookie)).status, 404);
  assert.equal((await fetch(`${url}/api/profile`, { headers: { Authorization: `Bearer ${legacy.token}` } })).status, 401);
  const database = new DatabaseSync(join(dataDir, 'financas.sqlite'), { readOnly: true });
  try {
    const row = database.prepare('SELECT token_hash, owner_user_id FROM profiles WHERE id = ?').get(legacy.profile.id);
    assert.equal(row.owner_user_id, account.user.id);
    assert.notEqual(row.token_hash, legacy.hash);
  } finally { database.close(); }
});

test('linking history cannot overwrite an already completed account profile', async t => {
  const { url, dataDir } = await fixture(t);
  const created = await createProfile(url, 'Perfil da conta', { amount: 12345, date: '2026-10-07' });
  const legacy = await insertLegacy(dataDir);
  const claim = await fetch(`${url}/api/profile/claim`, { method: 'POST', headers: writeHeaders(url, created.cookie), body: JSON.stringify({ legacyToken: legacy.token }) });
  assert.equal(claim.status, 422);
  assert.deepEqual(await (await getProfile(url, created.cookie)).json(), { profile: created.profile, revision: 1 });
  const database = new DatabaseSync(join(dataDir, 'financas.sqlite'), { readOnly: true });
  try { assert.equal(database.prepare('SELECT owner_user_id FROM profiles WHERE token_hash = ?').get(legacy.hash).owner_user_id, null); }
  finally { database.close(); }
});

test('static assets retain MIME, HEAD support and private path isolation', async t => {
  const { url } = await fixture(t);
  const page = await fetch(url);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Finanças/);
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.match(page.headers.get('content-security-policy'), /style-src 'self'; style-src-attr 'unsafe-inline'/);
  assert.match(page.headers.get('content-security-policy'), /script-src 'self';/);
  assert.match((await fetch(`${url}/app.mjs`)).headers.get('content-type'), /^text\/javascript/);
  const head = await fetch(`${url}/app.mjs`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.ok(Number(head.headers.get('content-length')) > 0);
  assert.equal(await head.text(), '');
  for (const path of ['/missing.html', '/../private.txt', '/%2e%2e%2fprivate.txt', '/.env', '/%5c..%5cprivate.txt', '/%00']) {
    const response = await fetch(`${url}${path}`);
    assert.ok([400, 403, 404].includes(response.status), `${path}: ${response.status}`);
    assert.equal((await response.text()).includes('outside-public-folder'), false);
  }
});

test('health, methods, malformed JSON and both declared/chunked body limits are handled', async t => {
  const { url } = await fixture(t, { maxBodyBytes: 1_024 });
  const health = await fetch(`${url}/api/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true });
  assert.equal((await fetch(`${url}/api/health`, { method: 'POST' })).status, 405);
  assert.equal((await fetch(`${url}/api/unknown`)).status, 404);
  const account = await signUp(url);
  assert.equal((await fetch(`${url}/api/profiles`, { method: 'POST', headers: authorized(account.cookie, { Origin: url }), body: '{}' })).status, 415);
  assert.equal((await fetch(`${url}/api/profiles`, { method: 'POST', headers: writeHeaders(url, account.cookie), body: '{' })).status, 400);
  assert.equal((await fetch(`${url}/api/profiles`, { method: 'POST', headers: writeHeaders(url, account.cookie), body: JSON.stringify({ name: 'Ana', token: 'hidden' }) })).status, 400);
  const oversized = await fetch(`${url}/api/profiles`, { method: 'POST', headers: writeHeaders(url, account.cookie), body: JSON.stringify({ name: 'a'.repeat(2_048) }) });
  assert.equal(oversized.status, 413);
  const chunked = await fetch(`${url}/api/profiles`, { method: 'POST', headers: writeHeaders(url, account.cookie), duplex: 'half', body: Readable.from(['{"name":"', 'a'.repeat(2_048), '"}']) });
  assert.equal(chunked.status, 413);
  const authOversized = await authRequest(url, 'sign-up/email', { name: 'a'.repeat(17_000), email: email(), password: PASSWORD });
  assert.equal(authOversized.status, 413);
  assert.equal((await fetch(`${url}/api/auth/reset-password`)).status, 404);
});

test('valid financial payloads above the former 2.5 MB limit still synchronize locally', async t => {
  const { url } = await fixture(t);
  const created = await createProfile(url);
  const expenseCategory = created.profile.categories.find(category => category.type === 'expense');
  for (let index = 0; index < 9_000; index += 1) created.profile.transactions.push({
    id: `transaction_bulk_${index}`, description: `Registro ${index} ${'a'.repeat(100)}`,
    type: 'expense', amount: 100, date: '2026-10-05', categoryId: expenseCategory.id,
    status: 'paid', recurrenceId: null, occurrence: null,
  });
  const length = Buffer.byteLength(JSON.stringify({ profile: created.profile, revision: 1 }));
  assert.ok(length > 2_500_000);
  assert.ok(length < 12_000_000);
  const response = await putProfile(url, created.cookie, created.profile, 1);
  assert.equal(response.status, 200);
  const saved = await response.json();
  assert.equal(saved.revision, 2);
  assert.equal(saved.profile.transactions.length, 9_000);
});
