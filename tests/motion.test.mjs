import test from 'node:test';
import assert from 'node:assert/strict';
import { createTransitionController, waitForSummaryLoader, SUMMARY_LOADER_DURATION } from '../dist/motion.mjs';

class TrackedTarget extends EventTarget {
  constructor() {
    super();
    this.registered = new Map();
  }

  addEventListener(type, listener, options) {
    const listeners = this.registered.get(type) ?? new Set();
    listeners.add(listener);
    this.registered.set(type, listeners);
    super.addEventListener(type, listener, options);
  }

  removeEventListener(type, listener, options) {
    this.registered.get(type)?.delete(listener);
    super.removeEventListener(type, listener, options);
  }

  listenerCount(type) { return this.registered.get(type)?.size ?? 0; }
}

class Screen extends TrackedTarget {
  constructor(name, { inert = false, log = [] } = {}) {
    super();
    this.name = name;
    this.inert = inert;
    this.log = log;
    this.animations = [];
  }

  animate(frames, options) {
    this.log.push(`${this.name}:animate`);
    let resolve, reject;
    const finished = new Promise((yes, no) => { resolve = yes; reject = no; });
    const animation = {
      frames,
      options,
      finished,
      cancelCount: 0,
      finish: resolve,
      cancel() {
        this.cancelCount += 1;
        reject(new Error('Animation cancelled'));
      },
    };
    this.animations.push(animation);
    return animation;
  }
}

function environment(t, { reduced = false, hidden = false } = {}) {
  const document = new TrackedTarget();
  document.hidden = hidden;
  for (const [name, value] of [
    ['document', document],
    ['matchMedia', () => ({ matches: reduced })],
  ]) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else delete globalThis[name];
    });
  }
  return document;
}

/** Advance only the timers created by the greeting, without waiting in real time. */
function clock(t) {
  let now = 0, nextId = 0;
  const tasks = new Map();
  t.mock.method(globalThis, 'setTimeout', (callback, delay = 0, ...args) => {
    const id = ++nextId;
    tasks.set(id, { at: now + Number(delay), callback, args });
    return id;
  });
  t.mock.method(globalThis, 'clearTimeout', id => tasks.delete(id));
  return {
    get pending() { return tasks.size; },
    tick(milliseconds) {
      const destination = now + milliseconds;
      for (;;) {
        const next = [...tasks.entries()].sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!next || next[1].at > destination) break;
        const [id, task] = next;
        tasks.delete(id);
        now = task.at;
        task.callback(...task.args);
      }
      now = destination;
    },
  };
}

async function settle() {
  for (let turn = 0; turn < 4; turn++) await Promise.resolve();
}

test('screen content commits only after exit, and unlocks only after entry', async t => {
  environment(t);
  const log = [];
  const outgoing = new Screen('old', { log });
  const incoming = new Screen('new', { log });
  const controller = createTransitionController();
  const result = controller.run(outgoing, () => log.push('commit'), () => {
    log.push('read new screen');
    return incoming;
  });

  assert.deepEqual(log, ['old:animate']);
  assert.equal(controller.active, true);
  assert.equal(outgoing.inert, true);
  assert.equal(incoming.inert, false);

  outgoing.animations[0].finish();
  await settle();
  assert.deepEqual(log, ['old:animate', 'commit', 'read new screen', 'new:animate']);
  assert.equal(controller.active, true);
  assert.equal(outgoing.inert, true);
  assert.equal(incoming.inert, true);

  incoming.animations[0].finish();
  assert.equal(await result, true);
  assert.equal(controller.active, false);
  assert.equal(outgoing.inert, false);
  assert.equal(incoming.inert, false);
  assert.equal(outgoing.animations[0].cancelCount, 1);
  assert.equal(incoming.animations[0].cancelCount, 1);
});

