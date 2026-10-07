import { mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function createSQLiteStore(dataDir) {
  const directory = resolve(dataDir);
  mkdirSync(directory, { recursive: true });
  const database = new DatabaseSync(join(directory, 'financas.sqlite'));
  database.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS profiles (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      revision INTEGER NOT NULL DEFAULT 1,
      data TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      owner_user_id TEXT,
      legacy_claim_hash TEXT
    );
  `);
  if (!database.prepare('PRAGMA table_info(profiles)').all().some(column => column.name === 'owner_user_id')) {
    database.exec('ALTER TABLE profiles ADD COLUMN owner_user_id TEXT');
  }
  if (!database.prepare('PRAGMA table_info(profiles)').all().some(column => column.name === 'legacy_claim_hash')) {
    database.exec('ALTER TABLE profiles ADD COLUMN legacy_claim_hash TEXT');
  }
  database.exec('CREATE UNIQUE INDEX IF NOT EXISTS profiles_owner_user_id_key ON profiles (owner_user_id)');
  database.exec('CREATE UNIQUE INDEX IF NOT EXISTS profiles_legacy_claim_hash_key ON profiles (legacy_claim_hash)');
  const select = database.prepare('SELECT id, revision, data FROM profiles WHERE token_hash = ? AND owner_user_id IS NULL');
  const selectByUser = database.prepare('SELECT id, revision, data FROM profiles WHERE owner_user_id = ?');
  const selectClaimTarget = database.prepare('SELECT id, owner_user_id FROM profiles WHERE token_hash = ?');
  const selectClaimReceipt = database.prepare('SELECT id FROM profiles WHERE owner_user_id = ? AND legacy_claim_hash = ?');
  const insert = database.prepare('INSERT INTO profiles (id, token_hash, revision, data, updated_at) VALUES (?, ?, 1, ?, ?)');
  const insertForUser = database.prepare(`
    INSERT INTO profiles (id, token_hash, revision, data, updated_at, owner_user_id)
    VALUES (?, ?, 1, ?, ?, ?) ON CONFLICT (owner_user_id) DO NOTHING
  `);
  const update = database.prepare('UPDATE profiles SET data = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND token_hash = ? AND revision = ? AND owner_user_id IS NULL');
  const updateForUser = database.prepare('UPDATE profiles SET data = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND owner_user_id = ? AND revision = ?');
  const claim = database.prepare('UPDATE profiles SET owner_user_id = ?, token_hash = ?, legacy_claim_hash = ? WHERE token_hash = ? AND owner_user_id IS NULL');
  let closed = false;
  return {
    async health() { database.prepare('SELECT id FROM profiles LIMIT 0').all(); },
    async getByToken(hash) { return select.get(hash) ?? null; },
    async getByUser(userId) { return selectByUser.get(userId) ?? null; },
    async insert(profile, hash) {
      insert.run(profile.id, hash, JSON.stringify(profile), new Date().toISOString());
    },
    async insertForUser(profile, userId) {
      const result = insertForUser.run(profile.id, randomBytes(32).toString('hex'), JSON.stringify(profile), new Date().toISOString(), userId);
      return { created: result.changes === 1, row: selectByUser.get(userId) ?? null };
    },
    async update(profile, hash, revision) {
      const result = update.run(JSON.stringify(profile), new Date().toISOString(), profile.id, hash, revision);
      return { saved: result.changes === 1, row: select.get(hash) ?? null };
    },
    async updateForUser(profile, userId, revision) {
      const result = updateForUser.run(JSON.stringify(profile), new Date().toISOString(), profile.id, userId, revision);
      return { saved: result.changes === 1, row: selectByUser.get(userId) ?? null };
    },
    async claimForUser(tokenHash, userId) {
      // A write transaction serializes claims and account setup across local connections.
      database.exec('BEGIN IMMEDIATE');
      try {
        const target = selectClaimTarget.get(tokenHash);
        const current = selectByUser.get(userId);
        let result;
        if (current) {
          result = selectClaimReceipt.get(userId, tokenHash)
            ? { claimed: true, row: current }
            : { claimed: false, row: current, reason: 'already_has_profile' };
        } else if (!target) {
          result = { claimed: false, row: null, reason: 'invalid' };
        } else if (target.owner_user_id !== null) {
          result = { claimed: false, row: null, reason: 'already_owned' };
        } else {
          claim.run(userId, randomBytes(32).toString('hex'), tokenHash, tokenHash);
          result = { claimed: true, row: selectByUser.get(userId) ?? null };
        }
        database.exec('COMMIT');
        return result;
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    },
    close() { if (!closed) { closed = true; database.close(); } },
  };
}
