import { createNeonStore } from '../storage/neon.mjs';

try {
  const store = createNeonStore(process.env.DATABASE_URL || process.env.POSTGRES_URL || '');
  await store.health();
  console.log('Conexão com o Neon e estrutura de perfis verificadas.');
} catch {
  console.error('Não foi possível verificar o banco. Confira DATABASE_URL e execute db:migrate após conectar o Neon.');
  process.exitCode = 1;
}
