import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import * as M from '../dist/model.mjs';
import { startServer } from '../server.mjs';

const setup = () => M.findOrCreateProfile(M.createEmptyState(), 'Ana');
const payload = (changes = {}) => ({ name: 'Reserva de emergência', targetAmount: 1000000, targetDate: '2027-04-30', ...changes });

test('goals and contributions track exact cents without changing salary, transactions or cash flow', () => {
  const profile = setup();
  M.setDefaultSalary(profile, 300000, '2026-11-01');
  const finances = structuredClone({ transactions: profile.transactions, salary: profile.salary, summary: M.getMonthSummary(profile, '2026-11') });
  const goal = M.addGoal(profile, payload());
  const first = M.addGoalContribution(profile, goal.id, { amount: 250000, date: '2026-11-26' });
  const second = M.addGoalContribution(profile, goal.id, { amount: 101, date: '2026-11-26' });
  assert.deepEqual(M.getGoalSummary(goal, '2026-11-26'), { saved: 250101, remaining: 749899, completed: false, overdue: false, percentage: 25, monthlySuggestion: 124984 });
  M.updateGoal(profile, goal.id, { name: 'Minha reserva', targetAmount: 200000, targetDate: null });
  assert.equal(M.getGoalSummary(goal).completed, true);
  assert.equal(M.getGoalSummary(goal).percentage, 100);
  M.deleteGoalContribution(profile, goal.id, first.id);
  assert.equal(M.getGoalSummary(goal).saved, 101);
  assert.equal(goal.contributions[0].id, second.id);
  assert.deepEqual({ transactions: profile.transactions, salary: profile.salary, summary: M.getMonthSummary(profile, '2026-11') }, finances);
  assert.equal(M.deleteGoal(profile, goal.id).name, 'Minha reserva');
  assert.equal(profile.goals.length, 0);
});

test('monthly suggestion includes this month, rounds cents upward and handles missing, overdue and completed deadlines', () => {
  const profile = setup();
  const goal = M.addGoal(profile, payload({ targetAmount: 100, targetDate: '2027-01-01' }));
  assert.equal(M.getGoalSummary(goal, '2026-11-26').monthlySuggestion, 34);
  assert.equal(M.getGoalSummary(goal, '2027-01-01').monthlySuggestion, 100);
  assert.equal(M.getGoalSummary(goal, '2027-01-02').overdue, true);
  assert.equal(M.getGoalSummary(goal, '2027-01-02').monthlySuggestion, null);
  M.updateGoal(profile, goal.id, { targetDate: null });
  assert.equal(M.getGoalSummary(goal).monthlySuggestion, null);
  M.updateGoal(profile, goal.id, { targetDate: '2026-01-01' });
  M.addGoalContribution(profile, goal.id, { amount: 110, date: '2026-11-26' });
  assert.equal(M.getGoalSummary(goal).completed, true);
  assert.equal(M.getGoalSummary(goal).overdue, false);
  assert.equal(M.getGoalSummary(goal).remaining, 0);
  assert.equal(M.getGoalSummary(goal).percentage, 100);
  assert.throws(() => M.getGoalSummary(goal, '2026-02-30'));
});

test('invalid inputs, overflow and limits fail without partially mutating the profile', () => {
  const profile = setup();
  for (const targetAmount of [0, -1, 1.5, NaN, Infinity, '100', 1_000_000_000_001]) {
    const before = structuredClone(profile);
    assert.throws(() => M.addGoal(profile, payload({ targetAmount })));
    assert.deepEqual(profile, before);
  }
  for (const changes of [{ name: '' }, { name: 'A'.repeat(81) }, { targetDate: '2026-02-30' }])
    assert.throws(() => M.addGoal(profile, payload(changes)));
  const goal = M.addGoal(profile, payload());
  const before = structuredClone(profile);
  assert.throws(() => M.updateGoal(profile, goal.id, { targetAmount: 0 }));
  assert.throws(() => M.addGoalContribution(profile, goal.id, { amount: 0, date: '2026-11-26' }));
  assert.throws(() => M.addGoalContribution(profile, goal.id, { amount: 100, date: '2026-02-30' }));
  assert.throws(() => M.addGoalContribution(profile, 'missing', { amount: 100, date: '2026-11-26' }));
  assert.throws(() => M.deleteGoalContribution(profile, goal.id, 'missing'));
  assert.deepEqual(profile, before);
  M.addGoalContribution(profile, goal.id, { amount: 1_000_000_000_000, date: '2026-11-26' });
  const full = structuredClone(profile);
  assert.throws(() => M.addGoalContribution(profile, goal.id, { amount: 1, date: '2026-11-26' }));
  assert.deepEqual(profile, full);
  const limited = setup();
  for (let index = 0; index < 100; index++) M.addGoal(limited, payload());
  assert.throws(() => M.addGoal(limited, payload()), /100 metas/);
});

