import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { startServer } from '../server.mjs';
import { addTransaction } from '../dist/model.mjs';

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
    const server = await startServer({ dataDir, staticDir, host: '127.0.0.1', port: 0, ...options });
    servers.push(server);
    return { server, url: `http://127.0.0.1:${server.address().port}` };
  }
  t.after(async () => {
    for (const server of servers) if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  return { ...await start(), start, dataDir, staticDir };
}

async function createProfile(url, name = 'Ana', initialSalary = undefined) {
  const response = await fetch(`${url}/api/profiles`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, ...(initialSalary === undefined ? {} : { initialSalary }) }),
  });
  assert.equal(response.status, 201);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response.json();
}

function authorized(token, extra = {}) { return { Authorization: `Bearer ${token}`, ...extra }; }
async function putProfile(url, token, profile, revision) {
  return fetch(`${url}/api/profile`, {
    method: 'PUT', headers: authorized(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ profile, revision }),
  });
}

test('a profile is empty, stored privately, and readable with its personal token', async t => {
  const { url, dataDir } = await fixture(t);
  const created = await createProfile(url, '  Ana   Maria ');
  assert.equal(created.profile.name, 'Ana Maria');
  assert.equal(created.revision, 1);
  assert.equal(created.accessToken.length, 43);
  assert.equal(created.profile.transactions.length, 0);
  assert.equal(created.profile.recurrences.length, 0);
  const response = await fetch(`${url}/api/profile`, { headers: authorized(created.accessToken) });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { profile: created.profile, revision: 1 });
  const database = new DatabaseSync(join(dataDir, 'financas.sqlite'), { readOnly: true });
  try {
    const row = database.prepare('SELECT * FROM profiles').get();
    assert.equal(row.token_hash.length, 64);
    assert.equal(JSON.stringify(row).includes(created.accessToken), false);
  } finally { database.close(); }
});

test('profile and received initial salary are stored atomically in the first revision', async t => {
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
  const database = new DatabaseSync(join(dataDir, 'financas.sqlite'), { readOnly: true });
  try {
    const row = database.prepare('SELECT revision, data FROM profiles').get();
    assert.equal(row.revision, 1);
    assert.deepEqual(JSON.parse(row.data), created.profile);
  } finally { database.close(); }
  for (let index = 0; index < 3; index += 1) {
    const returned = await fetch(`${url}/api/profile`, { headers: authorized(created.accessToken) }).then(response => response.json());
    assert.equal(returned.profile.transactions.length, 1);
    assert.equal(returned.profile.transactions[0].id, salary.id);
    assert.equal(returned.revision, 1);
  }
});

test('zero initial salary creates an empty profile but still requires a real calendar date', async t => {
  const { url } = await fixture(t);
  const created = await createProfile(url, 'Sem salário', { amount: 0, date: '2024-02-29' });
  assert.equal(created.profile.transactions.length, 0);
  assert.equal(created.revision, 1);
  const response = await fetch(`${url}/api/profiles`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Data impossível', initialSalary: { amount: 0, date: '2026-02-29' } }),
  });
  assert.equal(response.status, 400);
});

test('invalid initial salaries reject creation before any profile is inserted', async t => {
  const { url, dataDir } = await fixture(t);
  const valid = { amount: 500000, date: '2026-10-06' };
  const invalid = [
    null, [], {}, { amount: 1 }, { date: valid.date },
    { ...valid, amount: -1 }, { ...valid, amount: 1.5 }, { ...valid, amount: '100' },
    { ...valid, amount: null }, { ...valid, amount: 1_000_000_000_001 },
    { ...valid, date: '2026-02-29' }, { ...valid, date: '2026-04-31' },
    { ...valid, date: '1899-12-31' }, { ...valid, date: '10000-01-01' },
    { ...valid, date: '2026-10-06T00:00:00Z' }, { ...valid, date: 20261006 },
    { ...valid, status: 'paid' }, { ...valid, accessToken: 'secret' },
    JSON.parse('{"amount":100,"date":"2026-10-06","__proto__":{"polluted":true}}'),
  ];
  await fetch(`${url}/api/health`);
  const database = new DatabaseSync(join(dataDir, 'financas.sqlite'), { readOnly: true });
  try {
    for (const initialSalary of invalid) {
      const response = await fetch(`${url}/api/profiles`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Não inserir', initialSalary }),
      });
      assert.equal(response.status, 400, JSON.stringify(initialSalary));
      assert.equal(database.prepare('SELECT COUNT(*) AS count FROM profiles').get().count, 0);
    }
    assert.equal({}.polluted, undefined);
    await createProfile(url, 'Válido após erros', { amount: 1_000_000_000_000, date: '9999-12-31' });
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM profiles').get().count, 1);
  } finally { database.close(); }
});

