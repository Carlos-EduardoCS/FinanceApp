import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createEmptyState, findOrCreateProfile, validateProfile, setDefaultSalary } from './dist/model.mjs';
import { createProfileStore } from './storage/index.mjs';
import { StorageUnavailableError } from './storage/errors.mjs';
import { createAuthentication, sessionIdleRemaining } from './storage/auth.mjs';
import { createGmailResetSender } from './storage/email.mjs';

const PROJECT_DIR = dirname(fileURLToPath(import.meta.url));
// A 12 MB backup still fits after the client wraps its profile and revision in JSON.
const MAX_BODY_BYTES = 12_500_000;
// Leave room below Vercel's 4.5 MB request/response limit.
export const CLOUD_MAX_BODY_BYTES = 4_000_000;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function securityHeaders(response) {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
}

function sendJSON(request, response, status, value) {
  const body = JSON.stringify(value);
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Content-Length', Buffer.byteLength(body));
  response.end(request.method === 'HEAD' ? undefined : body);
}

function methodAllowed(request, response, methods) {
  if (methods.includes(request.method)) return;
  response.setHeader('Allow', methods.join(', '));
  throw new RequestError(405, 'Esta ação não é permitida neste endereço.');
}

function objectWithFields(value, fields, optional = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !fields.includes(key))
    || fields.some(key => !optional.includes(key) && !Object.hasOwn(value, key))) {
    throw new RequestError(400, 'Os dados enviados estão incompletos ou contêm campos não permitidos.');
  }
}

