import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createEmptyState, findOrCreateProfile, validateProfile, addTransaction } from './dist/model.mjs';

const PROJECT_DIR = dirname(fileURLToPath(import.meta.url));
// A 12 MB backup still fits after the client wraps its profile and revision in JSON.
const MAX_BODY_BYTES = 12_500_000;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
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

function tokenHash(request) {
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(request.headers.authorization ?? '');
  if (!match) throw new RequestError(401, 'Este perfil precisa de um link de acesso válido.');
  return createHash('sha256').update(match[1]).digest('hex');
}

function profileResponse(row) {
  return { profile: JSON.parse(row.data), revision: row.revision };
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

/** Creates an unbound server. Closing the HTTP server also closes its SQLite database. */
export function createFinanceServer({
  dataDir = process.env.DATA_DIR ?? join(PROJECT_DIR, 'data'),
  staticDir = join(PROJECT_DIR, 'dist'),
  maxBodyBytes = MAX_BODY_BYTES,
} = {}) {
  const dataPath = resolve(dataDir);
  const staticPath = resolve(staticDir);
  mkdirSync(dataPath, { recursive: true });
  const database = new DatabaseSync(join(dataPath, 'financas.sqlite'));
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
  const selectByToken = database.prepare('SELECT id, revision, data FROM profiles WHERE token_hash = ?');
  const insertProfile = database.prepare('INSERT INTO profiles (id, token_hash, revision, data, updated_at) VALUES (?, ?, 1, ?, ?)');
  const updateProfile = database.prepare('UPDATE profiles SET data = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND token_hash = ? AND revision = ?');

  const server = createServer(async (request, response) => {
    securityHeaders(response);
    try {
      const url = new URL(request.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) {
        if (url.search) throw new RequestError(400, 'Este endereço não aceita parâmetros na URL.');
        if (url.pathname === '/api/health') {
          methodAllowed(request, response, ['GET', 'HEAD']);
          return sendJSON(request, response, 200, { ok: true });
        }
        if (url.pathname === '/api/profiles') {
          methodAllowed(request, response, ['POST']);
          const body = await readJSON(request, maxBodyBytes);
          objectWithFields(body, ['name', 'initialSalary'], ['initialSalary']);
          const initialSalary = Object.hasOwn(body, 'initialSalary') ? validateInitialSalary(body.initialSalary) : null;
          let profile;
          try {
            profile = findOrCreateProfile(createEmptyState(), body.name);
            if (initialSalary?.amount > 0) {
              addTransaction(profile, {
                description: 'Salário', type: 'income', amount: initialSalary.amount, date: initialSalary.date,
                categoryId: profile.categories.find(category => category.name === 'Salário' && category.type === 'income').id,
                status: 'paid',
              });
            }
            profile = validateProfile(profile);
          }
          catch (error) { throw new RequestError(400, error.message); }
          const accessToken = randomBytes(32).toString('base64url');
          const hash = createHash('sha256').update(accessToken).digest('hex');
          insertProfile.run(profile.id, hash, JSON.stringify(profile), new Date().toISOString());
          return sendJSON(request, response, 201, { profile, revision: 1, accessToken });
        }
        if (url.pathname === '/api/profile') {
          methodAllowed(request, response, ['GET', 'HEAD', 'PUT']);
          const hash = tokenHash(request);
          const row = selectByToken.get(hash);
          if (!row) throw new RequestError(401, 'Este perfil precisa de um link de acesso válido.');
          if (request.method !== 'PUT') return sendJSON(request, response, 200, profileResponse(row));
          const body = await readJSON(request, maxBodyBytes);
          objectWithFields(body, ['profile', 'revision']);
          if (!Number.isSafeInteger(body.revision) || body.revision < 1) throw new RequestError(400, 'A versão dos dados é inválida.');
          let profile;
          try { profile = validateProfile(body.profile); }
          catch (error) { throw new RequestError(400, error.message); }
          if (profile.id !== row.id) throw new RequestError(403, 'Este link não pode alterar outro perfil.');
          const result = updateProfile.run(JSON.stringify(profile), new Date().toISOString(), row.id, hash, body.revision);
          const current = selectByToken.get(hash);
          if (result.changes !== 1) {
            return sendJSON(request, response, 409, {
              error: 'O perfil foi atualizado em outro aparelho. Carregue a versão atual antes de salvar.',
              ...profileResponse(current),
            });
          }
          return sendJSON(request, response, 200, profileResponse(current));
        }
        throw new RequestError(404, 'Endereço não encontrado.');
      }
      await serveStatic(request, response, url.pathname, staticPath);
    } catch (error) {
      if (response.headersSent || response.destroyed) { response.destroy(); return; }
      const status = error instanceof RequestError ? error.status : 500;
      if (status === 500) console.error('[finance-server] Não foi possível concluir uma solicitação.');
      sendJSON(request, response, status, { error: status === 500 ? 'Não foi possível concluir esta ação. Tente novamente.' : error.message });
    }
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  server.keepAliveTimeout = 5_000;
  server.maxRequestsPerSocket = 1_000;
  let closed = false;
  server.on('close', () => { if (!closed) { closed = true; database.close(); } });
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

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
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