test('same-name family profiles have independent ownership and data', async t => {
  const { url } = await fixture(t);
  const first = await createProfile(url, 'Ana');
  const second = await createProfile(url, 'Ana');
  assert.notEqual(first.profile.id, second.profile.id);
  assert.notEqual(first.accessToken, second.accessToken);
  first.profile.displayName = 'Ana principal';
  assert.equal((await putProfile(url, first.accessToken, first.profile, 1)).status, 200);
  const other = await fetch(`${url}/api/profile`, { headers: authorized(second.accessToken) });
  assert.deepEqual(await other.json(), { profile: second.profile, revision: 1 });
  assert.equal((await putProfile(url, first.accessToken, second.profile, 2)).status, 403);
});

test('independent clients with the same token see synchronized financial changes', async t => {
  const { url } = await fixture(t);
  const created = await createProfile(url);
  const clientOne = await fetch(`${url}/api/profile`, { headers: authorized(created.accessToken) }).then(response => response.json());
  addTransaction(clientOne.profile, {
    description: 'Mercado', type: 'expense', amount: 18450, date: '2026-10-05',
    categoryId: clientOne.profile.categories.find(category => category.name === 'Alimentação').id, status: 'paid',
  });
  const saved = await putProfile(url, created.accessToken, clientOne.profile, clientOne.revision);
  assert.equal(saved.status, 200);
  const clientTwo = await fetch(`${url}/api/profile`, { headers: authorized(created.accessToken) }).then(response => response.json());
  assert.equal(clientTwo.revision, 2);
  assert.equal(clientTwo.profile.transactions[0].description, 'Mercado');
  assert.equal(clientTwo.profile.transactions[0].amount, 18450);
});

test('a stale revision cannot overwrite changes from another device', async t => {
  const { url } = await fixture(t);
  const created = await createProfile(url);
  const first = structuredClone(created.profile);
  const stale = structuredClone(created.profile);
  first.displayName = 'Primeiro aparelho';
  stale.displayName = 'Versão antiga';
  assert.equal((await putProfile(url, created.accessToken, first, 1)).status, 200);
  const conflict = await putProfile(url, created.accessToken, stale, 1);
  assert.equal(conflict.status, 409);
  const current = await conflict.json();
  assert.equal(current.revision, 2);
  assert.equal(current.profile.displayName, 'Primeiro aparelho');
  const response = await fetch(`${url}/api/profile`, { headers: authorized(created.accessToken) });
  assert.equal((await response.json()).profile.displayName, 'Primeiro aparelho');
});

test('simultaneous saves of one revision allow only one update', async t => {
  const { url } = await fixture(t);
  const created = await createProfile(url);
  const versions = ['Celular', 'Computador'].map(displayName => ({ ...created.profile, displayName }));
  const responses = await Promise.all(versions.map(profile => putProfile(url, created.accessToken, profile, 1)));
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
  const current = await fetch(`${url}/api/profile`, { headers: authorized(created.accessToken) }).then(response => response.json());
  assert.equal(current.revision, 2);
});

test('invalid data cannot change a profile or smuggle credentials into its backup', async t => {
  const { url } = await fixture(t);
  const created = await createProfile(url);
  for (const profile of [
    { ...created.profile, accessToken: created.accessToken },
    { ...created.profile, name: '' },
    { ...created.profile, categories: [], transactions: [{ amount: -100 }] },
  ]) {
    assert.equal((await putProfile(url, created.accessToken, profile, 1)).status, 400);
  }
  for (const revision of [0, -1, 1.5, '1', null]) {
    assert.equal((await putProfile(url, created.accessToken, created.profile, revision)).status, 400);
  }
  const current = await fetch(`${url}/api/profile`, { headers: authorized(created.accessToken) }).then(response => response.json());
  assert.deepEqual(current, { profile: created.profile, revision: 1 });
});

