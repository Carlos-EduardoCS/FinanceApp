import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createEmptyState, validateState, validateProfile, normalizeName, findOrCreateProfile, getProfile,
  addCategory, updateCategory, deleteCategory, addTransaction, updateTransaction, deleteTransaction,
  addRecurrence, updateRecurrence, toggleRecurrence, deleteRecurrence, syncRecurrences,
  getMonthSummary, getDailyCashFlow, getCategoryTotals, exportProfile, importProfileIntoState,
} from '../dist/model.mjs';

function setup(name = 'Ana Silva') {
  const state = createEmptyState();
  const profile = findOrCreateProfile(state, name);
  return { state, profile };
}
function category(profile, type = 'expense') { return profile.categories.find(item => item.type === type); }
function movement(profile, overrides = {}) {
  const type = overrides.type ?? 'expense';
  return { description: 'Compra', type, amount: 12345, date: '2026-10-05', categoryId: category(profile, type).id, status: 'paid', ...overrides };
}
function recurring(profile, overrides = {}) {
  return { description: 'Internet', type: 'expense', amount: 9990, categoryId: category(profile).id, day: 31, startMonth: '2026-01', active: true, ...overrides };
}
function clone(value) { return structuredClone(value); }

test('daily cash flow preserves dates, cents and negative balances and excludes pending and other months', () => {
  const { profile } = setup();
  addTransaction(profile, movement(profile, { amount: 501, date: '2026-11-01' }));
  addTransaction(profile, movement(profile, { type: 'income', amount: 10000, date: '2026-11-03' }));
  addTransaction(profile, movement(profile, { amount: 1999, date: '2026-11-03' }));
  addTransaction(profile, movement(profile, { amount: 800, status: 'pending', date: '2026-11-04' }));
  addTransaction(profile, movement(profile, { amount: 2000, date: '2026-10-31' }));
  const before = clone(profile);
  const days = getDailyCashFlow(profile, '2026-11');
  assert.equal(days.length, 30);
  assert.deepEqual(days[0], { date: '2026-11-01', income: 0, expense: 501, balance: -501 });
  assert.equal(days[1].balance, -501);
  assert.deepEqual(days[2], { date: '2026-11-03', income: 10000, expense: 1999, balance: 7500 });
  assert.equal(days[3].expense, 0);
  assert.equal(days.at(-1).balance, getMonthSummary(profile, '2026-11').balance);
  assert.deepEqual(profile, before);
  assert.equal(getDailyCashFlow(profile, '2028-02').length, 29);
  assert.equal(getDailyCashFlow(profile, '1900-02').length, 28);
  assert.ok(getDailyCashFlow(profile, '2026-12').every(day => day.balance === 0));
  assert.throws(() => getDailyCashFlow(profile, '2026-13'));
});

test('perfis começam vazios e mantêm dados pessoais separados', () => {
  const { state, profile } = setup('  Ána   Silva  ');
  assert.equal(normalizeName(' Ana  Silva '), 'Ana Silva');
  assert.equal(profile.name, 'Ána Silva');
  assert.equal(profile.displayName, 'Ána Silva');
  assert.equal(profile.transactions.length, 0);
  assert.equal(profile.recurrences.length, 0);
  assert.equal(profile.categories.length, 6);
  assert.equal(findOrCreateProfile(state, 'ana silva').id, profile.id);
  const second = findOrCreateProfile(state, 'Carlos');
  addTransaction(profile, movement(profile));
  assert.equal(second.transactions.length, 0);
  assert.notEqual(second.categories[0].id, profile.categories[0].id);
  assert.equal(state.lastProfileId, second.id);
  assert.equal(getProfile(state, 'inexistente'), null);
  assert.equal(getProfile(state, profile.id), profile);
});

test('CRUD de movimentações preserva centavos e rejeita valores não inteiros', () => {
  const { profile } = setup();
  const item = addTransaction(profile, movement(profile, { amount: 101 }));
  assert.equal(item.amount, 101);
  assert.equal(item.recurrenceId, null);
  for (const amount of [0, -1, 1.01, NaN, Infinity, 1_000_000_000_001, '101']) {
    assert.throws(() => addTransaction(profile, movement(profile, { amount })), /centavos/);
  }
  assert.equal(profile.transactions.length, 1);
  assert.equal(updateTransaction(profile, item.id, { description: 'Café', status: 'pending', amount: 250 }), item);
  assert.equal(item.amount, 250);
  assert.equal(item.description, 'Café');
  assert.throws(() => updateTransaction(profile, item.id, { type: 'income' }), /categoria/);
  assert.equal(item.type, 'expense');
  assert.equal(deleteTransaction(profile, item.id), item);
  assert.equal(profile.transactions.length, 0);
  assert.throws(() => deleteTransaction(profile, item.id), /encontrado/);
});

