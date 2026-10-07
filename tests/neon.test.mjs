import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { PGlite } from '@electric-sql/pglite';
import { neonConfig } from '@neondatabase/serverless';
import { createNeonStore, validateDatabaseURL } from '../storage/neon.mjs';
import { StorageUnavailableError } from '../storage/errors.mjs';
import { startServer } from '../server.mjs';
import { createEmptyState, findOrCreateProfile, addTransaction, getMonthSummary } from '../dist/model.mjs';
import { readImportRows, snapshotSQLite } from '../scripts/sqlite-import.mjs';

const DATABASE_URL = 'postgresql://test:fake-password@ep-finance-tests.neon.tech/neondb?sslmode=require';
const hash = token => createHash('sha256').update(token).digest('hex');
const profile = name => findOrCreateProfile(createEmptyState(), name);

test('Neon driver and financial API execute real PostgreSQL queries without an external account', async t => {
  const database = new PGlite();
  const previousFetch = neonConfig.fetchFunction;
  const captured = [];
  let unavailable = false;
  neonConfig.fetchFunction = async (_url, options) => {
    const body = JSON.parse(options.body);
    captured.push(body);
    if (unavailable) throw new Error('provider details with fake-password');
    try {
      const result = await database.query(body.query, body.params);
      const fields = result.fields;
      const rows = result.rows.map(row => fields.map(field => {
        const value = row[field.name];
        if (value === null || value === undefined) return null;
        if (field.dataTypeID === 16) return value ? 't' : 'f';
        if ([114, 3802].includes(field.dataTypeID)) return JSON.stringify(value);
        return String(value);
      }));
      return new Response(JSON.stringify({ fields, rows, rowCount: result.rowCount ?? result.affectedRows, command: result.command }), { headers: { 'Content-Type': 'application/json' } });
    } catch (error) {
      return new Response(JSON.stringify({ message: error.message, code: error.code, severity: 'ERROR' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
    }
  };
  t.after(async () => { neonConfig.fetchFunction = previousFetch; await database.close(); });
  const store = createNeonStore(DATABASE_URL);
  await store.migrate();

  await t.test('same-name profiles remain independent; values are bound as SQL parameters', async () => {
    const first = profile("Ana'; DROP TABLE finance_profiles; --");
    const second = profile(first.name);
    const firstToken = randomBytes(32).toString('base64url');
    const secondToken = randomBytes(32).toString('base64url');
    await store.insert(first, hash(firstToken));
    await store.insert(second, hash(secondToken));
    assert.deepEqual(JSON.parse((await store.getByToken(hash(firstToken))).data), first);
    assert.deepEqual(JSON.parse((await store.getByToken(hash(secondToken))).data), second);
    assert.notEqual(first.id, second.id);
    assert.equal(await store.getByToken('f'.repeat(64)), null);
    assert.equal(captured.some(query => query.query.includes(first.name)), false);
    const stored = await database.query('SELECT token_hash FROM finance_profiles');
    assert.equal(JSON.stringify(stored.rows).includes(firstToken), false);
    assert.equal(JSON.stringify(stored.rows).includes(secondToken), false);
  });

  await t.test('concurrent saves accept one revision and retain its financial records', async () => {
    const original = profile('Teste concorrente');
    const tokenHash = hash('concurrency');
    await store.insert(original, tokenHash);
    const versions = ['Celular', 'Computador'].map(displayName => ({ ...original, displayName }));
    const results = await Promise.all(versions.map(value => store.update(value, tokenHash, 1)));
    assert.deepEqual(results.map(result => result.saved).sort(), [false, true]);
    const current = await store.getByToken(tokenHash);
    assert.equal(current.revision, 2);
    assert.equal(JSON.parse(current.data).displayName, JSON.parse(results.find(result => result.saved).row.data).displayName);
    const stranger = await store.update({ ...original, id: 'another-profile' }, tokenHash, 2);
    assert.equal(stranger.saved, false);
    assert.equal((await store.getByToken(tokenHash)).revision, 2);
  });

  await t.test('native cloud financial API saves salary and expenses across authenticated server instances', async () => {
    const userId = 'neon-api-user';
    // Real Better Auth and cookie validation are exercised in server.test.mjs. This
    // fixture isolates the real Neon financial driver without opening an external PG socket.
    const authentication = () => ({
      session: async request => request.headers.cookie === 'test-session=neon-owner' ? { user: { id: userId } } : null,
      health: async () => {}, close: async () => {},
    });
    const first = await startServer({ cloud: true, store, authentication: authentication(), host: '127.0.0.1', port: 0 });
    const second = await startServer({ cloud: true, store: createNeonStore(DATABASE_URL), authentication: authentication(), host: '127.0.0.1', port: 0 });
    try {
      const firstURL = `http://127.0.0.1:${first.address().port}`;
      const secondURL = `http://127.0.0.1:${second.address().port}`;
      const headers = { Cookie: 'test-session=neon-owner', 'X-Finance-Account': userId, 'Content-Type': 'application/json' };
      assert.equal((await fetch(`${firstURL}/api/profile`, { headers })).status, 404);
      const setup = { name: 'Família teste', initialSalary: { amount: 300000, date: '2026-10-06' } };
      const response = await fetch(`${firstURL}/api/profiles`, { method: 'POST', headers: { ...headers, Origin: firstURL }, body: JSON.stringify(setup) });
      assert.equal(response.status, 201);
      const created = await response.json();
      assert.equal(created.limits.maxBodyBytes, 4_000_000);
      assert.equal(Object.hasOwn(created, 'accessToken'), false);
      const retry = await fetch(`${secondURL}/api/profiles`, { method: 'POST', headers: { ...headers, Origin: secondURL }, body: JSON.stringify(setup) });
      assert.equal(retry.status, 200);
      assert.deepEqual((await retry.json()).profile, created.profile);
      const restored = await fetch(`${secondURL}/api/profile`, { headers }).then(result => result.json());
      assert.deepEqual(restored.profile, created.profile);
      addTransaction(restored.profile, { description: 'Mercado', type: 'expense', amount: 120000, date: '2026-10-06', status: 'paid', categoryId: restored.profile.categories.find(category => category.type === 'expense').id });
      const saved = await fetch(`${secondURL}/api/profile`, { method: 'PUT', headers: { ...headers, Origin: secondURL }, body: JSON.stringify({ profile: restored.profile, revision: restored.revision }) });
      assert.equal(saved.status, 200);
      const latest = await fetch(`${firstURL}/api/profile`, { headers }).then(result => result.json());
      assert.equal(latest.revision, 2);
      assert.equal(latest.profile.transactions.length, 2);
      assert.equal(getMonthSummary(latest.profile, '2026-10').balance, 180000);
      assert.equal((await fetch(`${firstURL}/api/profile`, { method: 'PUT', headers: { ...headers, Origin: firstURL }, body: JSON.stringify({ profile: created.profile, revision: 1 }) })).status, 409);
      assert.equal((await fetch(`${firstURL}/api/profile`)).status, 401);
      assert.equal((await fetch(`${firstURL}/api/profile`, { headers: { Authorization: `Bearer ${'a'.repeat(43)}` } })).status, 401);
      const oversized = await fetch(`${firstURL}/api/profile`, { method: 'PUT', headers: { ...headers, Origin: firstURL },
        body: JSON.stringify({ profile: { ...created.profile, oversized: 'x'.repeat(4_000_000) }, revision: 2 }) });
      assert.equal(oversized.status, 413);
      assert.equal((await fetch(`${firstURL}/api/profile`, { headers }).then(result => result.json())).revision, 2);
      unavailable = true;
      const health = await fetch(`${firstURL}/api/health`);
      assert.equal(health.status, 503);
      assert.equal((await health.text()).includes('fake-password'), false);
      unavailable = false;
    } finally {
      unavailable = false;
      await Promise.all([first, second].map(server => new Promise(resolve => server.close(resolve))));
    }
  });
  await t.test('migration snapshot includes WAL records and re-import preserves ownership and revisions', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'finance-import-'));
    const source = join(directory, 'financas.sqlite');
    const sqlite = new DatabaseSync(source);
    try {
      sqlite.exec('PRAGMA journal_mode=WAL; CREATE TABLE profiles (id TEXT PRIMARY KEY, token_hash TEXT UNIQUE, revision INTEGER, data TEXT, updated_at TEXT)');
      const original = profile('Perfil local de teste');
      const tokenHash = hash('local-test-owner');
      sqlite.prepare('INSERT INTO profiles VALUES (?, ?, ?, ?, ?)').run(original.id, tokenHash, 3, JSON.stringify(original), '2026-10-06T00:00:00.000Z');
      const snapshot = await snapshotSQLite(source);
      const rows = readImportRows(snapshot);
      const start = captured.length;
      assert.deepEqual(await store.inspectImport(rows), { new: 1, same: 0, conflicts: 0 });
      assert.equal(JSON.stringify(captured.slice(start)).includes(original.name), false);
      await store.importRows(rows);
      await store.importRows(rows);
      assert.deepEqual(await store.inspectImport(rows), { new: 0, same: 1, conflicts: 0 });
      assert.deepEqual(JSON.parse((await store.getByToken(tokenHash)).data), original);
      assert.equal((await store.getByToken(tokenHash)).revision, 3);
      assert.equal(readImportRows(source)[0].revision, 3);
    } finally { sqlite.close(); await rm(directory, { recursive: true, force: true }); }
  });

  await t.test('a migration conflict rolls back the complete batch rather than overwriting newer cloud data', async () => {
    const original = profile('Já na nuvem');
    const tokenHash = hash('existing-owner');
    await store.insert(original, tokenHash);
    await store.update({ ...original, displayName: 'Versão mais recente' }, tokenHash, 1);
    const newcomer = profile('Não inserir parcialmente');
    const rows = [
      { id: newcomer.id, token_hash: hash('new-owner'), revision: 1, data: newcomer, updated_at: '2026-10-06T00:00:00Z' },
      { id: original.id, token_hash: tokenHash, revision: 1, data: original, updated_at: '2026-10-06T00:00:00Z' },
    ];
    assert.deepEqual(await store.inspectImport(rows), { new: 1, same: 0, conflicts: 1 });
    await assert.rejects(store.importRows(rows));
    assert.equal(await store.getByToken(hash('new-owner')), null);
    assert.equal((await store.getByToken(tokenHash)).revision, 2);
    assert.equal(JSON.parse((await store.getByToken(tokenHash)).data).displayName, 'Versão mais recente');
  });

  await t.test('provider failures expose no credentials and do not create local storage', async () => {
    unavailable = true;
    await assert.rejects(store.getByToken('0'.repeat(64)), error => error instanceof StorageUnavailableError && !error.message.includes('fake-password'));
    unavailable = false;
    const directory = await mkdtemp(join(tmpdir(), 'finance-no-fallback-'));
    const dataDir = join(directory, 'must-not-exist');
    const server = await startServer({ cloud: true, databaseURL: '', dataDir, host: '127.0.0.1', port: 0 });
    try {
      const url = `http://127.0.0.1:${server.address().port}`;
      assert.equal((await fetch(url)).status, 200);
      assert.equal((await fetch(`${url}/api/health`)).status, 503);
      await assert.rejects(access(dataDir));
    } finally { await new Promise(resolve => server.close(resolve)); await rm(directory, { recursive: true, force: true }); }
  });
});

test('database configuration accepts only a secure Neon URL and never echoes invalid credentials', () => {
  assert.equal(validateDatabaseURL(DATABASE_URL), DATABASE_URL);
  for (const value of ['', 'postgresql://user:secret@localhost/test?sslmode=require', DATABASE_URL.replace('sslmode=require', 'sslmode=disable')]) {
    assert.throws(() => validateDatabaseURL(value), error => !error.message.includes('secret') && !error.message.includes('fake-password'));
  }
});
