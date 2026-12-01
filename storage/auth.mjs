import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { StorageUnavailableError, storageOperation } from './errors.mjs';
import { IDLE_TIMEOUT_MS } from '../dist/idle.mjs';
import { createGmailResetSender } from './email.mjs';

export function sessionIdleRemaining(session, now = Date.now()) {
  if (!session?.session) return 0;
  const updatedAt = new Date(session.session.updatedAt).getTime();
  const expiresAt = new Date(session.session.expiresAt).getTime();
  if (!Number.isFinite(updatedAt) || !Number.isFinite(expiresAt)) return 0;
  return Math.max(0, Math.min(IDLE_TIMEOUT_MS, updatedAt + IDLE_TIMEOUT_MS - now, expiresAt - now));
}

/** Better Auth owns password hashing, sessions, cookies and authentication rate limits. */
export function createAuthentication({ dataDir, databaseURL = '', cloud = false,
  secret = process.env.BETTER_AUTH_SECRET, baseURL = process.env.BETTER_AUTH_URL,
  rateLimit = true, resetPasswordSender = createGmailResetSender() } = {}) {
  let instance, database, pool, initializing;
  let closed = false;
  async function initialize(origin) {
    if (closed) throw new StorageUnavailableError();
    if (instance) return instance;
    if (!initializing) initializing = storageOperation(async () => {
      const [{ betterAuth }, { toNodeHandler, fromNodeHeaders }] = await Promise.all([
        import('better-auth'), import('better-auth/node'),
      ]);
      let authSecret = secret;
      if (!authSecret && !cloud) {
        await mkdir(dataDir, { recursive: true });
        const secretFile = join(dataDir, 'auth-secret');
        try { authSecret = await readFile(secretFile, 'utf8'); }
        catch (error) {
          if (error.code !== 'ENOENT') throw error;
          try { await writeFile(secretFile, randomBytes(48).toString('base64url'), { flag: 'wx', mode: 0o600 }); }
          catch (writeError) { if (writeError.code !== 'EEXIST') throw writeError; }
          authSecret = await readFile(secretFile, 'utf8');
        }
      }
      if (typeof authSecret !== 'string' || authSecret.length < 32) throw new StorageUnavailableError();
      if (databaseURL) {
        const [{ Pool }, { validateDatabaseURL }] = await Promise.all([import('pg'), import('./neon.mjs')]);
        const url = new URL(validateDatabaseURL(databaseURL));
        // Require certificate validation instead of allowing sslmode to override pg's TLS options.
        url.searchParams.delete('sslmode');
        pool = new Pool({ connectionString: url.href, ssl: { rejectUnauthorized: true },
          max: 3, connectionTimeoutMillis: 10_000, idleTimeoutMillis: 10_000 });
        pool.on('error', () => {}); // Errors are reported through sanitized application responses.
        database = pool;
      } else {
        if (cloud) throw new StorageUnavailableError();
        const { DatabaseSync } = await import('node:sqlite');
        await mkdir(dataDir, { recursive: true });
        database = new DatabaseSync(join(dataDir, 'financas.sqlite'));
        database.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
      }
      const configuredOrigin = (typeof baseURL === 'function' ? baseURL() : baseURL)
        || (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : origin);
      if (!configuredOrigin) throw new StorageUnavailableError();
      const auth = betterAuth({
        appName: 'Aurora Finance App', database, secret: authSecret, baseURL: configuredOrigin,
        basePath: '/api/auth', trustedOrigins: [new URL(configuredOrigin).origin],
        emailAndPassword: { enabled: true, requireEmailVerification: false,
          autoSignIn: true, minPasswordLength: 8, maxPasswordLength: 128,
          resetPasswordTokenExpiresIn: 15 * 60, revokeSessionsOnPasswordReset: true,
          ...(resetPasswordSender ? { sendResetPassword: async ({ user, token }) => {
            // Fragments do not enter HTTP access logs; the app submits the token only in JSON.
            const link = new URL('/', configuredOrigin);
            link.hash = `redefinir=${encodeURIComponent(token)}`;
            try { await resetPasswordSender({ email: user.email, url: link.href }); }
            catch {
              // Delivery errors must not reveal which addresses have accounts.
              console.error('[aurora-auth] Falha no envio da recuperação de senha.');
            }
          } } : {}),
        },
        user: { modelName: 'finance_auth_user' },
        session: { modelName: 'finance_auth_session', expiresIn: IDLE_TIMEOUT_MS / 1000,
          updateAge: 0, cookieCache: { enabled: false } },
        account: { modelName: 'finance_auth_account' },
        verification: { modelName: 'finance_auth_verification', storeIdentifier: 'hashed' },
        rateLimit: { enabled: rateLimit, storage: 'database', modelName: 'finance_auth_rate_limit',
          window: 60, max: 100, customRules: {
            '/sign-in/email': { window: 60, max: 5 },
            '/sign-up/email': { window: 60, max: 5 },
            '/request-password-reset': { window: 60, max: 3 },
            '/reset-password': { window: 60, max: 5 },
          } },
        advanced: { cookiePrefix: 'finance', useSecureCookies: cloud,
          ipAddress: { ipAddressHeaders: ['x-real-ip'] } },
        logger: { disabled: true },
      });
      if (!cloud && !databaseURL) {
        const { getMigrations } = await import('better-auth/db/migration');
        await (await getMigrations(auth.options)).runMigrations();
      }
      instance = { auth, handler: toNodeHandler(auth), fromNodeHeaders };
      return instance;
    }).finally(() => { initializing = null; });
    return initializing;
  }
  return {
    passwordResetEnabled: Boolean(resetPasswordSender),
    async handle(request, response, origin) {
      const { handler } = await initialize(origin);
      if (!cloud) request.headers['x-real-ip'] = request.socket.remoteAddress;
      response.setHeader('Cache-Control', 'no-store');
      return handler(request, response);
    },
    async session(request, origin) {
      const { auth, fromNodeHeaders } = await initialize(origin);
      const session = await storageOperation(() => auth.api.getSession({ headers: fromNodeHeaders(request.headers),
        query: { disableRefresh: true, disableCookieCache: true } }));
      return sessionIdleRemaining(session) > 0 ? session : null;
    },
    async touchSession(request, response, origin, accountId) {
      // Old seven-day sessions must also pass the idle deadline before any refresh.
      const current = await this.session(request, origin);
      if (!current || current.user.id !== accountId) return null;
      const { auth, fromNodeHeaders } = await initialize(origin);
      const result = await storageOperation(() => auth.api.getSession({
        headers: fromNodeHeaders(request.headers), returnHeaders: true,
        query: { disableCookieCache: true },
      }));
      if (!result.response || result.response.user.id !== accountId) return null;
      const cookies = result.headers.getSetCookie();
      if (cookies.length) response.setHeader('Set-Cookie', cookies);
      return result.response;
    },
    async migrate(origin) {
      const { auth } = await initialize(origin);
      const { getMigrations } = await import('better-auth/db/migration');
      const plan = await getMigrations(auth.options);
      await plan.runMigrations();
    },
    async health(origin) {
      await initialize(origin);
      return storageOperation(async () => {
        for (const table of ['finance_auth_user', 'finance_auth_session', 'finance_auth_account', 'finance_auth_verification', 'finance_auth_rate_limit']) {
          const sql = `SELECT id FROM ${table} LIMIT 0`;
          if (pool) await pool.query(sql); else database.prepare(sql).all();
        }
      });
    },
    async close() { closed = true; if (pool) await pool.end(); else database?.close(); },
  };
}
