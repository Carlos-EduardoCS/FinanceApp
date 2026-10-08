import test from 'node:test';
import assert from 'node:assert/strict';
import { FinanceClient, ApiError, parseAccessToken } from '../dist/client.mjs';
import { createEmptyState, findOrCreateProfile, addTransaction, addRecurrence } from '../dist/model.mjs';

const clone = value => structuredClone(value);
const LEGACY_KEY = 'minhasfinancas.sessions.v1';
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
class Storage {
  constructor() { this.values = new Map(); this.writes = []; }
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.writes.push({ key, value }); this.values.set(key, value); }
  removeItem(key) { this.writes.push({ key, removed: true }); this.values.delete(key); }
}
function mockServer() {
  const users = new Map();
  const records = new Map();
  const legacy = new Map();
  const sessions = new Map();
  const calls = [];
  let sequence = 0;
  const reply = (status, data) => ({ status, ok: status >= 200 && status < 300, json: async () => clone(data) });
  const server = {
    users, records, legacy, sessions, calls, fail: false, getGate: null, putGate: null, signInGate: null, claimGate: null, sessionGate: null,
    browser() {
      const browser = { cookie: null };
      browser.fetch = async (url, options) => {
        assert.equal(options.credentials, 'same-origin');
        assert.equal(options.cache, 'no-store');
        assert.equal(Object.hasOwn(options.headers, 'Authorization'), false);
        const body = options.body ? JSON.parse(options.body) : null;
        calls.push({ url, method: options.method, body, browser, accountId: options.headers['X-Finance-Account'] });
        if (server.fail) throw new TypeError('fetch failed');
        if (url === '/api/auth/sign-up/email') {
          if (users.has(body.email)) return reply(422, { code: 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL', message: `Sensitive ${body.password}` });
          const user = { id: `user_${++sequence}`, email: body.email, name: body.name };
          users.set(body.email, { user, password: body.password });
          browser.cookie = `cookie_${++sequence}`;
          sessions.set(browser.cookie, user.id);
          return reply(200, { token: 'never-store-this-token', user });
        }
        if (url === '/api/auth/sign-in/email') {
          const account = users.get(body.email);
          if (!account || account.password !== body.password) return reply(401, { code: 'INVALID_EMAIL_OR_PASSWORD', message: body.password });
          if (server.signInGate) await server.signInGate.promise;
          browser.cookie = `cookie_${++sequence}`;
          sessions.set(browser.cookie, account.user.id);
          return reply(200, { token: 'never-store-this-token', user: account.user });
        }
        if (url === '/api/auth/sign-out') {
          sessions.delete(browser.cookie);
          browser.cookie = null;
          return reply(200, { success: true });
        }
        const userId = sessions.get(browser.cookie);
        const user = [...users.values()].find(entry => entry.user.id === userId)?.user;
        if (url === '/api/auth/get-session') {
          const snapshot = user ? { user: clone(user), idleRemainingMs: 30000, session: { id: 'private-session-id' } } : null;
          if (server.sessionGate) await server.sessionGate.promise;
          return reply(200, snapshot);
        }
        if (!user || options.headers['X-Finance-Account'] !== user.id) return reply(401, { error: 'Sessão inválida ou conta alterada.' });
        if (url === '/api/session/activity') return reply(200, { idleRemainingMs: 300000 });
        if (url === '/api/profiles' && options.method === 'POST') {
          if (records.has(userId)) return reply(200, records.get(userId));
          const profile = findOrCreateProfile(createEmptyState(), body.name);
          if (body.initialSalary?.amount > 0) addTransaction(profile, {
            description: 'Salário', type: 'income', amount: body.initialSalary.amount, date: body.initialSalary.date,
            categoryId: profile.categories.find(category => category.name === 'Salário' && category.type === 'income').id,
            status: 'paid',
          });
          const record = { profile, revision: 1 };
          records.set(userId, record);
          return reply(201, record);
        }
        if (url === '/api/profile/claim') {
          if (server.claimGate) await server.claimGate.promise;
          const record = legacy.get(body.legacyToken);
          if (record?.owner === userId && record.claimedToken === body.legacyToken) return reply(200, records.get(userId));
          if (!record || record.owner && record.owner !== userId || records.has(userId)) return reply(422, { error: 'Este perfil não pode ser vinculado a esta conta.' });
          record.owner = userId;
          record.claimedToken = body.legacyToken;
          const current = { profile: record.profile, revision: record.revision };
          records.set(userId, current);
          return reply(200, current);
        }
        assert.equal(url, '/api/profile');
        const record = records.get(userId);
        if (!record) return reply(404, { error: 'Informe seus dados para começar.' });
        if (options.method === 'GET') {
          const snapshot = clone(record);
          if (server.getGate) await server.getGate.promise;
          return reply(200, snapshot);
        }
        assert.equal(options.method, 'PUT');
        if (server.putGate) await server.putGate.promise;
        if (body.revision !== record.revision) return reply(409, { error: 'Conflito', ...record });
        if (body.profile.id !== record.profile.id) return reply(403, { error: 'Perfil não autorizado.' });
        record.profile = body.profile;
        record.revision += 1;
        return reply(200, record);
      };
      return browser;
    },
  };
  return server;
}
function clientFor(server, storage = new Storage(), browser = server.browser()) {
  const client = new FinanceClient({ fetchImpl: browser.fetch, storage, today: () => '2026-10-05' });
  return Object.assign(client, { testBrowser: browser });
}

test('activity uses the account cookie without storing passwords and an expired heartbeat clears the profile', async () => {
  const server = mockServer(), storage = new Storage();
  const client = await accountFor(server, { storage });
  const user = { ...client.user };
  assert.equal((await client.recordActivity()).idleRemainingMs, 300000);
  const request = server.calls.at(-1);
  assert.equal(request.url, '/api/session/activity'); assert.equal(request.accountId, user.id);
  assert.deepEqual(request.body, {}); assert.deepEqual(storage.writes, []);
  let lockedUser;
  client.addEventListener('session-expired', event => { lockedUser = event.detail.user; });
  server.sessions.delete(client.testBrowser.cookie);
  await assert.rejects(client.recordActivity(), error => error.status === 401);
  assert.equal(client.profile, null); assert.equal(client.user, null); assert.deepEqual(lockedUser, user);
});

test('activity remains valid while initial profile setup is in progress', async () => {
  const server = mockServer(), client = await accountFor(server);
  client._entering = true;
  assert.equal((await client.recordActivity()).idleRemainingMs, 300000);
  assert.ok(client.profile);
});

test('reload deducts profile loading time from the server idle budget', async () => {
  const server = mockServer(), owner = await accountFor(server);
  let now = 1000;
  const client = new FinanceClient({ storage: null, now: () => now, fetchImpl: async (url, options) => {
    const response = await owner.testBrowser.fetch(url, options);
    now += 2000;
    return response;
  } });
  await client.restoreSession();
  assert.equal(client.idleRemainingMs, 26000);
});

test('locking offline clears financial memory and invalidates an edit waiting before its save', async () => {
  const server = mockServer(), client = await accountFor(server);
  const gate = deferred();
  const pending = client.mutate(async profile => { await gate.promise; profile.displayName = 'Never saved'; });
  const rejected = assert.rejects(pending, /perfil selecionado mudou/i);
  await Promise.resolve(); server.fail = true;
  const exit = client.signOut();
  assert.equal(client.user, null); assert.equal(client.profile, null);
  await assert.rejects(exit, /servidor/i);
  server.fail = false; gate.resolve(); await rejected;
  assert.equal(server.calls.filter(call => call.method === 'PUT').length, 0);
});

test('unlock rejects an incorrect password and the registration password restores the same completed profile', async () => {
  const server = mockServer(), client = await accountFor(server);
  const before = structuredClone(client.profile), email = client.user.email;
  await client.signOut();
  await assert.rejects(client.signIn({ email, password: 'IncorrectPassword123!' }), /senha incorretos/i);
  assert.equal(client.profile, null);
  await client.signIn({ email, password: 'Senha-forte-2026' });
  assert.deepEqual(client.profile, before);
});
async function accountFor(server, { email = 'ana@example.com', name = 'Ana', salary = null, storage = new Storage(), browser } = {}) {
  const client = clientFor(server, storage, browser);
  await client.signUp({ name, email, password: 'Senha-forte-2026' });
  await client.completeSetup(name, salary);
  return client;
}
function addExpense(profile, amount = 12345) {
  addTransaction(profile, { description: 'Mercado', type: 'expense', amount, date: '2026-10-05', categoryId: profile.categories.find(item => item.type === 'expense').id, status: 'paid' });
}

test('uma prévia HTML não autentica nem guarda credenciais', async () => {
  const storage = new Storage();
  const client = new FinanceClient({ storage, fetchImpl: async () => new Response('<!doctype html><html>Preview</html>', { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }) });
  await assert.rejects(client.signIn({ email: 'ana@example.com', password: 'Senha-forte-2026' }), /Inicie o projeto com iniciar\.cmd/);
  assert.equal(client.user, null);
  assert.equal(client.profile, null);
  assert.deepEqual(storage.writes, []);
  assert.equal(client.status, 'error');
});

test('o limite da plataforma é explicado mesmo quando Vercel devolve HTML', async () => {
  const client = new FinanceClient({ storage: new Storage(), fetchImpl: async () => new Response('<html>FUNCTION_PAYLOAD_TOO_LARGE</html>', { status: 413, headers: { 'Content-Type': 'text/html' } }) });
  await assert.rejects(client.signIn({ email: 'ana@example.com', password: 'Senha-forte-2026' }), error => error instanceof ApiError && error.status === 413 && /tamanho permitido/.test(error.message));
  assert.equal(client.profile, null);
});

test('prévia estática com POST não suportado mostra como iniciar o app', async () => {
  for (const status of [404, 405, 501]) {
    const client = new FinanceClient({ storage: new Storage(), fetchImpl: async () => new Response('', { status }) });
    await assert.rejects(client.signIn({ email: 'ana@example.com', password: 'Senha-forte-2026' }), /não está conectado ao servidor do app/);
    assert.equal(client.profile, null);
  }
});

test('resposta malformada não autentica nem repete cadastro automaticamente', async () => {
  let calls = 0;
  const client = new FinanceClient({ storage: new Storage(), fetchImpl: async () => { calls++; return new Response('{', { status: 201, headers: { 'Content-Type': 'application/json' } }); } });
  await assert.rejects(client.signUp({ name: 'Ana', email: 'ana@example.com', password: 'Senha-forte-2026' }), /Não foi possível ler a resposta/);
  assert.equal(calls, 1);
  assert.equal(client.user, null);
  assert.equal(client.profile, null);
});

test('cadastro usa cookie, normaliza e-mail e persiste nenhum dado novo no navegador', async () => {
  const server = mockServer();
  const storage = new Storage();
  const client = clientFor(server, storage);
  const result = await client.signUp({ name: 'Ana', email: ' ANA@EXAMPLE.COM ', password: 'Senha-forte-2026' });
  assert.equal(result.user.email, 'ana@example.com');
  assert.equal(result.profile, null);
  assert.deepEqual(Object.keys(client.user).sort(), ['email', 'id', 'name']);
  assert.equal(Object.hasOwn(client, 'token'), false);
  assert.equal(typeof client.personalLink, 'undefined');
  assert.equal(typeof client.enter, 'undefined');
  await client.completeSetup('Ana Silva', { amount: 347850, date: '2026-10-06' });
  await client.mutate(profile => addExpense(profile));
  assert.deepEqual(storage.writes, []);
  assert.deepEqual(client.getLegacyProfiles(), []);
  assert.equal(server.calls[0].url, '/api/auth/sign-up/email');
  assert.deepEqual(server.calls[0].body, { name: 'Ana', email: 'ana@example.com', password: 'Senha-forte-2026' });
});

test('nome e salário são solicitados uma vez e retornos não repetem receita inicial', async () => {
  const server = mockServer();
  const salary = { amount: 347850, date: '2026-10-06' };
  const client = await accountFor(server, { salary });
  const id = client.profile.id;
  const transactionId = client.profile.transactions[0].id;
  const firstSetup = server.calls.find(call => call.url === '/api/profiles');
  assert.deepEqual(firstSetup.body, { name: 'Ana', initialSalary: salary });
  const setupCount = () => server.calls.filter(call => call.url === '/api/profiles').length;
  await client.completeSetup('Ignorado', { amount: 90000, date: '2026-10-06' });
  assert.equal(setupCount(), 1);
  await client.signOut();
  const returned = await client.signIn({ email: 'ana@example.com', password: 'Senha-forte-2026' });
  assert.equal(returned.profile.id, id);
  assert.equal(returned.profile.transactions.length, 1);
  assert.equal(returned.profile.transactions[0].id, transactionId);
  assert.equal(setupCount(), 1);
  const refreshedTab = clientFor(server, new Storage(), client.testBrowser);
  const restored = await refreshedTab.restoreSession();
  assert.equal(restored.profile.id, id);
  assert.equal(restored.profile.transactions[0].amount, salary.amount);
  assert.equal(setupCount(), 1);
});

test('salário zero é explícito e um cadastro ainda incompleto volta para configuração', async () => {
  const server = mockServer();
  const client = clientFor(server);
  await client.signUp({ name: 'Ana', email: 'ana@example.com', password: 'Senha-forte-2026' });
  const restored = clientFor(server, new Storage(), client.testBrowser);
  assert.equal((await restored.restoreSession()).profile, null);
  await restored.completeSetup('Ana', { amount: 0, date: '2026-10-06' });
  assert.deepEqual(server.calls.find(call => call.url === '/api/profiles').body.initialSalary, { amount: 0, date: '2026-10-06' });
  assert.equal(restored.profile.transactions.length, 0);
});

test('outro aparelho entra por e-mail e senha, e nomes iguais mantêm contas distintas', async () => {
  const server = mockServer();
  const first = await accountFor(server, { name: 'Ana Silva' });
  const second = await accountFor(server, { name: 'Ana Silva', email: 'ana2@example.com' });
  assert.notEqual(first.profile.id, second.profile.id);
  await first.mutate(profile => addExpense(profile, 4300));
  const phone = clientFor(server);
  const restored = await phone.signIn({ email: 'ana@example.com', password: 'Senha-forte-2026' });
  assert.equal(restored.profile.id, first.profile.id);
  assert.equal(restored.profile.transactions[0].amount, 4300);
  await phone.mutate(profile => { profile.displayName = 'Ana no celular'; });
  await first.refresh();
  assert.equal(first.profile.displayName, 'Ana no celular');
  assert.equal(second.profile.transactions.length, 0);
  assert.equal(second.profile.displayName, 'Ana Silva');
});

test('senha incorreta e duplicidade de e-mail mostram mensagens próprias sem ecoar senha', async () => {
  const server = mockServer();
  await accountFor(server);
  const visitor = clientFor(server);
  await assert.rejects(visitor.signIn({ email: 'ana@example.com', password: 'Segredo-incorreto' }), error => error.status === 401 && /E-mail ou senha incorretos/.test(error.message) && !error.message.includes('Segredo-incorreto'));
  assert.equal(visitor.user, null);
  await assert.rejects(visitor.signUp({ name: 'Outra Ana', email: 'ana@example.com', password: 'Segredo-duplicado' }), error => error.status === 422 && /Já existe uma conta/.test(error.message) && !error.message.includes('Segredo-duplicado'));
  assert.equal(visitor.profile, null);
  const before = server.calls.length;
  for (const input of [{ email: 'invalid', password: 'Senha-forte-2026' }, { email: 'ana@example.com', password: 'short' }]) await assert.rejects(visitor.signIn(input), error => error.status === 400);
  assert.equal(server.calls.length, before);
});

test('restaurar sem sessão retorna null e sair revoga cookie em todos os próximos pedidos', async () => {
  const server = mockServer();
  const visitor = clientFor(server);
  assert.equal(await visitor.restoreSession(), null);
  const client = await accountFor(server);
  const cookie = client.testBrowser.cookie;
  await client.signOut();
  assert.equal(client.user, null);
  assert.equal(client.profile, null);
  assert.equal(client.revision, null);
  assert.equal(client.status, 'idle');
  assert.equal(server.sessions.has(cookie), false);
  assert.equal(await clientFor(server, new Storage(), client.testBrowser).restoreSession(), null);
});

test('metadados antigos são somente lidos e chave é removida apenas após vínculo confirmado', async () => {
  const server = mockServer();
  const storage = new Storage();
  const token = 'A'.repeat(43);
  const otherToken = 'B'.repeat(43);
  const legacyProfile = findOrCreateProfile(createEmptyState(), 'Carlos');
  addExpense(legacyProfile, 5000);
  storage.setItem(LEGACY_KEY, JSON.stringify({ sessions: [{ id: legacyProfile.id, name: 'Carlos', token }, { id: 'outro_perfil', name: 'Outro', token: otherToken }, { id: 'bad', name: 'Inválido', token: 'invalid' }], lastId: legacyProfile.id }));
  storage.writes = [];
  const client = clientFor(server, storage);
  assert.deepEqual(client.getLegacyProfiles().map(entry => entry.token), [token, otherToken]);
  assert.equal(client.profile, null);
  assert.deepEqual(storage.writes, []);
  await client.signUp({ name: 'Carlos', email: 'carlos@example.com', password: 'Senha-forte-2026' });
  await assert.rejects(client.claimLegacy(token), error => error.status === 422 && error.current === null);
  assert.equal(client.getLegacyProfiles().length, 2);
  assert.deepEqual(storage.writes, []);
  server.legacy.set(token, { profile: legacyProfile, revision: 7 });
  server.claimGate = deferred();
  const claiming = client.claimLegacy(token);
  await Promise.resolve();
  assert.equal(client.getLegacyProfiles().length, 2);
  server.claimGate.resolve();
  await claiming;
  assert.equal(client.profile.id, legacyProfile.id);
  assert.equal(client.revision, 7);
  assert.equal(client.profile.transactions[0].amount, 5000);
  const remaining = JSON.parse(storage.getItem(LEGACY_KEY));
  assert.deepEqual(remaining, { sessions: [{ id: 'outro_perfil', name: 'Outro', token: otherToken }], lastId: null });
  assert.equal(storage.getItem(LEGACY_KEY).includes(token), false);
  assert.equal(server.calls.at(-1).url, '/api/profile/claim');
  assert.deepEqual(server.calls.at(-1).body, { legacyToken: token });
});

test('perfil legado já vinculado não pode ser reivindicado por outra conta', async () => {
  const server = mockServer();
  const token = 'A'.repeat(43);
  const legacyProfile = findOrCreateProfile(createEmptyState(), 'Antigo');
  server.legacy.set(token, { profile: legacyProfile, revision: 3 });
  const first = clientFor(server);
  await first.signUp({ name: 'Ana', email: 'ana@example.com', password: 'Senha-forte-2026' });
  await first.claimLegacy(token);
  const second = clientFor(server);
  await second.signUp({ name: 'Bia', email: 'bia@example.com', password: 'Senha-forte-2026' });
  await assert.rejects(second.claimLegacy(token), error => error.status === 422);
  assert.equal(second.profile, null);
  assert.equal(server.records.get(first.user.id).profile.id, legacyProfile.id);
  assert.equal(server.records.has(second.user.id), false);
});

test('parser aceita somente fragmento de migração completo e não ativa acesso sem senha', async () => {
  const token = 'A'.repeat(43);
  assert.equal(parseAccessToken(`#perfil=${token}`), token);
  for (const value of [null, `?perfil=${token}`, `#perfil=${token}&x=1`, `#x=1&perfil=${token}`, '#perfil=short', `#perfil=${token}%20`]) assert.equal(parseAccessToken(value), null);
  const server = mockServer();
  const visitor = clientFor(server);
  await assert.rejects(visitor.claimLegacy(token), /Entre na sua conta/);
  await assert.rejects(visitor.claimLegacy('invalid'), error => error instanceof ApiError && error.status === 400);
  await assert.rejects(visitor.peek(), /Entre na sua conta/);
  assert.equal(server.calls.length, 0);
});

test('storage bloqueado não impede acesso por conta, configuração ou saída', async () => {
  const server = mockServer();
  const blocked = { getItem() { throw new DOMException('blocked', 'SecurityError'); }, setItem() { throw new DOMException('blocked', 'SecurityError'); } };
  const client = await accountFor(server, { storage: blocked });
  assert.deepEqual(client.getLegacyProfiles(), []);
  await client.mutate(profile => addExpense(profile, 900));
  await client.signOut();
  assert.equal(client.user, null);
  assert.equal(server.records.size, 1);
});

test('limites da nuvem impedem backup ou gravação grandes antes de enviar pedido parcial', async () => {
  const server = mockServer();
  const browser = server.browser();
  const originalFetch = browser.fetch;
  browser.fetch = async (...args) => {
    const response = await originalFetch(...args);
    const payload = await response.json();
    return { ...response, json: async () => payload === null ? null : ({ ...payload, limits: { maxBodyBytes: 4_000_000 } }) };
  };
  const client = await accountFor(server, { browser });
  assert.equal(client.maxBodyBytes, 4_000_000);
  assert.throws(() => client.validateProfileSize({ payload: 'a'.repeat(4_000_000) }), error => error.status === 413);
  const calls = server.calls.length;
  await assert.rejects(client._request('/profile', { method: 'PUT', body: { payload: 'a'.repeat(4_000_000) } }), error => error.status === 413);
  assert.equal(server.calls.length, calls);
  assert.equal(client.revision, 1);
});

test('mutações são serializadas, trabalham em cópias e sincronizam recorrências', async () => {
  const server = mockServer();
  const client = await accountFor(server);
  const before = clone(client.profile);
  const gate = deferred();
  const first = client.mutate(async profile => { await gate.promise; addExpense(profile, 10001); });
  const second = client.mutate(profile => {
    assert.equal(profile.transactions.length, 1);
    addExpense(profile, 20002);
    addRecurrence(profile, { description: 'Internet', type: 'expense', amount: 9900, categoryId: profile.categories[0].id, day: 20, startMonth: '2026-10' });
  });
  assert.deepEqual(client.profile, before);
  gate.resolve();
  await Promise.all([first, second]);
  assert.equal(client.revision, 3);
  assert.deepEqual(client.profile.transactions.map(item => item.amount), [10001, 20002, 9900]);
  assert.equal(client.profile.transactions.at(-1).status, 'pending');
  assert.equal(client.status, 'saved');
  assert.deepEqual(server.calls.filter(call => call.method === 'PUT').map(call => call.body.revision), [1, 2]);
});

test('conflito carrega versão atual, rejeita alteração e cancela edições antigas na fila', async () => {
  const server = mockServer();
  const client = await accountFor(server);
  const remote = server.records.get(client.user.id);
  remote.profile.displayName = 'Atualizado no celular';
  remote.revision = 2;
  const first = client.mutate(profile => addExpense(profile, 100));
  const queued = client.mutate(profile => addExpense(profile, 200));
  const result = await Promise.allSettled([first, queued]);
  assert.equal(result[0].status, 'rejected');
  assert.ok(result[0].reason instanceof ApiError);
  assert.equal(result[0].reason.status, 409);
  assert.equal(result[0].reason.current.revision, 2);
  assert.equal(result[1].status, 'rejected');
  assert.equal(client.profile.displayName, 'Atualizado no celular');
  assert.equal(client.profile.transactions.length, 0);
  assert.equal(client.revision, 2);
  assert.equal(client.status, 'error');
  assert.equal(server.calls.filter(call => call.method === 'PUT').length, 1);
  await client.mutate(profile => addExpense(profile, 300));
  assert.equal(client.revision, 3);
  assert.equal(client.profile.transactions[0].amount, 300);
});

test('falha de conexão mantém dados ativos e refresh não sobrescreve gravação em andamento', async () => {
  const server = mockServer();
  const client = await accountFor(server);
  const before = clone(client.profile);
  server.fail = true;
  await assert.rejects(client.mutate(profile => addExpense(profile)), /conexão/);
  assert.deepEqual(client.profile, before);
  await assert.rejects(client.refresh(), /conexão/);
  assert.deepEqual(client.profile, before);
  server.fail = false;
  const record = server.records.get(client.user.id);
  record.profile.displayName = 'Outro aparelho';
  record.revision = 2;
  server.getGate = deferred();
  const refresh = client.refresh();
  server.putGate = deferred();
  client.revision = 2;
  const mutation = client.mutate(profile => { profile.displayName = 'Minha alteração'; addExpense(profile); });
  await Promise.resolve();
  await Promise.resolve();
  server.getGate.resolve();
  await refresh;
  assert.equal(client.profile.displayName, before.displayName);
  server.putGate.resolve();
  await mutation;
  assert.equal(client.profile.displayName, 'Minha alteração');
  assert.equal(client.revision, 3);
  server.getGate = null;
  server.putGate = null;
  record.profile.displayName = 'Nova atualização';
  record.revision = 4;
  await client.refresh();
  assert.equal(client.profile.displayName, 'Nova atualização');
  assert.equal(client.revision, 4);
});

test('substituição preserva identidade ativa e sair cancela alteração ainda não enviada', async () => {
  const server = mockServer();
  const client = await accountFor(server);
  const id = client.profile.id;
  const userId = client.user.id;
  const imported = findOrCreateProfile(createEmptyState(), 'Backup');
  addExpense(imported, 123);
  await client.replaceProfile(imported);
  assert.equal(client.profile.id, id);
  assert.equal(client.profile.name, 'Backup');
  assert.equal(client.profile.transactions[0].amount, 123);
  const gate = deferred();
  const pending = client.mutate(async profile => { await gate.promise; addExpense(profile); });
  await Promise.resolve();
  const exiting = client.signOut();
  assert.equal(client.profile, null);
  gate.resolve();
  await assert.rejects(pending, /perfil selecionado mudou/);
  await exiting;
  assert.equal(server.records.get(userId).profile.transactions.length, 1);
  await assert.rejects(client.mutate(() => {}), /Abra seu perfil/);
});

test('sessão expirada remove dados visíveis e cancela mutações antigas', async () => {
  const server = mockServer();
  const client = await accountFor(server);
  let expired = 0;
  client.addEventListener('session-expired', () => expired++);
  server.sessions.delete(client.testBrowser.cookie);
  const first = client.mutate(profile => addExpense(profile, 100));
  const queued = client.mutate(profile => addExpense(profile, 200));
  const settled = await Promise.allSettled([first, queued]);
  assert.equal(settled[0].reason.status, 401);
  assert.equal(settled[1].status, 'rejected');
  assert.equal(client.user, null);
  assert.equal(client.profile, null);
  assert.equal(client.revision, null);
  assert.equal(expired, 1);
  assert.equal(server.calls.filter(call => call.method === 'PUT').length, 1);
});

test('saída durante login aguarda resposta tardia e revoga a sessão recém-criada', async () => {
  const server = mockServer();
  const owner = await accountFor(server);
  await owner.signOut();
  const client = clientFor(server);
  server.signInGate = deferred();
  const entering = client.signIn({ email: 'ana@example.com', password: 'Senha-forte-2026' });
  await Promise.resolve();
  await Promise.resolve();
  const exiting = client.signOut();
  assert.equal(client.user, null);
  server.signInGate.resolve();
  await assert.rejects(entering, /perfil selecionado mudou/);
  await exiting;
  assert.equal(client.testBrowser.cookie, null);
  assert.equal(client.user, null);
  assert.equal(client.profile, null);
  assert.equal(await client.restoreSession(), null);
});

test('saída nunca é pulada quando um novo login é enfileirado antes da resposta anterior', async () => {
  const server = mockServer();
  const owner = await accountFor(server);
  const profileId = owner.profile.id;
  await owner.signOut();
  const client = clientFor(server);
  server.signInGate = deferred();
  const entering = client.signIn({ email: 'ana@example.com', password: 'Senha-forte-2026' });
  await Promise.resolve();
  await Promise.resolve();
  const exiting = client.signOut();
  const newest = client.signIn({ email: 'ana@example.com', password: 'Senha-forte-2026' });
  const all = Promise.allSettled([entering, exiting, newest]);
  server.signInGate.resolve();
  const results = await all;
  assert.equal(results[0].status, 'rejected');
  assert.equal(results[1].status, 'fulfilled');
  assert.equal(results[2].status, 'fulfilled');
  assert.equal(server.sessions.size, 1);
  assert.equal(client.user.email, 'ana@example.com');
  assert.equal(client.profile.id, profileId);
  assert.equal(client.status, 'saved');
});

test('carregamento inicial envia identidade recebida do login antes de ativar o usuário', async () => {
  const server = mockServer();
  const client = await accountFor(server);
  const profileGet = server.calls.find(call => call.url === '/api/profile');
  assert.equal(profileGet.accountId, client.user.id);
  for (const call of server.calls.filter(call => call.url.startsWith('/api/auth/'))) assert.equal(call.accountId, undefined);
  for (const call of server.calls.filter(call => ['/api/profile', '/api/profiles'].includes(call.url))) assert.equal(call.accountId, client.user.id);
});

test('troca de conta em outra aba impede configurar nome e salário na conta errada', async () => {
  const server = mockServer();
  const browser = server.browser();
  const firstTab = clientFor(server, new Storage(), browser);
  await firstTab.signUp({ name: 'Ana', email: 'ana@example.com', password: 'Senha-forte-2026' });
  const anaId = firstTab.user.id;
  const secondTab = clientFor(server, new Storage(), browser);
  await secondTab.signUp({ name: 'Bia', email: 'bia@example.com', password: 'Senha-forte-2026' });
  const biaId = secondTab.user.id;
  let expired = 0;
  firstTab.addEventListener('session-expired', () => expired++);
  await assert.rejects(firstTab.completeSetup('Ana Silva', { amount: 300000, date: '2026-10-06' }), error => error.status === 401);
  assert.equal(server.records.has(anaId), false);
  assert.equal(server.records.has(biaId), false);
  assert.equal(firstTab.user, null);
  assert.equal(firstTab.profile, null);
  assert.equal(expired, 1);
  await secondTab.completeSetup('Bia Silva', { amount: 0, date: '2026-10-06' });
  assert.equal(secondTab.profile.name, 'Bia Silva');
  assert.equal(secondTab.profile.transactions.length, 0);
});

test('cookie trocado entre restaurar sessão e carregar perfil não mistura identidade ou finanças', async () => {
  const server = mockServer();
  const owner = await accountFor(server);
  const secondOwner = await accountFor(server, { email: 'bia@example.com', name: 'Bia' });
  const browser = owner.testBrowser;
  const restored = clientFor(server, new Storage(), browser);
  server.sessionGate = deferred();
  const restoring = restored.restoreSession();
  await Promise.resolve();
  await Promise.resolve();
  browser.cookie = secondOwner.testBrowser.cookie;
  server.sessionGate.resolve();
  await assert.rejects(restoring, error => error.status === 401);
  assert.equal(restored.user, null);
  assert.equal(restored.profile, null);
  assert.equal(restored.revision, null);
  assert.equal(restored.status, 'error');
});

test('troca de conta em outra aba limpa finanças antigas ao atualizar ou salvar', async () => {
  const server = mockServer();
  const owner = await accountFor(server);
  const browser = owner.testBrowser;
  const cachedTab = clientFor(server, new Storage(), browser);
  await cachedTab.restoreSession();
  const secondTab = await accountFor(server, { browser, email: 'bia@example.com', name: 'Bia' });
  await assert.rejects(owner.refresh(), error => error.status === 401);
  assert.equal(owner.user, null);
  assert.equal(owner.profile, null);
  await assert.rejects(cachedTab.mutate(profile => addExpense(profile, 1700)), error => error.status === 401);
  assert.equal(cachedTab.profile, null);
  assert.equal(secondTab.profile.transactions.length, 0);
});

test('cookie de outra conta não permite vincular legado e preserva a chave para tentar novamente', async () => {
  const server = mockServer();
  const browser = server.browser();
  const storage = new Storage();
  const token = 'Z'.repeat(43);
  const legacyProfile = findOrCreateProfile(createEmptyState(), 'Perfil anterior');
  storage.setItem(LEGACY_KEY, JSON.stringify({ sessions: [{ id: legacyProfile.id, name: legacyProfile.name, token }], lastId: legacyProfile.id }));
  storage.writes = [];
  server.legacy.set(token, { profile: legacyProfile, revision: 4 });
  const firstTab = clientFor(server, storage, browser);
  await firstTab.signUp({ name: 'Ana', email: 'ana@example.com', password: 'Senha-forte-2026' });
  const secondTab = clientFor(server, new Storage(), browser);
  await secondTab.signUp({ name: 'Bia', email: 'bia@example.com', password: 'Senha-forte-2026' });
  await assert.rejects(firstTab.claimLegacy(token), error => error.status === 401);
  assert.equal(server.legacy.get(token).owner, undefined);
  assert.equal(firstTab.user, null);
  assert.deepEqual(firstTab.getLegacyProfiles(), [{ id: legacyProfile.id, name: legacyProfile.name, token }]);
  assert.deepEqual(storage.writes, []);
});

test('vínculo gravado com resposta perdida preserva chave e permite repetir sem recriar perfil', async () => {
  const server = mockServer();
  const browser = server.browser();
  const storage = new Storage();
  const token = 'Y'.repeat(43);
  const legacyProfile = findOrCreateProfile(createEmptyState(), 'Histórico antigo');
  addExpense(legacyProfile, 5900);
  storage.setItem(LEGACY_KEY, JSON.stringify({ sessions: [{ id: legacyProfile.id, name: legacyProfile.name, token }], lastId: legacyProfile.id }));
  storage.writes = [];
  server.legacy.set(token, { profile: legacyProfile, revision: 6 });
  const originalFetch = browser.fetch;
  let loseReply = true;
  browser.fetch = async (...args) => {
    const response = await originalFetch(...args);
    if (args[0] === '/api/profile/claim' && loseReply) {
      loseReply = false;
      throw new TypeError('response lost after commit');
    }
    return response;
  };
  const client = clientFor(server, storage, browser);
  await client.signUp({ name: 'Ana', email: 'ana@example.com', password: 'Senha-forte-2026' });
  await assert.rejects(client.claimLegacy(token), /conexão/);
  assert.equal(client.profile, null);
  assert.equal(client.getLegacyProfiles().length, 1);
  assert.deepEqual(storage.writes, []);
  assert.equal(server.records.size, 1);
  const profile = await client.claimLegacy(token);
  assert.equal(profile.id, legacyProfile.id);
  assert.equal(profile.transactions[0].amount, 5900);
  assert.equal(client.revision, 6);
  assert.equal(server.records.size, 1);
  assert.equal(client.getLegacyProfiles().length, 0);
  assert.equal(storage.getItem(LEGACY_KEY), null);
  assert.equal(server.calls.filter(call => call.url === '/api/profiles').length, 0);
});