function validateInitialSalary(value) {
  objectWithFields(value, ['amount', 'date']);
  if (!Number.isSafeInteger(value.amount) || value.amount < 0 || value.amount > 1_000_000_000_000) {
    throw new RequestError(400, 'Informe um salário válido em centavos; use zero para continuar sem salário.');
  }
  if (typeof value.date !== 'string' || !/^(?:19|[2-9]\d)\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/.test(value.date)) {
    throw new RequestError(400, 'Informe uma data válida para o salário inicial.');
  }
  const parsed = new Date(`${value.date}T12:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value.date) {
    throw new RequestError(400, 'Informe uma data válida para o salário inicial.');
  }
  return { amount: value.amount, date: value.date };
}

async function readJSON(request, maximum) {
  if (!/^application\/json(?:\s*;|\s*$)/i.test(request.headers['content-type'] ?? '')) {
    throw new RequestError(415, 'Envie os dados no formato JSON.');
  }
  const declaredLength = Number(request.headers['content-length']);
  if (Number.isFinite(declaredLength) && declaredLength > maximum) {
    request.resume();
    throw new RequestError(413, 'Os dados ultrapassam o tamanho permitido.');
  }
  const chunks = [];
  let total = 0;
  // Keep the connection available for a 413 response when a chunked body exceeds the limit.
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    total += chunk.length;
    if (total > maximum) {
      request.resume();
      throw new RequestError(413, 'Os dados ultrapassam o tamanho permitido.');
    }
    chunks.push(chunk);
  }
  try {
    const body = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
    return JSON.parse(body);
  } catch {
    throw new RequestError(400, 'Não foi possível ler os dados enviados.');
  }
}

function profileResponse(row, cloud, maximum) {
  const profile = JSON.parse(row.data);
  if (cloud && Buffer.byteLength(JSON.stringify(profile)) > maximum - 1_024) {
    throw new RequestError(413, 'Este perfil ultrapassa o tamanho permitido para sincronização. Exporte um backup pelo servidor local.');
  }
  return { profile, revision: row.revision, ...(cloud ? { limits: { maxBodyBytes: maximum } } : {}) };
}

function withinRoot(root, destination) {
  const path = relative(root, destination);
  return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

async function serveStatic(request, response, pathname, staticDir) {
  methodAllowed(request, response, ['GET', 'HEAD']);
  let decoded;
  try { decoded = decodeURIComponent(pathname); }
  catch { throw new RequestError(400, 'Endereço inválido.'); }
  if (decoded.includes('\0')) throw new RequestError(400, 'Endereço inválido.');
  const normalized = decoded.replaceAll('\\', '/');
  if (normalized.split('/').some(segment => segment.startsWith('.'))) {
    throw new RequestError(403, 'Este endereço não está disponível.');
  }
  const destination = resolve(staticDir, `.${normalized === '/' ? '/index.html' : normalized}`);
  if (!withinRoot(staticDir, destination)) throw new RequestError(403, 'Este endereço não está disponível.');
  let resolved;
  let information;
  try {
    const resolvedRoot = await realpath(staticDir);
    resolved = await realpath(destination);
    if (!withinRoot(resolvedRoot, resolved)) throw new RequestError(403, 'Este endereço não está disponível.');
    information = await stat(resolved);
    if (!information.isFile()) throw new RequestError(404, 'Página não encontrada.');
  } catch (error) {
    if (error instanceof RequestError) throw error;
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw new RequestError(404, 'Página não encontrada.');
    throw error;
  }
  response.statusCode = 200;
  response.setHeader('Content-Type', MIME[extname(resolved).toLowerCase()] ?? 'application/octet-stream');
  response.setHeader('Cache-Control', 'no-cache');
  response.setHeader('Content-Length', information.size);
  response.end(request.method === 'HEAD' ? undefined : await readFile(resolved));
}

/** Creates an unbound server with the same API for SQLite and Neon. */
export function createFinanceServer({
  dataDir = process.env.DATA_DIR ?? join(PROJECT_DIR, 'data'),
  staticDir = join(PROJECT_DIR, 'dist'),
  cloud = process.env.VERCEL === '1',
  maxBodyBytes = cloud ? CLOUD_MAX_BODY_BYTES : MAX_BODY_BYTES,
  databaseURL = process.env.DATABASE_URL || process.env.POSTGRES_URL || '',
  store = createProfileStore({ dataDir, databaseURL, cloud }),
  authSecret = process.env.BETTER_AUTH_SECRET,
  authBaseURL = process.env.BETTER_AUTH_URL,
  resetPasswordSender = createGmailResetSender(),
  authentication = createAuthentication({ dataDir, databaseURL, cloud, secret: authSecret, baseURL: authBaseURL, resetPasswordSender }),
} = {}) {
  const staticPath = resolve(staticDir);

  const server = createServer(async (request, response) => {
    securityHeaders(response);
    try {
      const url = new URL(request.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) {
        const origin = authBaseURL || (cloud && process.env.VERCEL_URL
          ? `https://${process.env.VERCEL_URL}` : `http://${request.headers.host}`);
        const requireSameOrigin = () => {
          if (request.headers.origin !== new URL(origin).origin) {
            throw new RequestError(403, 'Abra esta ação pelo próprio aplicativo e tente novamente.');
          }
        };
        const requireAccount = async () => {
          if (!request.headers.cookie) throw new RequestError(401, 'Entre com seu e-mail e senha para continuar.');
          const session = await authentication.session(request, origin);
          if (!session?.user?.id) throw new RequestError(401, 'Sua sessão terminou. Entre novamente.');
          if (request.headers['x-finance-account'] !== session.user.id) {
            throw new RequestError(401, 'A conta aberta mudou em outra aba. Entre novamente para continuar.');
          }
          return session.user.id;
        };
        if (url.pathname.startsWith('/api/auth/')) {
          const allowed = ['/api/auth/sign-up/email', '/api/auth/sign-in/email',
            '/api/auth/sign-out', '/api/auth/get-session', '/api/auth/change-password', '/api/auth/ok',
            '/api/auth/request-password-reset', '/api/auth/reset-password'];
          if (!allowed.includes(url.pathname)) throw new RequestError(404, 'Endereço não encontrado.');
          if (['/api/auth/request-password-reset', '/api/auth/reset-password'].includes(url.pathname)) {
            methodAllowed(request, response, ['POST']);
            requireSameOrigin();
            if (url.search) throw new RequestError(400, 'Esta ação não aceita parâmetros na URL.');
            const body = await readJSON(request, 16_384);
            objectWithFields(body, url.pathname.endsWith('/request-password-reset') ? ['email'] : ['token', 'newPassword']);
            if (url.pathname.endsWith('/request-password-reset') && !authentication.passwordResetEnabled)
              throw new RequestError(503, 'A recuperação de senha está temporariamente indisponível. Tente novamente mais tarde.');
            // Better Auth's Node adapter accepts a parsed body after the stream is consumed.
            request.body = body;
          }
          if (url.pathname === '/api/auth/get-session') {
            methodAllowed(request, response, ['GET', 'HEAD']);
            const session = await authentication.session(request, origin);
            return sendJSON(request, response, 200, session ? {
              user: { id: session.user.id, name: session.user.name, email: session.user.email },
              idleRemainingMs: sessionIdleRemaining(session),
            } : null);
          }
          if (url.pathname === '/api/auth/change-password' && !await authentication.session(request, origin)) {
            throw new RequestError(401, 'Sua sessão terminou. Entre novamente.');
          }
          if (!['GET', 'HEAD'].includes(request.method)) requireSameOrigin();
          if (Number(request.headers['content-length']) > 16_384) throw new RequestError(413, 'Os dados de acesso ultrapassam o tamanho permitido.');
          return await authentication.handle(request, response, origin);
        }
        if (url.search) throw new RequestError(400, 'Este endereço não aceita parâmetros na URL.');
        if (url.pathname === '/api/session/activity') {
          methodAllowed(request, response, ['POST']);
          requireSameOrigin();
          const userId = await requireAccount();
          objectWithFields(await readJSON(request, 1024), []);
          const session = await authentication.touchSession(request, response, origin, userId);
          if (!session) throw new RequestError(401, 'Sua sessão terminou. Entre novamente.');
          return sendJSON(request, response, 200, { idleRemainingMs: sessionIdleRemaining(session) });
        }
        if (url.pathname === '/api/health') {
          methodAllowed(request, response, ['GET', 'HEAD']);
          await store.health();
          await authentication.health(origin);
          return sendJSON(request, response, 200, { ok: true });
        }
        if (url.pathname === '/api/profile/claim') {
          methodAllowed(request, response, ['POST']);
          requireSameOrigin();
          const userId = await requireAccount();
          const body = await readJSON(request, Math.min(maxBodyBytes, 16_384));
          objectWithFields(body, ['legacyToken']);
          if (typeof body.legacyToken !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(body.legacyToken)) {
            throw new RequestError(400, 'Não foi possível reconhecer seu perfil antigo.');
          }
          const hash = createHash('sha256').update(body.legacyToken).digest('hex');
          const result = await store.claimForUser(hash, userId);
          if (!result.claimed || !result.row) throw new RequestError(422, 'Não foi possível vincular este histórico. Ele pode já estar associado a uma conta.');
          return sendJSON(request, response, 200, profileResponse(result.row, cloud, maxBodyBytes));
        }
        if (url.pathname === '/api/profiles') {
          methodAllowed(request, response, ['POST']);
          requireSameOrigin();
          const userId = await requireAccount();
          const existing = await store.getByUser(userId);
          if (existing) return sendJSON(request, response, 200, profileResponse(existing, cloud, maxBodyBytes));
          const body = await readJSON(request, maxBodyBytes);
          objectWithFields(body, ['name', 'initialSalary'], ['initialSalary']);
          const initialSalary = Object.hasOwn(body, 'initialSalary') ? validateInitialSalary(body.initialSalary) : null;
          let profile;
          try {
            profile = findOrCreateProfile(createEmptyState(), body.name);
            if (initialSalary) setDefaultSalary(profile, initialSalary.amount, initialSalary.date);
            profile = validateProfile(profile);
          }
          catch (error) { throw new RequestError(400, error.message); }
          const result = await store.insertForUser(profile, userId);
          return sendJSON(request, response, result.created ? 201 : 200, profileResponse(result.row, cloud, maxBodyBytes));
        }
        if (url.pathname === '/api/profile') {
          methodAllowed(request, response, ['GET', 'HEAD', 'PUT']);
          if (request.method === 'PUT') requireSameOrigin();
          const userId = await requireAccount();
          const row = await store.getByUser(userId);
          if (!row) throw new RequestError(404, 'Complete seu nome e salário para começar.');
          if (request.method !== 'PUT') return sendJSON(request, response, 200, profileResponse(row, cloud, maxBodyBytes));
          const body = await readJSON(request, maxBodyBytes);
          objectWithFields(body, ['profile', 'revision']);
          if (!Number.isSafeInteger(body.revision) || body.revision < 1) throw new RequestError(400, 'A versão dos dados é inválida.');
          let profile;
          try {
            profile = validateProfile(body.profile);
            // Older clients omit goals. Only an explicit goals array can replace saved goals.
            const current = JSON.parse(row.data);
            if (!Object.hasOwn(body.profile, 'goals') && Object.hasOwn(current, 'goals'))
              profile = validateProfile({ ...profile, goals: current.goals });
          }
          catch (error) { throw new RequestError(400, error.message); }
          if (profile.id !== row.id) throw new RequestError(403, 'Sua conta não pode alterar outro perfil.');
          if (cloud && Buffer.byteLength(JSON.stringify(profile)) > maxBodyBytes - 1_024) {
            throw new RequestError(413, 'Este perfil ultrapassa o tamanho permitido para sincronização. Exporte um backup antes de reduzir os registros.');
          }
          const result = await store.updateForUser(profile, userId, body.revision);
          if (!result.row) throw new RequestError(401, 'Entre novamente para acessar seu perfil.');
          if (!result.saved) {
            return sendJSON(request, response, 409, {
              error: 'O perfil foi atualizado em outro aparelho. Carregue a versão atual antes de salvar.',
              ...profileResponse(result.row, cloud, maxBodyBytes),
            });
          }
          return sendJSON(request, response, 200, profileResponse(result.row, cloud, maxBodyBytes));
        }
        throw new RequestError(404, 'Endereço não encontrado.');
      }
      await serveStatic(request, response, url.pathname, staticPath);
    } catch (error) {
      if (response.headersSent || response.destroyed) { response.destroy(); return; }
      const status = error instanceof RequestError ? error.status : error instanceof StorageUnavailableError ? 503 : 500;
      if (status === 500) console.error('[finance-server] Não foi possível concluir uma solicitação.');
      sendJSON(request, response, status, { error: status === 500 ? 'Não foi possível concluir esta ação. Tente novamente.' : error.message });
    }
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  server.keepAliveTimeout = 5_000;
  server.maxRequestsPerSocket = 1_000;
  let closed = false;
  server.on('close', () => { if (!closed) { closed = true; store.close(); authentication.close().catch(() => {}); } });
  return server;
}

export async function startServer({ host = process.env.HOST ?? '127.0.0.1', port = Number(process.env.PORT ?? 4173), ...options } = {}) {
  const server = createFinanceServer(options);
  await new Promise((resolveStart, rejectStart) => {
    server.once('error', rejectStart);
    server.listen(port, host, () => { server.off('error', rejectStart); resolveStart(); });
  }).catch(error => { server.close(); throw error; });
  return server;
}

// Vercel invokes the native request listener directly; it owns the listening socket.
const cloudServer = process.env.VERCEL === '1' ? createFinanceServer() : null;
export default cloudServer?.listeners('request')[0] ?? null;

if (process.env.VERCEL !== '1' && process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const host = process.env.HOST ?? '127.0.0.1';
  try {
    const server = await startServer();
    console.log(`Controle financeiro disponível em http://${host}:${server.address().port}`);
    for (const signal of ['SIGINT', 'SIGTERM']) {
      process.once(signal, () => server.close(() => process.exit(0)));
    }
  } catch {
    console.error('Não foi possível iniciar o servidor. Verifique a porta e a pasta de dados.');
    process.exitCode = 1;
  }
}
