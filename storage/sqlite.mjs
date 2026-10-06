import { mkdirSync } from 'node:fs';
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
      updated_at TEXT NOT NULL
    );
  `);
  const select = database.prepare('SELECT id, revision, data FROM profiles WHERE token_hash = ?');
  const insert = database.prepare('INSERT INTO profiles (id, token_hash, revision, data, updated_at) VALUES (?, ?, 1, ?, ?)');
  const update = database.prepare('UPDATE profiles SET data = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND token_hash = ? AND revision = ?');
  let closed = false;
  return {
    async health() { database.prepare('SELECT id FROM profiles LIMIT 0').all(); },
    async getByToken(hash) { return select.get(hash) ?? null; },
    async insert(profile, hash) {
      insert.run(profile.id, hash, JSON.stringify(profile), new Date().toISOString());
    },
    async update(profile, hash, revision) {
      const result = update.run(JSON.stringify(profile), new Date().toISOString(), profile.id, hash, revision);
      return { saved: result.changes === 1, row: select.get(hash) ?? null };
    },
    close() { if (!closed) { closed = true; database.close(); } },
  };
}