test('validation and backups preserve old profiles and goal history while remapping imported IDs', () => {
  const profile = setup();
  assert.deepEqual(M.validateProfile(profile), profile);
  assert.equal(Object.hasOwn(M.importProfileIntoState(M.createEmptyState(), M.exportProfile(profile)), 'goals'), false);
  const goal = M.addGoal(profile, payload());
  M.addGoalContribution(profile, goal.id, { amount: 250000, date: '2026-11-26' });
  assert.deepEqual(M.validateProfile(profile), profile);
  const imported = M.importProfileIntoState(M.createEmptyState(), M.exportProfile(profile));
  assert.notEqual(imported.goals[0].id, goal.id);
  assert.notEqual(imported.goals[0].contributions[0].id, goal.contributions[0].id);
  assert.equal(M.getGoalSummary(imported.goals[0], '2026-11-26').saved, 250000);
  for (const alter of [
    p => p.goals.push(structuredClone(p.goals[0])),
    p => p.goals[0].contributions.push(structuredClone(p.goals[0].contributions[0])),
    p => p.goals[0].contributions[0].amount = -1,
    p => p.goals[0].targetDate = 'invalid',
    p => p.goals[0].token = 'not-allowed',
    p => p.goals = null,
    p => p.goals[0].contributions = Array.from({ length: 1001 }, () => structuredClone(p.goals[0].contributions[0])),
  ]) {
    const invalid = structuredClone(profile);
    alter(invalid);
    assert.throws(() => M.validateProfile(invalid));
    const destination = M.createEmptyState();
    assert.throws(() => M.importProfileIntoState(destination, JSON.stringify({ version: 1, profile: invalid })));
    assert.equal(destination.profiles.length, 0);
  }
});

test('API sync, conflicts, ownership, legacy writes and explicit clearing preserve goals safely', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'aurora-goals-test-'));
  const server = await startServer({ dataDir, host: '127.0.0.1', port: 0, databaseURL: '', cloud: false,
    authSecret: 'aurora-goals-test-only-secret-not-production', authBaseURL: undefined });
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await rm(dataDir, { recursive: true, force: true }); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const email = `goals-${randomBytes(6).toString('hex')}@example.test`, password = 'Goals-Test-Only-2026!';
  async function auth(path, fields) {
    const response = await fetch(origin + '/api/auth/' + path, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(fields) });
    assert.equal(response.status, 200);
    return { user: (await response.json()).user, cookie: response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ') };
  }
  const owner = await auth('sign-up/email', { email, password, name: 'Ana' });
  const headers = { Origin: origin, Cookie: owner.cookie, 'Content-Type': 'application/json', 'X-Finance-Account': owner.user.id };
  const create = await fetch(origin + '/api/profiles', { method: 'POST', headers, body: JSON.stringify({ name: 'Ana', initialSalary: { amount: 300000, date: '2026-11-01' } }) });
  assert.equal(create.status, 201);
  let current = await create.json();
  const original = structuredClone(current.profile);
  const goal = M.addGoal(current.profile, payload());
  M.addGoalContribution(current.profile, goal.id, { amount: 250000, date: '2026-11-26' });
  const put = (profile, revision, accountHeaders = headers) => fetch(origin + '/api/profile', { method: 'PUT', headers: accountHeaders, body: JSON.stringify({ profile, revision }) });
  const saved = await put(current.profile, current.revision);
  assert.equal(saved.status, 200);
  current = await saved.json();
  const second = await auth('sign-in/email', { email, password });
  const restored = await fetch(origin + '/api/profile', { headers: { Cookie: second.cookie, 'X-Finance-Account': owner.user.id } });
  assert.deepEqual(await restored.json(), current);
  const stale = await put(original, 1);
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).profile.goals[0].contributions[0].amount, 250000);
  const invalid = structuredClone(current.profile);
  invalid.goals[0].contributions[0].amount = -1;
  assert.equal((await put(invalid, current.revision)).status, 400);
  const other = await auth('sign-up/email', { email: `other-${email}`, password, name: 'Outra conta' });
  const otherHeaders = { ...headers, Cookie: other.cookie, 'X-Finance-Account': other.user.id };
  await fetch(origin + '/api/profiles', { method: 'POST', headers: otherHeaders, body: JSON.stringify({ name: 'Outra conta' }) });
  assert.equal((await put(current.profile, current.revision, otherHeaders)).status, 403);
  assert.equal((await fetch(origin + '/api/profile')).status, 401);
  const legacy = structuredClone(current.profile);
  delete legacy.goals;
  legacy.displayName = 'Ana no outro aparelho';
  const compatible = await put(legacy, current.revision);
  assert.equal(compatible.status, 200);
  current = await compatible.json();
  assert.equal(current.profile.goals[0].contributions[0].amount, 250000);
  assert.deepEqual(current.profile.transactions, original.transactions);
  assert.deepEqual(current.profile.salary, original.salary);
  const cleared = await put({ ...current.profile, goals: [] }, current.revision);
  assert.equal(cleared.status, 200);
  assert.deepEqual((await cleared.json()).profile.goals, []);
});