test('resumo distingue recebido/pago de pendente e filtra o mês', () => {
  const { profile } = setup();
  addTransaction(profile, movement(profile, { type: 'income', amount: 500000 }));
  addTransaction(profile, movement(profile, { type: 'income', status: 'pending', amount: 20000 }));
  addTransaction(profile, movement(profile, { amount: 12500 }));
  addTransaction(profile, movement(profile, { amount: 10500 }));
  addTransaction(profile, movement(profile, { status: 'pending', amount: 7000 }));
  addTransaction(profile, movement(profile, { date: '2026-09-30', amount: 999999 }));
  assert.deepEqual(getMonthSummary(profile, '2026-10'), {
    income: 500000, expense: 23000, balance: 477000, pendingIncome: 20000, pendingExpense: 7000, count: 5,
  });
  assert.deepEqual(getCategoryTotals(profile, '2026-10'), [{
    categoryId: category(profile).id, name: category(profile).name, color: category(profile).color, amount: 23000,
  }]);
  assert.equal(getMonthSummary(profile, '2026-11').count, 0);
});

test('categorias em uso não podem ser excluídas nem mudar de tipo', () => {
  const { profile } = setup();
  const extra = addCategory(profile, { name: 'Saúde', type: 'expense', color: '#90aabb' });
  assert.equal(extra.color, '#90AABB');
  assert.throws(() => addCategory(profile, { name: ' SAÚDE ', type: 'expense', color: '#90AABB' }), /Já existe/);
  const item = addTransaction(profile, movement(profile, { categoryId: extra.id }));
  assert.throws(() => deleteCategory(profile, extra.id), /em uso/);
  assert.throws(() => updateCategory(profile, extra.id, { type: 'income' }), /em uso/);
  updateCategory(profile, extra.id, { name: 'Cuidados pessoais' });
  assert.equal(extra.name, 'Cuidados pessoais');
  deleteTransaction(profile, item.id);
  const rule = addRecurrence(profile, recurring(profile, { categoryId: extra.id }));
  assert.throws(() => deleteCategory(profile, extra.id), /em uso/);
  deleteRecurrence(profile, rule.id);
  assert.equal(deleteCategory(profile, extra.id), extra);
  assert.throws(() => addCategory(profile, { name: 'Inválida', type: 'expense', color: 'red' }), /cor/);
});

test('recorrências são idempotentes e ajustam o dia ao fim do mês, incluindo ano bissexto', () => {
  const { profile } = setup();
  const rule = addRecurrence(profile, recurring(profile, { startMonth: '2024-01' }));
  const generated = syncRecurrences(profile, '2024-02-10');
  assert.deepEqual(generated.map(item => item.date), ['2024-01-31', '2024-02-29']);
  assert.ok(generated.every(item => item.status === 'pending' && item.recurrenceId === rule.id));
  assert.equal(syncRecurrences(profile, '2024-02-28').length, 0);
  assert.equal(syncRecurrences(profile, '2024-04-01').length, 2);
  assert.deepEqual(profile.transactions.map(item => item.date), ['2024-01-31', '2024-02-29', '2024-03-31', '2024-04-30']);
  assert.equal(validateProfile(profile).transactions.length, 4);
});

test('geração histórica tem limite e não lança antes do início ou para recorrências pausadas', () => {
  const { profile } = setup();
  const rule = addRecurrence(profile, recurring(profile, { startMonth: '1900-01' }));
  const generated = syncRecurrences(profile, '2026-10-05');
  assert.equal(generated.length, 24);
  assert.equal(generated[0].occurrence, '2024-11');
  assert.equal(generated.at(-1).occurrence, '2026-10');
  assert.equal(toggleRecurrence(profile, rule.id).active, false);
  assert.equal(syncRecurrences(profile, '2026-12-01').length, 0);
  addRecurrence(profile, recurring(profile, { startMonth: '2027-01' }));
  assert.equal(syncRecurrences(profile, '2026-12-01').length, 0);
});