test('a newer navigation cancels the old exit without committing stale content', async t => {
  environment(t);
  const controller = createTransitionController();
  const commits = [];
  const oldOutgoing = new Screen('first old');
  const oldIncoming = new Screen('first new');
  const newOutgoing = new Screen('latest old');
  const newIncoming = new Screen('latest new');
  const oldResult = controller.run(oldOutgoing, () => commits.push('stale'), () => oldIncoming);
  const newResult = controller.run(newOutgoing, () => commits.push('latest'), () => newIncoming);

  assert.equal(oldOutgoing.animations[0].cancelCount, 1);
  assert.equal(oldOutgoing.inert, false);
  assert.equal(await oldResult, false);
  assert.deepEqual(commits, []);
  assert.equal(oldIncoming.animations.length, 0);
  assert.equal(controller.active, true);
  assert.equal(newOutgoing.inert, true, 'stale cleanup must not unlock the latest screen');

  newOutgoing.animations[0].finish();
  await settle();
  assert.deepEqual(commits, ['latest']);
  newIncoming.animations[0].finish();
  assert.equal(await newResult, true);
  assert.equal(controller.active, false);
  assert.equal(newOutgoing.inert, false);
  assert.equal(newIncoming.inert, false);
});

test('navigation during entry releases the old entry but preserves the latest locks', async t => {
  environment(t);
  const controller = createTransitionController();
  const first = new Screen('first');
  const middle = new Screen('middle');
  const latest = new Screen('latest');
  const commits = [];
  const firstResult = controller.run(first, () => commits.push('middle'), () => middle);
  first.animations[0].finish();
  await settle();
  assert.equal(middle.inert, true);

  const latestResult = controller.run(middle, () => commits.push('latest'), () => latest);
  assert.equal(middle.animations[0].cancelCount, 1);
  assert.equal(await firstResult, false);
  assert.equal(middle.inert, true);
  assert.equal(controller.active, true);

  middle.animations[1].finish();
  await settle();
  latest.animations[0].finish();
  assert.equal(await latestResult, true);
  assert.deepEqual(commits, ['middle', 'latest']);
  assert.equal(first.inert, false);
  assert.equal(middle.inert, false);
  assert.equal(latest.inert, false);
});

test('explicit cancellation unlocks a screen and prevents a delayed commit', async t => {
  environment(t);
  const controller = createTransitionController();
  const outgoing = new Screen('old');
  let commits = 0;
  const result = controller.run(outgoing, () => { commits += 1; }, () => new Screen('new'));
  controller.cancel();
  assert.equal(controller.active, false);
  assert.equal(outgoing.inert, false);
  assert.equal(await result, false);
  outgoing.animations[0].finish();
  await settle();
  assert.equal(commits, 0);
});

test('cleanup restores every original inert value, including an already inert shared target', async t => {
  environment(t);
  for (const [oldInert, newInert, shared] of [[true, false, false], [false, true, false], [true, true, true]]) {
    const outgoing = new Screen('old', { inert: oldInert });
    const incoming = shared ? outgoing : new Screen('new', { inert: newInert });
    const controller = createTransitionController();
    const result = controller.run(outgoing, () => {}, () => incoming);
    outgoing.animations[0].finish();
    await settle();
    incoming.animations.at(-1).finish();
    assert.equal(await result, true);
    assert.equal(outgoing.inert, oldInert);
    assert.equal(incoming.inert, shared ? oldInert : newInert);
    assert.equal(controller.active, false);
  }
});

test('a failing commit rejects and cleans up animation locks', async t => {
  environment(t);
  const outgoing = new Screen('old', { inert: true });
  const controller = createTransitionController();
  let incomingReads = 0;
  const result = controller.run(outgoing, () => { throw new Error('Commit failed'); }, () => {
    incomingReads += 1;
    return new Screen('new');
  });
  const rejected = assert.rejects(result, /Commit failed/);
  outgoing.animations[0].finish();
  await rejected;
  assert.equal(incomingReads, 0);
  assert.equal(controller.active, false);
  assert.equal(outgoing.inert, true);
  assert.equal(outgoing.animations[0].cancelCount, 1);
});


