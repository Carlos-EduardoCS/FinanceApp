import test from 'node:test';
import assert from 'node:assert/strict';
import { FinanceClient, ApiError, parseAccessToken } from '../dist/client.mjs';
import { createEmptyState, findOrCreateProfile, addTransaction, addRecurrence } from '../dist/model.mjs';

const clone = value => structuredClone(value);
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
class Storage {
  constructor() { this.values = new Map(); }
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, value); }
}
function mockServer() {
  const records = new Map();
  const calls = [];
  let nextToken = 0;
  const server = {
    records, calls, fail: false, getGate: null, putGate: null,
    fetch: async (url, options) => {
      calls.push({ url, method: options.method, body: options.body ? JSON.parse(options.body) : null, authorization: options.headers.Authorization });
      if (server.fail) throw new TypeError('fetch failed');
      const reply = (status, data) => ({ status, ok: status >= 200 && status < 300, json: async () => clone(data) });
      if (url === '/api/profiles' && options.method === 'POST') {
        const input = JSON.parse(options.body);
        const profile = findOrCreateProfile(createEmptyState(), input.name);
        if (input.initialSalary?.amount > 0) addTransaction(profile, {
          description: 'Salário', type: 'income', amount: input.initialSalary.amount, date: input.initialSalary.date,
          categoryId: profile.categories.find(category => category.name === 'Salário' && category.type === 'income').id,
          status: 'paid',
        });
        const token = String.fromCharCode(65 + nextToken++).repeat(43);
        records.set(token, { profile, revision: 1 });
        return reply(201, { profile, revision: 1, accessToken: token });
      }
      assert.equal(url, '/api/profile');
      const token = options.headers.Authorization?.slice(7);
      const record = records.get(token);
      if (!record) return reply(401, { error: 'Este perfil precisa de um link de acesso válido.' });
      if (options.method === 'GET') {
        const snapshot = clone(record);
        if (server.getGate) await server.getGate.promise;
        return reply(200, snapshot);
      }
      assert.equal(options.method, 'PUT');
      if (server.putGate) await server.putGate.promise;
      const { profile, revision } = JSON.parse(options.body);
      if (revision !== record.revision) return reply(409, { error: 'Conflito', ...record });
      assert.equal(profile.id, record.profile.id);
      record.profile = profile;
      record.revision += 1;
      return reply(200, record);
    },
  };
  return server;
}
function clientFor(server, storage = new Storage()) {
  return new FinanceClient({ fetchImpl: server.fetch, storage, location: { origin: 'https://financas.example', pathname: '/app/', search: '?private=ignored' }, today: () => '2026-10-05' });
}
function addExpense(profile, amount = 12345) {
  addTransaction(profile, { description: 'Mercado', type: 'expense', amount, date: '2026-10-05', categoryId: profile.categories.find(item => item.type === 'expense').id, status: 'paid' });
}

test('a static HTML preview cannot activate a profile or save an access key', async () => {
  const storage = new Storage();
  const client = new FinanceClient({ storage, fetchImpl: async () => new Response('<!doctype html><html>Preview</html>', { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }) });
  await assert.rejects(client.enter('Teste de conexão', null, { amount: 3000000, date: '2026-10-06' }), /Inicie o projeto com iniciar\.cmd/);
  assert.equal(client.profile, null);
  assert.equal(client.token, null);
  assert.deepEqual(client.getSavedProfiles(), []);
  assert.equal(client.status, 'error');
});

test('a platform payload limit explains the failure even when Vercel replies with HTML', async () => {
  const client = new FinanceClient({ storage: new Storage(), fetchImpl: async () => new Response('<html>FUNCTION_PAYLOAD_TOO_LARGE</html>', { status: 413, headers: { 'Content-Type': 'text/html' } }) });
  await assert.rejects(client.enter('Perfil teste'), error => error instanceof ApiError && error.status === 413 && /tamanho permitido/.test(error.message));
  assert.equal(client.profile, null);
  assert.deepEqual(client.getSavedProfiles(), []);
});

