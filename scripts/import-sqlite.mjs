import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNeonStore } from '../storage/neon.mjs';
import { readImportRows, snapshotSQLite } from './sqlite-import.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const mode = args[0];
try {
  if (!['--check', '--apply'].includes(mode)
    || (args.length !== 1 && !(args.length === 3 && args[1] === '--source'))) {
    throw new Error('Use --check ou --apply, opcionalmente seguido de --source e o caminho do banco SQLite.');
  }
  const source = resolve(args[2] ?? join(process.env.DATA_DIR ?? join(root, 'data'), 'financas.sqlite'));
  const store = createNeonStore(process.env.DATABASE_URL || process.env.POSTGRES_URL || '');
  await store.health();
  // Preflight compares records locally and never sends their financial contents.
  const snapshot = mode === '--apply' ? await snapshotSQLite(source) : source;
  const rows = readImportRows(snapshot);
  const status = await store.inspectImport(rows);
  console.log(`Perfis verificados: ${rows.length}. Novos: ${status.new}. Já presentes: ${status.same}. Conflitos: ${status.conflicts}.`);
  if (status.conflicts > 0) throw new Error('Há perfis diferentes no destino. Nenhum perfil foi importado; resolva os conflitos antes de continuar.');
  if (mode === '--check') {
    console.log('Verificação concluída. Nenhum perfil foi alterado.');
  } else {
    await store.importRows(rows);
    const verified = await store.inspectImport(rows);
    if (verified.same !== rows.length || verified.new !== 0 || verified.conflicts !== 0) throw new Error('Confira o resultado da migração antes de usar o endereço publicado.');
    console.log('Migração concluída. Perfis e links de acesso preservados; banco local e cópia de segurança mantidos.');
    console.log(`Cópia de segurança: ${snapshot}`);
  }
} catch (error) {
  // Only messages we authored are displayed; provider errors can contain credentials or record data.
  const safe = [
    'Use --check ou --apply', 'Configure DATABASE_URL', 'Um perfil local', 'O conjunto de perfis',
    'Há perfis diferentes', 'Confira o resultado',
  ].some(prefix => error.message?.startsWith(prefix));
  console.error(safe ? error.message : 'Não foi possível confirmar a migração. O banco local foi preservado. Confira a conexão e execute db:import:check antes de repetir.');
  process.exitCode = 1;
}
