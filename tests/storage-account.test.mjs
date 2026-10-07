import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { PGlite } from '@electric-sql/pglite';
import { neonConfig } from '@neondatabase/serverless';
import { createSQLiteStore } from '../storage/sqlite.mjs';
import { createNeonStore } from '../storage/neon.mjs';
import { createProfileStore } from '../storage/index.mjs';

const DATABASE_URL = 'postgresql://test:fake-password@ep-finance-accounts.neon.tech/neondb?sslmode=require';
const hash = value => createHash('sha256').update(value).digest('hex');
const profile = (name = 'Mesmo nome') => ({ id: `profile_${randomBytes(10).toString('hex')}`, name, transactions: [{ id: 'salary', amount: 300000, type: 'income' }] });
const parsed = row => row && JSON.parse(row.data);
const legacyHash = hash('legacy-private-key');

async function sqliteFixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'finance-account-sqlite-'));
  const original = profile('Legado');
  const database = new DatabaseSync(join(directory, 'financas.sqlite'));
  database.exec('CREATE TABLE profiles (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, revision INTEGER NOT NULL DEFAULT 1, data TEXT NOT NULL, updated_at TEXT NOT NULL)');
  database.prepare('INSERT INTO profiles VALUES (?, ?, ?, ?, ?)').run(original.id, legacyHash, 7, JSON.stringify(original), '2026-10-07T00:00:00.000Z');
  database.close();
  const store = createSQLiteStore(directory);
  t.after(async () => { store.close(); await rm(directory, { recursive: true, force: true }); });
  return { store, original, directory };
}

