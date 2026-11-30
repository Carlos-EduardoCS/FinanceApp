import test from 'node:test';
import assert from 'node:assert/strict';
import { IdleLockController, IDLE_TIMEOUT_MS } from '../dist/idle.mjs';
import { sessionIdleRemaining } from '../storage/auth.mjs';

test('native browser timers keep the Window receiver when a session starts and stops', t => {
  let scheduled = 0, locked = 0;
  t.mock.method(globalThis, 'setTimeout', function(callback, delay) {
    assert.equal(this, globalThis);
    assert.equal(typeof callback, 'function');
    assert.ok(delay > 0);
    return ++scheduled;
  });
  t.mock.method(globalThis, 'clearTimeout', function() { assert.equal(this, globalThis); });
  const controller = new IdleLockController({ touch: async () => ({}), onLock: () => locked++ });
  controller.start('ana');
  assert.equal(scheduled, 1);
  controller.lock();
  assert.equal(locked, 1);
});

function fixture(options = {}) {
  let time = 1000000, next = 0, locks = 0, touches = 0;
  const timers = new Map(), messages = [];
  const controller = new IdleLockController({
    now: () => time,
    setTimer(fn, delay) { const id = ++next; timers.set(id, { fn, at: time + delay }); return id; },
    clearTimer(id) { timers.delete(id); },
    onLock() { locks++; },
    broadcast(message) { messages.push(message); },
    touch: async () => { touches++; return { idleRemainingMs: IDLE_TIMEOUT_MS }; },
    ...options,
  });
  return { controller, messages, get locks() { return locks; }, get touches() { return touches; },
    get time() { return time; }, jump(ms) { time += ms; },
    advance(ms) {
      const end = time + ms;
      for (;;) {
        const due = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
        if (!due || due[1].at > end) break;
        time = due[1].at; timers.delete(due[0]); due[1].fn();
      }
      time = end;
    },
  };
}
const settle = async () => { await Promise.resolve(); await Promise.resolve(); };

test('locks at five minutes without interactions and never renews through a timer alone', () => {
  const f = fixture(); f.controller.start('ana');
  f.advance(IDLE_TIMEOUT_MS - 1); assert.equal(f.locks, 0);
  f.advance(1); assert.equal(f.locks, 1); assert.equal(f.touches, 0);
  assert.equal(f.controller.activity(), false); assert.equal(f.touches, 0);
});
test('a restored session keeps its remaining time instead of receiving five new minutes', () => {
  const f = fixture(); f.controller.start('ana', 12000);
  f.advance(12000); assert.equal(f.locks, 1);
});
test('first activity after computer sleep locks before renewing or accepting an action', () => {
  const f = fixture(); f.controller.start('ana'); f.jump(IDLE_TIMEOUT_MS + 1);
  assert.equal(f.controller.activity(), false); assert.equal(f.locks, 1); assert.equal(f.touches, 0);
});
test('actual interactions renew; frequent pointer movement is throttled', async () => {
  const f = fixture(); f.controller.start('ana'); f.advance(100000);
  f.controller.activity(); await settle(); assert.equal(f.touches, 1);
  for (let n = 0; n < 100; n++) f.controller.activity();
  assert.equal(f.touches, 1); assert.equal(f.messages.filter(m => m.type === 'activity').length, 1);
  f.advance(30000); await settle(); assert.equal(f.touches, 2);
  f.advance(270000); assert.equal(f.locks, 1);
});
test('offline activity cannot extend the last server-authorized deadline', async () => {
  const f = fixture({ touch: async () => { throw new Error('offline'); } });
  f.controller.start('ana'); f.advance(290000); f.controller.activity(); await settle();
  f.advance(10000); assert.equal(f.locks, 1);
});
test('expired activity response locks immediately and a late successful response cannot reopen', async () => {
  let resolve;
  const f = fixture({ touch: () => new Promise(done => { resolve = done; }) });
  f.controller.start('ana'); f.controller.activity(); f.controller.lock();
  resolve({ idleRemainingMs: IDLE_TIMEOUT_MS }); await settle();
  assert.equal(f.controller.accountId, null); assert.equal(f.locks, 1);
  const g = fixture({ touch: async () => { throw Object.assign(new Error(), { status: 401 }); } });
  g.controller.start('ana'); g.controller.activity(); await settle(); assert.equal(g.locks, 1);
});
test('activity in another tab extends the shared deadline only for the same account', () => {
  const f = fixture(); f.controller.start('ana'); f.advance(200000);
  f.controller.receive({ type: 'activity', accountId: 'ana', at: f.time });
  f.controller.receive({ type: 'renewed', accountId: 'ana', at: f.time, remainingMs: IDLE_TIMEOUT_MS });
  f.advance(100000); assert.equal(f.locks, 0);
  f.controller.receive({ type: 'lock', accountId: 'carlos' }); assert.equal(f.locks, 0);
  f.controller.receive({ type: 'lock', accountId: 'ana' }); assert.equal(f.locks, 1);
  assert.equal(f.messages.length, 0);
});
test('another tab cannot renew an already expired screen or grant an unbounded duration', () => {
  const f = fixture(); f.controller.start('ana'); f.jump(IDLE_TIMEOUT_MS);
  f.controller.receive({ type: 'activity', accountId: 'ana', at: f.time });
  assert.equal(f.locks, 1);
  const g = fixture(); g.controller.start('ana', 1000);
  g.controller.receive({ type: 'renewed', accountId: 'ana', at: g.time, remainingMs: Infinity });
  g.advance(1000); assert.equal(g.locks, 1);
});
test('delayed heartbeat deducts its round trip and switching accounts ignores old responses', async () => {
  let resolve;
  const f = fixture({ touch: () => new Promise(done => { resolve = done; }) });
  f.controller.start('ana'); f.controller.activity(); f.jump(2000);
  resolve({ idleRemainingMs: IDLE_TIMEOUT_MS }); await settle();
  assert.equal(f.controller.serverDeadline - f.time, IDLE_TIMEOUT_MS - 2000);
  f.jump(30000); f.controller.activity(); f.controller.start('carlos', 4000);
  resolve({ idleRemainingMs: IDLE_TIMEOUT_MS }); await settle();
  f.advance(4000); assert.equal(f.locks, 1);
});
test('server budget rejects malformed dates and limits old seven-day sessions by last activity', () => {
  const now = Date.now();
  const session = { session: { updatedAt: new Date(now - 290000), expiresAt: new Date(now + 7 * 86400000) } };
  assert.equal(sessionIdleRemaining(session, now), 10000);
  assert.equal(sessionIdleRemaining(session, now + 10000), 0);
  assert.equal(sessionIdleRemaining({ session: { updatedAt: 'bad', expiresAt: 'bad' } }, now), 0);
});
