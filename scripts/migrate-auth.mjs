import { createAuthentication } from '../storage/auth.mjs';
const authentication = createAuthentication({
  databaseURL: process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL || process.env.POSTGRES_URL || '',
  cloud: true, baseURL: process.env.BETTER_AUTH_URL || 'http://localhost:4173',
});
try {
  await authentication.migrate();
  await authentication.health();
  console.log('Estrutura de contas e sessões preparada. Nenhuma conta de usuário foi criada.');
} catch {
  console.error('Não foi possível preparar a autenticação. Confira a conexão e BETTER_AUTH_SECRET no ambiente privado.');
  process.exitCode = 1;
} finally { await authentication.close(); }
