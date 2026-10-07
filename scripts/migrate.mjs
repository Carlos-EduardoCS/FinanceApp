import { createNeonStore } from '../storage/neon.mjs';

try {
  const store = createNeonStore(process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL || process.env.POSTGRES_URL || '');
  await store.migrate();
  await store.health();
  console.log('Estrutura do banco Neon preparada. Nenhum perfil de demonstração foi criado.');
} catch {
  console.error('Não foi possível preparar o banco. Confira a conexão Neon em .env.local e tente novamente.');
  process.exitCode = 1;
}
