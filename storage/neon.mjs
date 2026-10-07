import { neon } from '@neondatabase/serverless';
import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { storageOperation } from './errors.mjs';

export const NEON_SCHEMA = `
  CREATE TABLE IF NOT EXISTS finance_profiles (
    id TEXT PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$'),
    token_hash TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
    data JSONB NOT NULL CHECK (jsonb_typeof(data) = 'object' AND jsonb_typeof(data->'id') = 'string' AND COALESCE(data->>'id', '') = id),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    owner_user_id TEXT,
    legacy_claim_hash TEXT
  )
`;

// Configuration errors never include a connection string in their message.
export function validateDatabaseURL(value) {
  try {
    const url = new URL(value);
    if (!['postgres:', 'postgresql:'].includes(url.protocol)
      || !url.username || !url.password || url.pathname.length < 2
      || !url.hostname.endsWith('.neon.tech')
      || !['require', 'verify-full'].includes(url.searchParams.get('sslmode'))) throw new Error();
    return value;
  } catch {
    throw new Error('Configure DATABASE_URL com a conexão segura fornecida pelo Neon.');
  }
}

export function createNeonStore(databaseURL) {
  const sql = neon(validateDatabaseURL(databaseURL));
  const options = () => ({ fetchOptions: { signal: AbortSignal.timeout(10_000) } });
  const userRow = async userId => {
    const rows = await sql.query('SELECT id, revision, data::text AS data FROM finance_profiles WHERE owner_user_id = $1', [userId], options());
    return rows[0] ?? null;
  };
  return {
    async migrate() {
      await sql.query(NEON_SCHEMA, [], options());
      await sql.query('ALTER TABLE finance_profiles ADD COLUMN IF NOT EXISTS owner_user_id TEXT', [], options());
      await sql.query('ALTER TABLE finance_profiles ADD COLUMN IF NOT EXISTS legacy_claim_hash TEXT', [], options());
      await sql.query('CREATE UNIQUE INDEX IF NOT EXISTS finance_profiles_owner_user_id_key ON finance_profiles (owner_user_id)', [], options());
      await sql.query('CREATE UNIQUE INDEX IF NOT EXISTS finance_profiles_legacy_claim_hash_key ON finance_profiles (legacy_claim_hash)', [], options());
    },
    async health() {
      return storageOperation(() => sql.query('SELECT id, revision, data FROM finance_profiles LIMIT 0', [], options()));
    },
    async getByToken(hash) {
      return storageOperation(async () => {
        const rows = await sql.query('SELECT id, revision, data::text AS data FROM finance_profiles WHERE token_hash = $1 AND owner_user_id IS NULL', [hash], options());
        return rows[0] ?? null;
      });
    },
    async getByUser(userId) { return storageOperation(() => userRow(userId)); },
    async insert(profile, hash) {
      return storageOperation(() => sql.query(
        'INSERT INTO finance_profiles (id, token_hash, data) VALUES ($1, $2, $3::jsonb)',
        [profile.id, hash, JSON.stringify(profile)], options(),
      ));
    },
    async insertForUser(profile, userId) {
      return storageOperation(async () => {
        const rows = await sql.query(`
          INSERT INTO finance_profiles (id, token_hash, data, owner_user_id) VALUES ($1, $2, $3::jsonb, $4)
          ON CONFLICT (owner_user_id) DO NOTHING
          RETURNING id, revision, data::text AS data
        `, [profile.id, randomBytes(32).toString('hex'), JSON.stringify(profile), userId], options());
        return { created: rows.length === 1, row: rows[0] ?? await userRow(userId) };
      });
    },
    async update(profile, hash, revision) {
      return storageOperation(async () => {
        const rows = await sql.query(`
          UPDATE finance_profiles SET data = $1::jsonb, revision = revision + 1, updated_at = CURRENT_TIMESTAMP
          WHERE id = $2 AND token_hash = $3 AND revision = $4 AND owner_user_id IS NULL
          RETURNING id, revision, data::text AS data
        `, [JSON.stringify(profile), profile.id, hash, revision], options());
        if (rows.length === 1) return { saved: true, row: rows[0] };
        const current = await sql.query('SELECT id, revision, data::text AS data FROM finance_profiles WHERE token_hash = $1 AND owner_user_id IS NULL', [hash], options());
        return { saved: false, row: current[0] ?? null };
      });
    },
    async updateForUser(profile, userId, revision) {
      return storageOperation(async () => {
        const rows = await sql.query(`
          UPDATE finance_profiles SET data = $1::jsonb, revision = revision + 1, updated_at = CURRENT_TIMESTAMP
          WHERE id = $2 AND owner_user_id = $3 AND revision = $4
          RETURNING id, revision, data::text AS data
        `, [JSON.stringify(profile), profile.id, userId, revision], options());
        return { saved: rows.length === 1, row: rows[0] ?? await userRow(userId) };
      });
    },
    async claimForUser(tokenHash, userId) {
      return storageOperation(async () => {
        let rows;
        try {
          // The unique owner index arbitrates claims racing against another claim or setup.
          rows = await sql.query(`
            UPDATE finance_profiles SET owner_user_id = $1, token_hash = $3, legacy_claim_hash = $2
            WHERE token_hash = $2 AND owner_user_id IS NULL
              AND NOT EXISTS (SELECT 1 FROM finance_profiles WHERE owner_user_id = $1)
            RETURNING id, revision, data::text AS data
          `, [userId, tokenHash, randomBytes(32).toString('hex')], options());
        } catch (error) {
          if (error.code !== '23505') throw error;
          rows = [];
        }
        if (rows.length === 1) return { claimed: true, row: rows[0] };
        const targets = await sql.query('SELECT id, owner_user_id FROM finance_profiles WHERE token_hash = $1', [tokenHash], options());
        const target = targets[0];
        const current = await userRow(userId);
        if (current) {
          const receipts = await sql.query('SELECT id FROM finance_profiles WHERE owner_user_id = $1 AND legacy_claim_hash = $2', [userId, tokenHash], options());
          return receipts.length === 1
            ? { claimed: true, row: current }
            : { claimed: false, row: current, reason: 'already_has_profile' };
        }
        return { claimed: false, row: null, reason: target ? 'already_owned' : 'invalid' };
      });
    },
    async inspectImport(rows) {
      if (rows.length === 0) return { new: 0, same: 0, conflicts: 0 };
      // Preflight sends only IDs and token hashes; financial records are compared locally.
      const existing = await sql.query(`
        SELECT id, token_hash, revision, data FROM finance_profiles
        WHERE id = ANY($1::text[]) OR token_hash = ANY($2::text[])
      `, [rows.map(row => row.id), rows.map(row => row.token_hash)], options());
      const byID = new Map(existing.map(row => [row.id, row]));
      const byToken = new Map(existing.map(row => [row.token_hash, row]));
      const counts = { new: 0, same: 0, conflicts: 0 };
      for (const row of rows) {
        const current = byID.get(row.id);
        if (!current && !byToken.has(row.token_hash)) counts.new += 1;
        else if (current?.token_hash === row.token_hash && current.revision === row.revision && isDeepStrictEqual(current.data, row.data)) counts.same += 1;
        else counts.conflicts += 1;
      }
      return counts;
    },
    async importRows(rows) {
      if (rows.length === 0) return;
      // Ownership is deliberately omitted: an import can never detach a linked account.
      // A mismatching existing record violates NOT NULL and rolls back the complete batch.
      await sql.query(`
        INSERT INTO finance_profiles AS existing (id, token_hash, revision, data, updated_at)
        SELECT id, token_hash, revision, data, updated_at
        FROM jsonb_to_recordset($1::jsonb) AS r(id TEXT, token_hash TEXT, revision INTEGER, data JSONB, updated_at TIMESTAMPTZ)
        ON CONFLICT (id) DO UPDATE SET data = CASE
          WHEN existing.token_hash = EXCLUDED.token_hash AND existing.revision = EXCLUDED.revision AND existing.data = EXCLUDED.data
          THEN existing.data ELSE NULL END
      `, [JSON.stringify(rows)], options());
    },
    close() { /* HTTPS queries have no persistent socket to close. */ },
  };
}
