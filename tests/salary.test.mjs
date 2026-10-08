import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { startServer } from '../server.mjs';
import { createEmptyState, findOrCreateProfile, getDefaultSalary, setDefaultSalary,
  addTransaction, updateTransaction, deleteTransaction, addRecurrence, syncRecurrences,
  validateProfile, getMonthSummary, exportProfile, importProfileIntoState } from '../dist/model.mjs';

const setup = () => findOrCreateProfile(createEmptyState(), 'Ana');
const income = (profile, amount, date, description = 'Salário') => addTransaction(profile, {
  description, amount, date, type: 'income', status: 'paid',
  categoryId: profile.categories.find(item => item.type === 'income').id,
});

test('corrigir o salário substitui o valor original e não soma uma segunda entrada', () => {
  const profile = setup();
  setDefaultSalary(profile, 300000, '2026-10-07');
  const id = profile.salary.transactionId;
  const date = profile.transactions[0].date;
  setDefaultSalary(profile, 347850, '2026-10-10');
  assert.equal(profile.transactions.length, 1);
  assert.equal(profile.salary.transactionId, id);
  assert.equal(profile.transactions[0].date, date);
  assert.equal(getDefaultSalary(profile), 347850);
  assert.equal(getMonthSummary(profile, '2026-10').balance, 347850);
  setDefaultSalary(profile, 347850, '2026-10-10');
  assert.equal(profile.transactions.length, 1);
});

test('perfis antigos exibem o salário existente e a correção preserva seu identificador', () => {
  const profile = setup();
  const original = income(profile, 3000000, '2026-10-07');
  assert.equal(Object.hasOwn(profile, 'salary'), false);
  assert.equal(getDefaultSalary(profile), 3000000);
  setDefaultSalary(profile, 300000, '2026-10-08');
  assert.equal(profile.transactions.length, 1);
  assert.equal(profile.salary.transactionId, original.id);
  assert.equal(profile.transactions[0].amount, 300000);
});

test('outros recebimentos e meses anteriores permanecem intactos', () => {
  const profile = setup();
  setDefaultSalary(profile, 300000, '2026-09-07');
  const previous = structuredClone(profile.transactions[0]);
  // A separate income category identifies non-salary receipts.
  profile.categories.push({ id: 'income_extra', name: 'Outras entradas', type: 'income', color: '#8595AA' });
  const extra = addTransaction(profile, { description: 'Trabalho extra', amount: 50000, date: '2026-10-05', type: 'income', categoryId: 'income_extra', status: 'paid' });
  setDefaultSalary(profile, 350000, '2026-10-07');
  const id = profile.salary.transactionId;
  setDefaultSalary(profile, 375025, '2026-10-09');
  assert.equal(profile.transactions.length, 3);
  assert.equal(profile.salary.transactionId, id);
  assert.deepEqual(profile.transactions.find(item => item.id === previous.id), previous);
  assert.deepEqual(profile.transactions.find(item => item.id === extra.id), extra);
  assert.equal(getMonthSummary(profile, '2026-10').income, 425025);
});

test('zero retira apenas o salário atual e uma nova correção cria uma única entrada', () => {
  const profile = setup();
  setDefaultSalary(profile, 300000, '2026-09-07');
  setDefaultSalary(profile, 350000, '2026-10-07');
  setDefaultSalary(profile, 0, '2026-10-08');
  assert.equal(profile.transactions.length, 1);
  assert.equal(getMonthSummary(profile, '2026-09').income, 300000);
  assert.deepEqual(profile.salary, { amount: 0, transactionId: null });
  setDefaultSalary(profile, 0, '2026-10-09');
  assert.equal(profile.transactions.length, 1);
  setDefaultSalary(profile, 12345, '2026-10-10');
  assert.equal(profile.transactions.length, 2);
  assert.equal(getMonthSummary(profile, '2026-10').income, 12345);
});

test('salário pendente permanece pendente após a correção do valor', () => {
  const profile = setup();
  const salary = income(profile, 300000, '2026-10-07');
  updateTransaction(profile, salary.id, { status: 'pending' });
  setDefaultSalary(profile, 350000, '2026-10-08');
  assert.equal(profile.transactions[0].status, 'pending');
  assert.equal(getMonthSummary(profile, '2026-10').income, 0);
  assert.equal(getMonthSummary(profile, '2026-10').pendingIncome, 350000);
});

test('editar ou excluir o lançamento vinculado mantém os dados do salário consistentes', () => {
  const profile = setup();
  setDefaultSalary(profile, 300000, '2026-10-07');
  const id = profile.salary.transactionId;
  updateTransaction(profile, id, { amount: 320000 });
  assert.equal(getDefaultSalary(profile), 320000);
  deleteTransaction(profile, id);
  assert.equal(profile.salary.transactionId, null);
  assert.equal(getDefaultSalary(profile), 320000);
  assert.equal(validateProfile(profile).transactions.length, 0);
});

