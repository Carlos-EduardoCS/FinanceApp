import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { startServer } from '../server.mjs';
import { createGmailResetSender } from '../storage/email.mjs';

const EMAIL = 'ana@example.test', PASSWORD = 'Original-password-2026!', NEW_PASSWORD = 'New-password-2026!';
const secret = 'test-only-password-reset-secret-isolated-2026';
const cookieFrom = response => response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');

async function fixture(t, { enabled = true, sender = null } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'aurora-reset-'));
  const messages = [];
  const server = await startServer({ host: '127.0.0.1', port: 0, dataDir: directory, cloud: false, databaseURL: '',
    authSecret: secret, authBaseURL: undefined,
    resetPasswordSender: enabled ? sender ?? (async message => { messages.push(message); }) : null,
  });
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await rm(directory, { recursive: true, force: true }); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const post = (route, body, extra = {}) => fetch(url + route, { method: 'POST',
    headers: { Origin: url, 'Content-Type': 'application/json', ...extra }, body: JSON.stringify(body) });
  const signup = await post('/api/auth/sign-up/email', { name: 'Ana', email: EMAIL, password: PASSWORD });
  assert.equal(signup.status, 200);
  const { user } = await signup.json(), cookie = cookieFrom(signup);
  const headers = { Cookie: cookie, 'X-Finance-Account': user.id };
  const setup = await post('/api/profiles', { name: 'Ana', initialSalary: { amount: 300000, date: '2026-11-30' } }, headers);
  assert.equal(setup.status, 201);
  const profile = await setup.json();
  return { directory, messages, url, post, headers, cookie, user, profile,
    request: (email = EMAIL) => post('/api/auth/request-password-reset', { email }),
    reset: (token, newPassword = NEW_PASSWORD) => post('/api/auth/reset-password', { token, newPassword }),
    token: () => new URL(messages.at(-1).url).hash.slice('#redefinir='.length),
    database(operation) { const db = new DatabaseSync(join(directory, 'financas.sqlite')); try { return operation(db); } finally { db.close(); } },
  };
}

test('reset email uses a fragment, expires in 15 minutes, stores a hashed token and never enumerates accounts', async t => {
  const f = await fixture(t);
  const known = await f.request(), unknown = await f.request('unknown@example.test');
  assert.equal(known.status, 200, await known.clone().text()); assert.equal(unknown.status, 200);
  assert.deepEqual(await known.json(), await unknown.json());
  assert.equal(known.headers.get('cache-control'), 'no-store'); assert.equal(f.messages.length, 1);
  const link = new URL(f.messages[0].url), token = f.token();
  assert.equal(link.origin, f.url); assert.equal(link.pathname, '/'); assert.equal(link.search, '');
  assert.match(token, /^[A-Za-z0-9_-]{24,128}$/); assert.equal(f.messages[0].email, EMAIL);
  const rows = f.database(db => db.prepare('SELECT * FROM finance_auth_verification').all());
  const row = rows.find(row => row.value === f.user.id);
  assert.ok(row); assert.equal(row.identifier.includes(token), false);
  const remaining = new Date(row.expiresAt).getTime() - Date.now();
  assert.ok(remaining > 890000); assert.ok(remaining <= 900000);
  assert.deepEqual(await (await fetch(f.url + '/api/profile', { headers: f.headers })).json(), f.profile);
});

test('reset preserves finances, revokes sessions, rejects replay and requires login with the new password', async t => {
  const f = await fixture(t); await f.request();
  const token = f.token(), response = await f.reset(token);
  assert.equal(response.status, 200, await response.clone().text()); assert.deepEqual(await response.json(), { status: true });
  assert.equal(response.headers.getSetCookie().length, 0);
  assert.equal((await fetch(f.url + '/api/profile', { headers: f.headers })).status, 401);
  assert.equal(await (await fetch(f.url + '/api/auth/get-session', { headers: { Cookie: f.cookie } })).json(), null);
  assert.equal((await f.reset(token)).status, 400);
  assert.equal((await f.post('/api/auth/sign-in/email', { email: EMAIL, password: PASSWORD })).status, 401);
  const login = await f.post('/api/auth/sign-in/email', { email: EMAIL, password: NEW_PASSWORD });
  assert.equal(login.status, 200);
  const restored = await fetch(f.url + '/api/profile', { headers: { ...f.headers, Cookie: cookieFrom(login) } });
  assert.deepEqual(await restored.json(), f.profile);
});