test('retomar recorrência preserva lançamentos existentes e não recria meses pausados', () => {
  const { profile } = setup();
  const rule = addRecurrence(profile, recurring(profile, { startMonth: '2026-09' }));
  syncRecurrences(profile, '2026-09-01');
  updateTransaction(profile, profile.transactions[0].id, { status: 'paid' });
  const september = clone(profile.transactions[0]);
  toggleRecurrence(profile, rule.id, '2026-09-15');
  assert.equal(rule.pausedFromMonth, '2026-09');
  assert.equal(syncRecurrences(profile, '2026-10-15').length, 0);
  assert.deepEqual(profile.transactions[0], september);
  // Export/import or opening another device preserves the pause start.
  const restored = validateProfile(JSON.parse(exportProfile(profile)).profile);
  toggleRecurrence(restored, rule.id, '2026-11-05');
  assert.deepEqual(restored.recurrences[0].skipMonths, ['2026-10']);
  assert.equal(restored.recurrences[0].pausedFromMonth, null);
  assert.deepEqual(syncRecurrences(restored, '2026-11-05').map(item => item.occurrence), ['2026-11']);
  assert.deepEqual(restored.transactions[0], september);
  assert.equal(syncRecurrences(restored, '2026-12-05').length, 1);
  assert.ok(!restored.transactions.some(item => item.occurrence === '2026-10'));
});

test('pausa pelo formulário e criação inicialmente pausada seguem a mesma regra de retomada', () => {
  const { profile } = setup();
  const rule = addRecurrence(profile, recurring(profile, { startMonth: '2026-09', active: false }), '2026-09-03');
  assert.equal(rule.pausedFromMonth, '2026-09');
  updateRecurrence(profile, rule.id, { amount: 5000 }, '2026-10-01');
  assert.equal(rule.pausedFromMonth, '2026-09');
  updateRecurrence(profile, rule.id, { active: true }, '2026-11-05');
  assert.deepEqual(rule.skipMonths, ['2026-09', '2026-10']);
  assert.deepEqual(syncRecurrences(profile, '2026-11-05').map(item => item.occurrence), ['2026-11']);
  updateRecurrence(profile, rule.id, { active: false }, '2026-11-10');
  updateRecurrence(profile, rule.id, { active: true }, '2026-11-20');
  assert.equal(syncRecurrences(profile, '2026-11-20').length, 0);
  assert.equal(profile.transactions.length, 1);
});

test('backup antigo sem metadados de pausa é normalizado sem perder lançamentos existentes', () => {
  const { profile } = setup();
  const active = addRecurrence(profile, recurring(profile, { startMonth: '2026-09' }));
  syncRecurrences(profile, '2026-09-01');
  active.active = false;
  active.createdAt = '2026-09-01T00:00:00.000Z';
  delete active.pausedFromMonth;
  const migrated = validateProfile(profile);
  assert.equal(migrated.recurrences[0].pausedFromMonth, '2026-09');
  toggleRecurrence(migrated, active.id, '2026-11-01');
  assert.deepEqual(migrated.recurrences[0].skipMonths, ['2026-10']);
  assert.equal(syncRecurrences(migrated, '2026-11-01').length, 1);
  assert.equal(migrated.transactions[0].occurrence, '2026-09');
  const malformed = clone(migrated);
  malformed.recurrences[0].pausedFromMonth = '2026-10';
  assert.throws(() => validateProfile(malformed), /ativa/);
});

test('excluir ocorrência impede sua recriação e mantém outros meses ativos', () => {
  const { profile } = setup();
  const rule = addRecurrence(profile, recurring(profile, { startMonth: '2026-09' }));
  syncRecurrences(profile, '2026-10-05');
  const september = profile.transactions.find(item => item.occurrence === '2026-09');
  assert.equal(deleteTransaction(profile, september.id), september);
  assert.deepEqual(rule.skipMonths, ['2026-09']);
  assert.equal(syncRecurrences(profile, '2026-10-06').length, 0);
  assert.equal(profile.transactions.length, 1);
  assert.equal(syncRecurrences(profile, '2026-11-01').length, 1);
  assert.deepEqual(profile.transactions.map(item => item.occurrence), ['2026-10', '2026-11']);
  const restored = validateProfile(JSON.parse(exportProfile(profile)).profile);
  assert.equal(syncRecurrences(restored, '2026-11-02').length, 0);
  assert.throws(() => updateRecurrence(profile, rule.id, { skipMonths: ['2026-10'] }), /Exclua a movimentação/);
  assert.deepEqual(rule.skipMonths, ['2026-09']);
  assert.throws(() => validateProfile({ ...profile, recurrences: [{ ...rule, skipMonths: ['2026-09', '2026-09'] }] }), /repetidos/);
  assert.throws(() => validateProfile({ ...profile, recurrences: [{ ...rule, skipMonths: ['2026-13'] }] }), /mês/);
});