test('backup preserva o salário e remapeia sua referência ao importar', () => {
  const profile = setup();
  setDefaultSalary(profile, 347850, '2026-10-07');
  const imported = importProfileIntoState(createEmptyState(), exportProfile(profile));
  assert.equal(getDefaultSalary(imported), 347850);
  assert.notEqual(imported.salary.transactionId, profile.salary.transactionId);
  assert.equal(imported.salary.transactionId, imported.transactions[0].id);
  setDefaultSalary(imported, 350000, '2026-10-08');
  assert.equal(imported.transactions.length, 1);
  assert.equal(profile.transactions[0].amount, 347850);
});

test('valores, datas e referências inválidos são recusados sem alteração parcial', () => {
  const profile = setup();
  setDefaultSalary(profile, 300000, '2026-10-07');
  const original = structuredClone(profile);
  for (const amount of [-1, 1.5, NaN, Infinity, '300000', 1_000_000_000_001]) {
    assert.throws(() => setDefaultSalary(profile, amount, '2026-10-08'), /salário/);
    assert.deepEqual(profile, original);
  }
  assert.throws(() => setDefaultSalary(profile, 300000, '2026-02-30'), /data/i);
  assert.throws(() => validateProfile({ ...profile, salary: { amount: 1, transactionId: 'missing' } }), /lançamento inválido/);
  assert.throws(() => validateProfile({ ...profile, salary: { amount: -1, transactionId: null } }), /salário/);
  assert.deepEqual(profile, original);
});

test('um mês ambíguo exige correção da movimentação específica e não duplica recebimentos', () => {
  const profile = setup();
  income(profile, 300000, '2026-10-07');
  income(profile, 100000, '2026-10-09');
  const original = structuredClone(profile);
  assert.throws(() => setDefaultSalary(profile, 350000, '2026-10-10'), /mais de um salário/);
  assert.deepEqual(profile, original);
});

test('salário recorrente não recebe uma segunda entrada manual', () => {
  const profile = setup();
  addRecurrence(profile, { description: 'Salário', type: 'income', amount: 300000,
    categoryId: profile.categories.find(item => item.type === 'income').id, day: 7, startMonth: '2026-10', active: true });
  syncRecurrences(profile, '2026-10-07');
  const original = structuredClone(profile);
  assert.throws(() => setDefaultSalary(profile, 350000, '2026-10-08'), /Contas recorrentes/);
  assert.deepEqual(profile, original);
});

test('recebimentos com descrições longas não impedem a leitura do salário', () => {
  const profile = setup();
  profile.categories.push({ id: 'extra', name: 'Extras', type: 'income', color: '#8595AA' });
  addTransaction(profile, { description: 'A'.repeat(120), type: 'income', amount: 100, date: '2026-10-07', status: 'paid', categoryId: 'extra' });
  assert.equal(getDefaultSalary(profile), 0);
});

test('cadastro, correção, leitura em outra sessão e conflito persistem o salário pela API', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'finance-salary-http-'));
  const server = await startServer({ dataDir: directory, host: '127.0.0.1', port: 0,
    databaseURL: '', authSecret: 'finance-salary-test-secret-only-private-fixtures-2026', authBaseURL: undefined });
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await rm(directory, { recursive: true, force: true }); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const email = `salary-${randomBytes(8).toString('hex')}@example.test`, password = 'Only-Test-2026-Salary';
  async function auth(path, body) {
    const response = await fetch(origin + '/api/auth/' + path, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(response.status, 200);
    return { body: await response.json(), cookie: response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ') };
  }
  const owner = await auth('sign-up/email', { email, password, name: 'Ana' });
  const headers = { Origin: origin, Cookie: owner.cookie, 'Content-Type': 'application/json', 'X-Finance-Account': owner.body.user.id };
  const created = await fetch(origin + '/api/profiles', { method: 'POST', headers, body: JSON.stringify({ name: 'Ana', initialSalary: { amount: 3000000, date: '2026-10-07' } }) });
  assert.equal(created.status, 201);
  const initial = await created.json();
  assert.equal(initial.profile.salary.transactionId, initial.profile.transactions[0].id);
  const corrected = structuredClone(initial.profile);
  setDefaultSalary(corrected, 300000, '2026-10-08');
  const saved = await fetch(origin + '/api/profile', { method: 'PUT', headers, body: JSON.stringify({ profile: corrected, revision: initial.revision }) });
  assert.equal(saved.status, 200);
  const current = await saved.json();
  assert.equal(current.profile.transactions.length, 1);
  assert.equal(current.profile.salary.amount, 300000);
  const device = await auth('sign-in/email', { email, password });
  const restored = await fetch(origin + '/api/profile', { headers: { Cookie: device.cookie, 'X-Finance-Account': owner.body.user.id } });
  assert.equal(restored.status, 200);
  assert.deepEqual(await restored.json(), current);
  const stale = await fetch(origin + '/api/profile', { method: 'PUT', headers, body: JSON.stringify({ profile: initial.profile, revision: initial.revision }) });
  assert.equal(stale.status, 409);
});