test('cloud limits prevent an oversized backup or save from creating a partial request', async () => {
  const server = mockServer();
  const client = new FinanceClient({ storage: new Storage(), fetchImpl: async (...args) => {
    const response = await server.fetch(...args);
    const payload = await response.json();
    return { ...response, json: async () => ({ ...payload, limits: { maxBodyBytes: 4_000_000 } }) };
  } });
  await client.enter('Perfil teste');
  assert.equal(client.maxBodyBytes, 4_000_000);
  assert.throws(() => client.validateProfileSize({ payload: 'a'.repeat(4_000_000) }), error => error.status === 413);
  const calls = server.calls.length;
  await assert.rejects(client._request('/profile', { method: 'PUT', token: client.token, body: { payload: 'a'.repeat(4_000_000) } }), error => error.status === 413);
  assert.equal(server.calls.length, calls);
  assert.equal(client.revision, 1);
});

test('an unsupported preview POST explains the correct way to start the app', async () => {
  for (const status of [404, 405, 501]) {
    const client = new FinanceClient({ storage: new Storage(), fetchImpl: async () => new Response('', { status }) });
    await assert.rejects(client.enter('Teste de conexão'), /não está conectado ao servidor do app/);
    assert.equal(client.profile, null);
  }
});

test('a malformed API reply remains an error and is not retried as a new profile', async () => {
  let calls = 0;
  const client = new FinanceClient({ storage: new Storage(), fetchImpl: async () => { calls++; return new Response('{', { status: 201, headers: { 'Content-Type': 'application/json' } }); } });
  await assert.rejects(client.enter('Teste de conexão'), /Não foi possível ler a resposta/);
  assert.equal(calls, 1);
  assert.equal(client.profile, null);
  assert.equal(client.token, null);
});

test('acesso por nome cria conta distinta e metadados locais nunca incluem finanças', async () => {
  const server = mockServer();
  const storage = new Storage();
  const client = clientFor(server, storage);
  const statuses = [];
  client.addEventListener('status', event => statuses.push(event.detail));
  const first = await client.enter('Ana Silva');
  const firstToken = client.token;
  assert.equal(client.revision, 1);
  assert.deepEqual(statuses, ['saving', 'saved']);
  assert.equal(client.getLastSession().id, first.id);
  assert.equal(client.personalLink(), `https://financas.example/app/#perfil=${firstToken}`);
  const remembered = JSON.parse(storage.getItem('minhasfinancas.sessions.v1'));
  assert.deepEqual(Object.keys(remembered.sessions[0]).sort(), ['id', 'name', 'token']);
  assert.equal(storage.getItem('minhasfinancas.sessions.v1').includes('transactions'), false);
  client.leave();
  await client.enter('Ana Silva');
  assert.notEqual(client.profile.id, first.id);
  assert.notEqual(client.token, firstToken);
  assert.equal(server.records.size, 2);
  assert.equal(client.getSavedProfiles().length, 2);
  await client.enter('nome ignorado', firstToken);
  assert.equal(client.profile.id, first.id);
  assert.equal(client.profile.name, 'Ana Silva');
});

test('salário inicial vai junto com criação e nunca é enviado novamente ao retornar por token', async () => {
  const server = mockServer();
  const client = clientFor(server);
  const salary = { amount: 347850, date: '2026-10-06' };
  await client.enter('Ana', null, salary);
  const token = client.token;
  const transactionId = client.profile.transactions[0].id;
  assert.deepEqual(server.calls[0].body, { name: 'Ana', initialSalary: salary });
  assert.equal(server.calls[0].method, 'POST');
  assert.equal(server.calls.length, 1);
  assert.equal(client.profile.transactions.length, 1);
  assert.equal(client.profile.transactions[0].amount, salary.amount);
  assert.equal(client.revision, 1);
  client.leave();
  // Even a malformed salary argument is irrelevant when the private token identifies an existing profile.
  await client.enter(undefined, token, { amount: -1, date: 'invalid', unexpected: true });
  assert.equal(server.calls.at(-1).method, 'GET');
  assert.equal(server.calls.at(-1).body, null);
  assert.equal(server.calls.filter(call => call.method === 'POST').length, 1);
  assert.equal(server.calls.filter(call => call.method === 'PUT').length, 0);
  assert.equal(client.profile.transactions.length, 1);
  assert.equal(client.profile.transactions[0].id, transactionId);
  assert.equal(client.revision, 1);
});

