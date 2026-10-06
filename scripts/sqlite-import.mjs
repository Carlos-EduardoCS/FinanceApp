import { DatabaseSync, backup } from 'node:sqlite';
import { mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { validateProfile } from '../dist/model.mjs';

export const MAX_IMPORT_BYTES = 8_000_000;
export function readImportRows(path, maximumProfileBytes = 3_998_000) {
  const database = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = database.prepare('SELECT id, token_hash, revision, data, updated_at FROM profiles ORDER BY id').all();
    const normalized = rows.map(row => {
      const profile = validateProfile(JSON.parse(row.data));
      if (profile.id !== row.id || !/^[a-f0-9]{64}$/.test(row.token_hash)
        || !Number.isSafeInteger(row.revision) || row.revision < 1 || row.revision > 2_147_483_646
        || !Number.isFinite(Date.parse(row.updated_at))) throw new Error('Um perfil local contém dados inválidos. A migração foi interrompida.');
      if (Buffer.byteLength(JSON.stringify(profile)) > maximumProfileBytes) {
        throw new Error('Um perfil local ultrapassa o limite de sincronização na Vercel. Reduza seu tamanho depois de exportar um backup.');
      }
      return { id: row.id, token_hash: row.token_hash, revision: row.revision, data: profile, updated_at: row.updated_at };
    });
    if (Buffer.byteLength(JSON.stringify(normalized)) > MAX_IMPORT_BYTES) throw new Error('O conjunto de perfis ultrapassa o limite desta migração. Os dados locais foram preservados.');
    return normalized;
  } finally { database.close(); }
}

/** SQLite backup includes committed WAL contents without copying an open database file. */
export async function snapshotSQLite(source, directory = join(dirname(source), 'backups')) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const destination = join(directory, `financas-${new Date().toISOString().replaceAll(':', '-')}-${randomUUID()}.sqlite`);
  const database = new DatabaseSync(source, { readOnly: true });
  try { await backup(database, destination); }
  finally { database.close(); }
  return destination;
}