test('reduced motion keeps navigation instant while preserving the 2.5-second loader', async t => {
  environment(t, { reduced: true });
  const timer = clock(t);
  const outgoing = new Screen('old');
  const incoming = new Screen('new', { inert: true });
  const controller = createTransitionController();
  let committed = false;
  assert.equal(await controller.run(outgoing, () => { committed = true; }, () => incoming), true);
  assert.equal(committed, true);
  assert.equal(outgoing.animations.length, 0);
  assert.equal(incoming.animations.length, 0);
  assert.equal(outgoing.inert, false);
  assert.equal(incoming.inert, true);
  let resolved = false;
  const loading = waitForSummaryLoader().then(() => { resolved = true; });
  timer.tick(2499);
  await settle();
  assert.equal(resolved, false);
  timer.tick(1);
  await loading;
  assert.equal(resolved, true);
  assert.equal(timer.pending, 0);
});

test('summary stays gated for exactly 2.5 seconds, with no keyboard skip listener', async t => {
  const document = environment(t);
  const timer = clock(t);
  let resolutions = 0;
  const loading = waitForSummaryLoader().then(() => { resolutions += 1; });
  assert.equal(SUMMARY_LOADER_DURATION, 2500);
  assert.equal(document.listenerCount('keydown'), 0);
  timer.tick(2499);
  await settle();
  assert.equal(resolutions, 0);
  timer.tick(1);
  await loading;
  assert.equal(resolutions, 1);
  assert.equal(timer.pending, 0);
  timer.tick(10000);
  await settle();
  assert.equal(resolutions, 1);
});

test('separate visits each receive a full loader interval', async t => {
  environment(t);
  const timer = clock(t);
  const finished = [];
  const first = waitForSummaryLoader().then(() => finished.push('first'));
  timer.tick(1000);
  const second = waitForSummaryLoader().then(() => finished.push('second'));
  timer.tick(1500);
  await first;
  assert.deepEqual(finished, ['first']);
  assert.equal(timer.pending, 1);
  timer.tick(999);
  await settle();
  assert.deepEqual(finished, ['first']);
  timer.tick(1);
  await second;
  assert.deepEqual(finished, ['first', 'second']);
  assert.equal(timer.pending, 0);
});

test('account entry reveals items in sequence and unlocks only after every item finishes', async t => {
  environment(t);
  const screen = new Screen('account');
  const items = [new Screen('menu'), new Screen('heading'), new Screen('card')];
  screen.querySelectorAll = selector => {
    assert.equal(selector, '.entry-item');
    return items;
  };
  const controller = createTransitionController();
  const opening = controller.run(null, () => {}, () => screen, { enterSelector: '.entry-item' });
  await settle();
  assert.equal(screen.inert, true);
  assert.equal(screen.animations.length, 0);
  assert.deepEqual(items.map(item => item.animations[0].options.delay), [0, 45, 90]);
  for (const item of items) {
    assert.equal(item.animations[0].options.duration, 500);
    assert.equal(item.animations[0].frames[0].opacity, 0);
    assert.equal(item.animations[0].frames.at(-1).opacity, 1);
  }
  items[0].animations[0].finish(); items[1].animations[0].finish();
  await settle(); assert.equal(controller.active, true);
  items[2].animations[0].finish();
  assert.equal(await opening, true);
  assert.equal(screen.inert, false);
  assert.ok(items.every(item => item.animations[0].cancelCount === 1));
});

test('cancelling account entry removes all item animations without leaving the screen locked', async t => {
  environment(t);
  const screen = new Screen('account'), items = [new Screen('menu'), new Screen('card')];
  screen.querySelectorAll = () => items;
  const controller = createTransitionController();
  const opening = controller.run(null, () => {}, () => screen, { enterSelector: '.entry-item' });
  await settle(); controller.cancel();
  assert.equal(await opening, false);
  assert.equal(screen.inert, false);
  assert.ok(items.every(item => item.animations[0].cancelCount === 1));
});

test('reduced motion reveals account items immediately without animation', async t => {
  environment(t, { reduced: true });
  const screen = new Screen('account'), item = new Screen('card');
  screen.querySelectorAll = () => [item];
  const controller = createTransitionController();
  assert.equal(await controller.run(null, () => {}, () => screen, { enterSelector: '.entry-item' }), true);
  assert.equal(item.animations.length, 0); assert.equal(screen.inert, false);
});