test('editar e excluir regra preserva histórico financeiro já gerado', () => {
  const { profile } = setup();
  const rule = addRecurrence(profile, recurring(profile, { startMonth: '2026-09' }));
  syncRecurrences(profile, '2026-09-01');
  const historical = profile.transactions[0];
  updateTransaction(profile, historical.id, { status: 'paid' });
  const before = clone(historical);
  updateRecurrence(profile, rule.id, { amount: 15000, description: 'Internet nova', day: 20 });
  assert.deepEqual(historical, before);
  syncRecurrences(profile, '2026-10-05');
  assert.equal(profile.transactions[1].amount, 15000);
  assert.equal(profile.transactions[1].date, '2026-10-20');
  assert.throws(() => updateTransaction(profile, historical.id, { date: '2026-10-01' }), /mês de origem/);
  deleteRecurrence(profile, rule.id);
  assert.equal(profile.transactions.length, 2);
  assert.ok(profile.transactions.every(item => item.recurrenceId === null && item.occurrence === null));
  assert.equal(historical.status, 'paid');
  assert.equal(validateProfile(profile).transactions.length, 2);
});

test('validação rejeita datas, referências e duplicações inválidas sem mutar origem', () => {
  const { state, profile } = setup();
  addTransaction(profile, movement(profile));
  const snapshot = clone(state);
  const valid = validateState(state);
  valid.profiles[0].displayName = 'Mudou';
  assert.deepEqual(state, snapshot);
  for (const changes of [{ date: '2026-02-29' }, { date: '2026-13-01' }, { status: 'deleted' }, { categoryId: 'missing' }, { type: 'income' }, { amount: 0 }]) {
    const broken = clone(state);
    Object.assign(broken.profiles[0].transactions[0], changes);
    assert.throws(() => validateState(broken));
  }
  const duplicate = clone(state);
  duplicate.profiles.push(clone(profile));
  assert.throws(() => validateState(duplicate), /repetidos/);
  const recurrence = addRecurrence(profile, recurring(profile, { startMonth: '2026-10' }));
  syncRecurrences(profile, '2026-10-05');
  const duplicateOccurrence = clone(profile);
  const generated = duplicateOccurrence.transactions.find(item => item.recurrenceId === recurrence.id);
  duplicateOccurrence.transactions.push({ ...generated, id: 'transaction_duplicate' });
  assert.throws(() => validateProfile(duplicateOccurrence), /duplicadas/);
  const badLink = clone(profile);
  badLink.transactions[0].recurrenceId = recurrence.id;
  assert.throws(() => validateProfile(badLink), /mês/);
});

test('nome completo, apelido e tema claro são independentes e validados', () => {
  const { profile } = setup('Ana Maria Silva');
  profile.displayName = 'Ana';
  profile.theme = 'light';
  const clean = validateProfile(profile);
  assert.equal(clean.name, 'Ana Maria Silva');
  assert.equal(clean.displayName, 'Ana');
  assert.equal(clean.theme, 'light');
  assert.throws(() => normalizeName('   '), /Nome/);
  assert.throws(() => validateProfile({ ...profile, theme: 'neon' }), /Tema/);
  assert.throws(() => validateProfile({ ...profile, avatar: 'https://example.com/avatar.svg' }), /Foto/);
  assert.throws(() => validateProfile({ ...profile, createdAt: '2026-02-31T00:00:00Z' }), /Data de criação/);
});

test('backup importa cópia independente com todos os relacionamentos preservados', () => {
  const { state, profile } = setup();
  addTransaction(profile, movement(profile, { type: 'income', amount: 123456 }));
  addRecurrence(profile, recurring(profile, { startMonth: '2026-10' }));
  syncRecurrences(profile, '2026-10-05');
  const before = clone(profile);
  const backup = exportProfile(profile);
  const imported = importProfileIntoState(state, backup);
  assert.equal(state.profiles.length, 2);
  assert.equal(imported.name, 'Ana Silva (importado)');
  assert.equal(imported.displayName, 'Ana Silva');
  assert.notEqual(imported.id, profile.id);
  assert.ok(imported.categories.every(item => !profile.categories.some(old => old.id === item.id)));
  assert.ok(imported.transactions.every(item => !profile.transactions.some(old => old.id === item.id)));
  assert.ok(imported.transactions.every(item => imported.categories.some(category => category.id === item.categoryId)));
  assert.equal(imported.transactions.find(item => item.recurrenceId).recurrenceId, imported.recurrences[0].id);
  assert.deepEqual(getMonthSummary(imported, '2026-10'), getMonthSummary(profile, '2026-10'));
  assert.deepEqual(profile, before);
  assert.equal(validateState(state).profiles.length, 2);
  assert.equal(importProfileIntoState(state, backup).name, 'Ana Silva (importado 2)');
});