test('expired links cannot change the password; one token cannot win two concurrent resets', async t => {
  const f = await fixture(t); await f.request(); const expired = f.token();
  f.database(db => db.prepare('UPDATE finance_auth_verification SET expiresAt = ?').run(Date.now() - 1));
  assert.equal((await f.reset(expired)).status, 400);
  assert.equal((await f.post('/api/auth/sign-in/email', { email: EMAIL, password: PASSWORD })).status, 200);
  await f.request(); const token = f.token();
  const results = await Promise.all([f.reset(token), f.reset(token, 'Another-password-2026!')]);
  assert.deepEqual(results.map(response => response.status).sort(), [200, 400]);
});

test('recovery enforces methods, origin, JSON limits, allowed fields and body-only tokens', async t => {
  const f = await fixture(t);
  assert.equal((await fetch(f.url + '/api/auth/reset-password')).status, 405);
  assert.equal((await f.post('/api/auth/request-password-reset', { email: EMAIL }, { Origin: 'https://foreign.test' })).status, 403);
  assert.equal((await f.post('/api/auth/request-password-reset', { email: EMAIL, redirectTo: 'https://foreign.test' })).status, 400);
  assert.equal((await f.post('/api/auth/reset-password?token=secret', { token: 'a'.repeat(24), newPassword: NEW_PASSWORD })).status, 400);
  assert.equal((await f.post('/api/auth/request-password-reset', { email: 'x'.repeat(18000) })).status, 413);
  const chunked = await fetch(f.url + '/api/auth/request-password-reset', { method: 'POST', duplex: 'half',
    headers: { Origin: f.url, 'Content-Type': 'application/json' }, body: Readable.from(['{"email":"', 'x'.repeat(18000), '"}']) });
  assert.equal(chunked.status, 413);
  assert.equal(f.messages.length, 0);
});

test('unconfigured recovery fails uniformly and database rate limiting applies to email requests', async t => {
  const disabled = await fixture(t, { enabled: false });
  const known = await disabled.request(), unknown = await disabled.request('unknown@example.test');
  assert.equal(known.status, 503); assert.equal(unknown.status, 503);
  assert.deepEqual(await known.json(), await unknown.json()); assert.equal(disabled.messages.length, 0);
  const f = await fixture(t);
  for (let index = 0; index < 3; index++) assert.equal((await f.request('unknown@example.test')).status, 200);
  assert.equal((await f.request('unknown@example.test')).status, 429); assert.equal(f.messages.length, 0);
});

test('Gmail sender uses a fixed sender and safe message content without exposing credentials', async t => {
  const logs = [];
  t.mock.method(console, 'warn', message => logs.push(message));
  assert.equal(createGmailResetSender({ user: '', password: '' }), null);
  assert.equal(createGmailResetSender({ user: 'test@gmail.com', password: 'normal-password' }), null);
  assert.equal(createGmailResetSender({ user: 'private@example.test', password: 'abcdefghijklmnop' }), null);
  assert.deepEqual(logs, [
    '[aurora-email] Recovery disabled: GMAIL_USER=missing; GMAIL_APP_PASSWORD=missing',
    '[aurora-email] Recovery disabled: GMAIL_USER=valid; GMAIL_APP_PASSWORD=invalid',
    '[aurora-email] Recovery disabled: GMAIL_USER=invalid; GMAIL_APP_PASSWORD=valid',
  ]);
  const messages = [];
  const sender = createGmailResetSender({ user: 'aurora@gmail.com', password: 'abcd efgh ijkl mnop',
    transport: { async sendMail(message) { messages.push(message); } },
  });
  await sender({ email: EMAIL, url: 'https://example.test/#redefinir=token' });
  assert.equal(messages[0].from.address, 'aurora@gmail.com'); assert.equal(messages[0].to.address, EMAIL);
  assert.match(messages[0].text, /15 minutos/); assert.match(messages[0].html, /#b8f34a/);
  assert.equal(JSON.stringify(messages).includes('abcdefghijklmnop'), false);
});

test('delivery errors cannot reveal an account, token, recipient or credential in responses or logs', async t => {
  const logs = [];
  t.mock.method(console, 'error', (...args) => logs.push(args.join(' ')));
  const f = await fixture(t, { sender: async () => { throw new Error('private-recipient@example.test private-app-password'); } });
  const known = await f.request(), unknown = await f.request('unknown@example.test');
  assert.equal(known.status, 200); assert.equal(unknown.status, 200);
  assert.deepEqual(await known.json(), await unknown.json());
  assert.equal(logs.length, 1);
  assert.doesNotMatch(logs[0], /@|private-app-password|redefinir|token/i);
});