async function neonFixture(t) {
  const database = new PGlite();
  const previousFetch = neonConfig.fetchFunction;
  const captured = [];
  neonConfig.fetchFunction = async (_url, options) => {
    const body = JSON.parse(options.body);
    captured.push(body);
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
  const original = profile('Legado');
  await database.exec('CREATE TABLE finance_profiles (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, revision INTEGER NOT NULL DEFAULT 1, data JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP)');
  await database.query('INSERT INTO finance_profiles (id, token_hash, revision, data) VALUES ($1, $2, 7, $3::jsonb)', [original.id, legacyHash, JSON.stringify(original)]);
  const store = createNeonStore(DATABASE_URL);
  await store.migrate();
  await store.migrate();
  return { store, original, database, captured };
}

for (const [provider, fixture] of [['SQLite', sqliteFixture], ['Neon', neonFixture]]) {
  test(`${provider}: account ownership preserves legacy records and isolates financial profiles`, async t => {
    const { store, original, directory, database, captured } = await fixture(t);

    await t.test('additive repeated migration retains legacy data and version', async () => {
      if (directory) { const reopened = createSQLiteStore(directory); reopened.close(); }
      await store.health();
      const row = await store.getByToken(legacyHash);
      assert.equal(row.revision, 7);
      assert.deepEqual(parsed(row), original);
      assert.equal(await store.getByUser('unknown-user'), null);
    });

    await t.test('concurrent first setup creates one profile and never adds a second salary', async () => {
      const first = profile();
      const second = profile();
      const results = await Promise.all([store.insertForUser(first, 'setup-user'), store.insertForUser(second, 'setup-user')]);
      assert.deepEqual(results.map(result => result.created).sort(), [false, true]);
      assert.equal(results[0].row.id, results[1].row.id);
      const current = await store.getByUser('setup-user');
      assert.equal(current.revision, 1);
      assert.equal(parsed(current).transactions.length, 1);
      assert.deepEqual(parsed(current), results.find(result => result.created).row.id === first.id ? first : second);
      const another = await store.insertForUser(profile(), 'another-user');
      assert.equal(another.created, true);
      assert.notEqual(another.row.id, current.id);
    });

    await t.test('account updates enforce owner and revision without exposing another profile', async () => {
      const originalRow = await store.getByUser('setup-user');
      const value = parsed(originalRow);
      const unauthorized = await store.updateForUser({ ...value, name: 'Intruso' }, 'unknown-user', 1);
      assert.deepEqual(unauthorized, { saved: false, row: null });
      const attempts = await Promise.all(['Celular', 'Computador'].map(name => store.updateForUser({ ...value, name }, 'setup-user', 1)));
      assert.deepEqual(attempts.map(result => result.saved).sort(), [false, true]);
      const current = await store.getByUser('setup-user');
      assert.equal(current.revision, 2);
      assert.deepEqual(parsed(current), parsed(attempts.find(result => result.saved).row));
      const stale = await store.updateForUser(value, 'setup-user', 1);
      assert.equal(stale.saved, false);
      assert.equal(stale.row.revision, 2);
      const ownOnly = await store.updateForUser(value, 'another-user', 2);
      assert.equal(ownOnly.saved, false);
      assert.equal(ownOnly.row.id, (await store.getByUser('another-user')).id);
      assert.notEqual(ownOnly.row.id, value.id);
    });

    await t.test('claim retains all records and revokes old links, then replays idempotently', async () => {
      const claimed = await store.claimForUser(legacyHash, 'legacy-owner');
      assert.equal(claimed.claimed, true);
      assert.equal(claimed.row.id, original.id);
      assert.equal(claimed.row.revision, 7);
      assert.deepEqual(parsed(claimed.row), original);
      assert.equal(await store.getByToken(legacyHash), null);
      assert.deepEqual(await store.update({ ...original, name: 'Link antigo' }, legacyHash, 7), { saved: false, row: null });
      const repeat = await store.claimForUser(legacyHash, 'legacy-owner');
      assert.equal(repeat.claimed, true);
      assert.deepEqual(parsed(repeat.row), original);
      const invalidRepeat = await store.claimForUser(hash('not-the-claimed-key'), 'legacy-owner');
      assert.equal(invalidRepeat.claimed, false);
      assert.equal(invalidRepeat.reason, 'already_has_profile');
      assert.equal(invalidRepeat.row.id, original.id);
      const stranger = await store.claimForUser(legacyHash, 'stranger');
      assert.equal(stranger.claimed, false);
      assert.equal(stranger.row, null);
      const unknown = await store.claimForUser(hash('invalid-key'), 'stranger');
      assert.deepEqual(unknown, { claimed: false, row: null, reason: 'invalid' });
      const secondSetup = await store.insertForUser(profile(), 'legacy-owner');
      assert.equal(secondSetup.created, false);
      assert.equal(secondSetup.row.id, original.id);
      assert.equal(secondSetup.row.revision, 7);
      assert.equal(parsed(secondSetup.row).transactions.length, 1);
    });

    await t.test('one account cannot claim a second legacy profile', async () => {
      const untouched = profile();
      const token = hash('other-legacy-key');
      await store.insert(untouched, token);
      const result = await store.claimForUser(token, 'legacy-owner');
      assert.equal(result.claimed, false);
      assert.equal(result.reason, 'already_has_profile');
      assert.equal(result.row.id, original.id);
      assert.deepEqual(parsed(await store.getByToken(token)), untouched);
    });

    await t.test('concurrent claimers cannot share ownership or receive each other’s records', async () => {
      const value = profile();
      const token = hash('competing-claim-key');
      await store.insert(value, token);
      const results = await Promise.all(['claim-owner-1', 'claim-owner-2'].map(userId => store.claimForUser(token, userId)));
      assert.deepEqual(results.map(result => result.claimed).sort(), [false, true]);
      assert.equal(results.find(result => !result.claimed).row, null);
      const owners = await Promise.all(['claim-owner-1', 'claim-owner-2'].map(userId => store.getByUser(userId)));
      assert.equal(owners.filter(Boolean).length, 1);
      assert.equal(owners.find(Boolean).id, value.id);
      assert.equal(await store.getByToken(token), null);
    });

    await t.test('competing claims for one account leave the other legacy profile untouched', async () => {
      const values = [profile(), profile()];
      const tokens = [hash('two-profiles-a'), hash('two-profiles-b')];
      await Promise.all(values.map((value, index) => store.insert(value, tokens[index])));
      const results = await Promise.all(tokens.map(token => store.claimForUser(token, 'single-owner')));
      assert.deepEqual(results.map(result => result.claimed).sort(), [false, true]);
      assert.equal(results.find(result => !result.claimed).reason, 'already_has_profile');
      const current = await store.getByUser('single-owner');
      assert.equal(results.every(result => result.row.id === current.id), true);
      const legacy = await Promise.all(tokens.map(token => store.getByToken(token)));
      assert.equal(legacy.filter(Boolean).length, 1);
      assert.notEqual(legacy.find(Boolean).id, current.id);
    });

    await t.test('a claim racing with account setup still creates exactly one account profile', async () => {
      const legacy = profile();
      const token = hash('claim-vs-setup');
      await store.insert(legacy, token);
      const [claimed, created] = await Promise.all([store.claimForUser(token, 'race-owner'), store.insertForUser(profile(), 'race-owner')]);
      const current = await store.getByUser('race-owner');
      assert.equal(Boolean(current), true);
      assert.equal(created.row.id, current.id);
      assert.equal(parsed(current).transactions.length, 1);
      if (claimed.claimed) {
        assert.equal(claimed.row.id, current.id);
        assert.equal(await store.getByToken(token), null);
      } else {
        assert.equal(claimed.reason, 'already_has_profile');
        assert.equal((await store.getByToken(token)).id, legacy.id);
      }
    });

    await t.test('claimed rows reject even their rotated internal token hash', async () => {
      let token;
      if (database) token = (await database.query('SELECT token_hash FROM finance_profiles WHERE owner_user_id = $1', ['legacy-owner'])).rows[0].token_hash;
      else {
        const reader = new DatabaseSync(join(directory, 'financas.sqlite'));
        try { token = reader.prepare('SELECT token_hash FROM profiles WHERE owner_user_id = ?').get('legacy-owner').token_hash; }
        finally { reader.close(); }
      }
      assert.match(token, /^[a-f0-9]{64}$/);
      assert.notEqual(token, legacyHash);
      assert.equal(await store.getByToken(token), null);
      assert.deepEqual(await store.update(original, token, 7), { saved: false, row: null });
      const stranger = await store.claimForUser(token, 'foreign-owner');
      assert.deepEqual(stranger, { claimed: false, row: null, reason: 'already_owned' });
    });

    if (database) {
      await t.test('re-import never detaches an account or restores its old access link', async () => {
        const current = (await database.query('SELECT id, token_hash, revision, data, updated_at FROM finance_profiles WHERE owner_user_id = $1', ['legacy-owner'])).rows[0];
        await store.importRows([current]);
        assert.equal((await store.getByUser('legacy-owner')).id, original.id);
        assert.equal(await store.getByToken(current.token_hash), null);
        await assert.rejects(store.importRows([{ ...current, token_hash: legacyHash }]));
        assert.equal((await store.getByUser('legacy-owner')).revision, 7);
        assert.equal(await store.getByToken(legacyHash), null);
      });

      await t.test('user identifiers and financial data remain SQL parameters', async () => {
        const userId = "user'; DROP TABLE finance_profiles; --";
        const value = profile("Name'; DROP TABLE finance_profiles; --");
        await store.insertForUser(value, userId);
        assert.deepEqual(parsed(await store.getByUser(userId)), value);
        assert.equal(captured.some(query => query.query.includes(userId) || query.query.includes(value.name)), false);
      });
    }
  });
}

test('lazy profile store exposes account operations without changing local data selection', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'finance-account-lazy-'));
  const store = createProfileStore({ dataDir: directory, databaseURL: '', cloud: false });
  t.after(async () => { store.close(); await rm(directory, { recursive: true, force: true }); });
  const value = profile();
  assert.equal((await store.insertForUser(value, 'lazy-owner')).created, true);
  assert.deepEqual(parsed(await store.getByUser('lazy-owner')), value);
  const saved = await store.updateForUser({ ...value, name: 'Atualizado' }, 'lazy-owner', 1);
  assert.equal(saved.saved, true);
  assert.equal((await store.claimForUser(hash('nonexistent'), 'lazy-owner')).row.id, value.id);
});