test('backup inválido não altera dados e campos secretos/poluidores são rejeitados', () => {
  const { state, profile } = setup();
  const before = clone(state);
  assert.throws(() => importProfileIntoState(state, '{invalid'), /backup/);
  assert.throws(() => importProfileIntoState(state, JSON.stringify({ version: 2, profile })), /versão/);
  assert.throws(() => importProfileIntoState(state, JSON.stringify({ version: 1, profile: { ...profile, accessToken: 'secret' } })), /campos/);
  const malicious = JSON.parse(exportProfile(profile));
  malicious.profile.categories[0] = JSON.parse(JSON.stringify(malicious.profile.categories[0]).replace(/}$/, ',"__proto__":{"polluted":true}}'));
  assert.throws(() => importProfileIntoState(state, JSON.stringify(malicious)), /campos/);
  assert.equal({}.polluted, undefined);
  assert.deepEqual(state, before);
  const invalidReference = JSON.parse(exportProfile(profile));
  invalidReference.profile.transactions.push({ id: 'transaction_bad', ...movement(profile), categoryId: 'does_not_exist', recurrenceId: null, occurrence: null });
  assert.throws(() => importProfileIntoState(state, JSON.stringify(invalidReference)), /categoria/);
  assert.deepEqual(state, before);
});

test('backup de estado único é aceito e estado com múltiplos perfis exige seleção', () => {
  const { state } = setup();
  const destination = createEmptyState();
  assert.equal(importProfileIntoState(destination, JSON.stringify(state)).name, 'Ana Silva');
  findOrCreateProfile(state, 'Carlos');
  assert.throws(() => importProfileIntoState(destination, JSON.stringify(state)), /apenas um perfil/);
  assert.equal(destination.profiles.length, 1);
});

test('limite numérico mensal é validado antes de inserir, editar, importar ou sincronizar', () => {
  const { profile } = setup();
  const payload = movement(profile, { amount: 1_000_000_000_000 });
  profile.transactions = Array.from({ length: 9007 }, (_, index) => ({ id: `transaction_limit_${index}`, ...payload, recurrenceId: null, occurrence: null }));
  const remainder = Number.MAX_SAFE_INTEGER - 9007 * payload.amount;
  addTransaction(profile, movement(profile, { amount: remainder }));
  assert.equal(getMonthSummary(validateProfile(profile), '2026-10').expense, Number.MAX_SAFE_INTEGER);
  const count = profile.transactions.length;
  assert.throws(() => addTransaction(profile, movement(profile, { amount: 1 })), /total.*limite/i);
  assert.equal(profile.transactions.length, count);
  const pending = addTransaction(profile, movement(profile, { amount: 1, status: 'pending' }));
  assert.throws(() => updateTransaction(profile, pending.id, { status: 'paid' }), /total.*limite/i);
  assert.equal(pending.status, 'pending');
  const malicious = clone(profile);
  malicious.transactions.push({ id: 'transaction_overflow', ...movement(profile, { amount: 1 }), recurrenceId: null, occurrence: null });
  assert.throws(() => validateProfile(malicious), /total.*limite/i);
  const destination = createEmptyState();
  assert.throws(() => importProfileIntoState(destination, JSON.stringify({ version: 1, profile: malicious })), /total.*limite/i);
  assert.equal(destination.profiles.length, 0);
  // Pending and paid totals have independent limits; move the current pending item before testing recurrence overflow.
  updateTransaction(profile, pending.id, { date: '2026-11-01' });
  for (const transaction of profile.transactions) transaction.status = 'pending';
  addRecurrence(profile, recurring(profile, { startMonth: '2026-10', amount: 1 }));
  const beforeSync = profile.transactions.length;
  assert.throws(() => syncRecurrences(profile, '2026-10-05'), /total.*limite/i);
  assert.equal(profile.transactions.length, beforeSync);
  assert.equal(getMonthSummary(validateProfile(profile), '2026-10').pendingExpense, Number.MAX_SAFE_INTEGER);
});