test('salário zero é enviado explicitamente e preserva o perfil sem lançamentos', async () => {
  const server = mockServer();
  const client = clientFor(server);
  await client.enter('Ana', null, { amount: 0, date: '2026-10-06' });
  assert.deepEqual(server.calls[0].body.initialSalary, { amount: 0, date: '2026-10-06' });
  assert.equal(client.profile.transactions.length, 0);
});

test('peek e parsing do link privado não ativam perfil nem aceitam tokens em outros formatos', async () => {
  const server = mockServer();
  const owner = clientFor(server);
  await owner.enter('Ana');
  const visitor = clientFor(server);
  const peek = await visitor.peek(owner.token);
  assert.equal(peek.profile.id, owner.profile.id);
  assert.equal(visitor.profile, null);
  assert.equal(visitor.status, 'idle');
  assert.equal(parseAccessToken(`#perfil=${owner.token}`), owner.token);
  for (const value of [null, `?perfil=${owner.token}`, `#perfil=${owner.token}&x=1`, `#x=1&perfil=${owner.token}`, '#perfil=short', `#perfil=${owner.token}%20`]) assert.equal(parseAccessToken(value), null);
  await assert.rejects(visitor.peek('invalid'), error => error instanceof ApiError && error.status === 400);
});

test('mutações são serializadas, trabalham em cópias e sincronizam recorrências', async () => {
  const server = mockServer();
  const client = clientFor(server);
  await client.enter('Ana');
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
  const client = clientFor(server);
  await client.enter('Ana');
  const remote = server.records.get(client.token);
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

test('falha de conexão mantém dados ativos e refresh não sobrescreve uma gravação em andamento', async () => {
  const server = mockServer();
  const client = clientFor(server);
  await client.enter('Ana');
  const before = clone(client.profile);
  server.fail = true;
  await assert.rejects(client.mutate(profile => addExpense(profile)), /conexão/);
  assert.deepEqual(client.profile, before);
  assert.equal(client.status, 'error');
  await assert.rejects(client.refresh(), /conexão/);
  assert.deepEqual(client.profile, before);
  server.fail = false;
  const record = server.records.get(client.token);
  record.profile.displayName = 'Outro aparelho';
  record.revision = 2;
  server.getGate = deferred();
  const refresh = client.refresh();
  server.putGate = deferred();
  // Use current revision deliberately for this focused race test, while leaving current content unchanged.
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

test('storage bloqueado usa memória e esquecer sessão não remove perfil remoto', async () => {
  const server = mockServer();
  const blocked = { getItem() { throw new DOMException('blocked', 'SecurityError'); }, setItem() { throw new DOMException('blocked', 'SecurityError'); } };
  const client = clientFor(server, blocked);
  await client.enter('Carlos');
  const id = client.profile.id;
  const token = client.token;
  assert.equal(client.getLastSession().token, token);
  const calls = server.calls.length;
  client.forgetSession(id);
  assert.equal(client.getSavedProfiles().some(entry => entry.id === id), false);
  assert.equal(client.getLastSession(), null);
  assert.equal(client.profile.id, id);
  assert.equal(server.calls.length, calls);
  assert.ok(server.records.has(token));
  client.leave();
  assert.equal(client.profile, null);
  assert.equal(client.token, null);
  assert.equal(client.status, 'idle');
});

test('substituição preserva identidade ativa e sair cancela alteração ainda não enviada', async () => {
  const server = mockServer();
  const client = clientFor(server);
  await client.enter('Ana');
  const id = client.profile.id;
  const imported = findOrCreateProfile(createEmptyState(), 'Backup');
  addExpense(imported, 123);
  await client.replaceProfile(imported);
  assert.equal(client.profile.id, id);
  assert.equal(client.profile.name, 'Backup');
  assert.equal(client.profile.transactions[0].amount, 123);
  const gate = deferred();
  const pending = client.mutate(async profile => { await gate.promise; addExpense(profile); });
  await Promise.resolve();
  client.leave();
  gate.resolve();
  await assert.rejects(pending, /perfil selecionado mudou/);
  assert.equal(client.profile, null);
  assert.equal(server.records.get('A'.repeat(43)).profile.transactions.length, 1);
  await assert.rejects(client.mutate(() => {}), /Abra seu perfil/);
});