test('profiles and tokens survive a server restart', async t => {
  const fixtureData = await fixture(t);
  const created = await createProfile(fixtureData.url);
  created.profile.displayName = 'Ana persistida';
  assert.equal((await putProfile(fixtureData.url, created.accessToken, created.profile, 1)).status, 200);
  await new Promise(resolve => fixtureData.server.close(resolve));
  const restarted = await fixtureData.start();
  const response = await fetch(`${restarted.url}/api/profile`, { headers: authorized(created.accessToken) });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { profile: created.profile, revision: 2 });
});

test('name and URL parameters never grant access to an existing profile', async t => {
  const { url } = await fixture(t);
  const created = await createProfile(url);
  for (const headers of [{}, authorized('x'.repeat(43)), { Authorization: created.accessToken }]) {
    assert.equal((await fetch(`${url}/api/profile`, { headers })).status, 401);
  }
  for (const query of [`name=Ana`, `key=${created.accessToken}`, `token=${created.accessToken}`, `accessToken=${created.accessToken}`]) {
    const response = await fetch(`${url}/api/profile?${query}`);
    assert.equal(response.status, 400);
    assert.equal((await response.text()).includes(created.accessToken), false);
  }
  assert.equal((await fetch(`${url}/api/profiles`)).status, 405);
});

test('static assets have correct MIME, HEAD support, and no access outside dist', async t => {
  const { url } = await fixture(t);
  const page = await fetch(url);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Finanças/);
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.match(page.headers.get('content-security-policy'), /style-src 'self'; style-src-attr 'unsafe-inline'/);
  assert.match(page.headers.get('content-security-policy'), /script-src 'self';/);
  const module = await fetch(`${url}/app.mjs`);
  assert.match(module.headers.get('content-type'), /^text\/javascript/);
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

test('health, malformed requests, allowed methods, and payload limits are handled', async t => {
  const { url } = await fixture(t, { maxBodyBytes: 1_024 });
  const health = await fetch(`${url}/api/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true });
  assert.equal((await fetch(`${url}/api/health`, { method: 'POST' })).status, 405);
  assert.equal((await fetch(`${url}/api/unknown`)).status, 404);
  assert.equal((await fetch(`${url}/api/profiles`, { method: 'POST', body: '{}' })).status, 415);
  assert.equal((await fetch(`${url}/api/profiles`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' })).status, 400);
  assert.equal((await fetch(`${url}/api/profiles`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Ana', token: 'hidden' }) })).status, 400);
  const oversized = await fetch(`${url}/api/profiles`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'a'.repeat(2_048) }),
  });
  assert.equal(oversized.status, 413);
  const chunked = await fetch(`${url}/api/profiles`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, duplex: 'half',
    body: Readable.from(['{"name":"', 'a'.repeat(2_048), '"}']),
  });
  assert.equal(chunked.status, 413);
});

test('valid profile payloads above the former 2.5 MB limit can synchronize', async t => {
  const { url } = await fixture(t);
  const created = await createProfile(url);
  const expenseCategory = created.profile.categories.find(category => category.type === 'expense');
  for (let index = 0; index < 9_000; index += 1) {
    created.profile.transactions.push({
      id: `transaction_bulk_${index}`, description: `Registro ${index} ${'a'.repeat(100)}`,
      type: 'expense', amount: 100, date: '2026-10-05', categoryId: expenseCategory.id,
      status: 'paid', recurrenceId: null, occurrence: null,
    });
  }
  const length = Buffer.byteLength(JSON.stringify({ profile: created.profile, revision: 1 }));
  assert.ok(length > 2_500_000);
  assert.ok(length < 12_000_000);
  const response = await putProfile(url, created.accessToken, created.profile, 1);
  assert.equal(response.status, 200);
  const saved = await response.json();
  assert.equal(saved.revision, 2);
  assert.equal(saved.profile.transactions.length, 9_000);
});
