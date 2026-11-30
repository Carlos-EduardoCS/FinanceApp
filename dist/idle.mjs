export const IDLE_TIMEOUT_MS = 5 * 60 * 1000;
export const ACTIVITY_INTERVAL_MS = 30 * 1000;

/** Only real interactions renew a session. Wall-clock checks also cover sleeping tabs. */
export class IdleLockController {
  constructor({
    touch,
    onLock,
    now = Date.now,
    setTimer = (callback, delay) => globalThis.setTimeout(callback, delay),
    clearTimer = timer => globalThis.clearTimeout(timer),
    broadcast = () => {},
  }) {
    Object.assign(this, { touch, onLock, now, setTimer, clearTimer, broadcast });
    this.generation = 0;
  }
  start(accountId, remainingMs = IDLE_TIMEOUT_MS) {
    this.stop();
    this.accountId = accountId;
    this.lastActivity = this.now();
    this.serverDeadline =
      this.now() +
      (Number.isFinite(remainingMs) ? Math.max(0, Math.min(IDLE_TIMEOUT_MS, remainingMs)) : 0);
    this.lastTouch = this.now() - ACTIVITY_INTERVAL_MS;
    this.lastBroadcast = -Infinity;
    this.arm();
  }
  stop() {
    this.generation++;
    this.clearTimer(this.timer);
    this.clearTimer(this.trailing);
    this.timer = this.trailing = null;
    this.accountId = null;
    this.touching = false;
  }
  deadline() {
    return Math.min(this.lastActivity + IDLE_TIMEOUT_MS, this.serverDeadline);
  }
  check() {
    if (!this.accountId) return false;
    if (this.now() < this.deadline()) return true;
    this.lock();
    return false;
  }
  lock(notify = true) {
    if (!this.accountId) return;
    const accountId = this.accountId;
    this.stop();
    if (notify) this.broadcast({ type: "lock", accountId });
    this.onLock();
  }
  arm() {
    this.clearTimer(this.timer);
    if (this.accountId)
      this.timer = this.setTimer(
        () => {
          if (this.check()) this.arm();
        },
        Math.max(1, this.deadline() - this.now()),
      );
  }
  activity() {
    if (!this.check()) return false;
    this.lastActivity = this.now();
    if (this.now() - this.lastBroadcast >= 1000) {
      this.lastBroadcast = this.now();
      this.broadcast({ type: "activity", accountId: this.accountId, at: this.lastActivity });
    }
    this.arm();
    if (this.now() - this.lastTouch >= ACTIVITY_INTERVAL_MS) this.renew();
    else if (!this.trailing) {
      this.trailing = this.setTimer(
        () => {
          this.trailing = null;
          if (this.check()) this.renew();
        },
        ACTIVITY_INTERVAL_MS - (this.now() - this.lastTouch),
      );
    }
    return true;
  }
  async renew() {
    if (!this.accountId || this.touching) return;
    const generation = this.generation,
      accountId = this.accountId,
      sentAt = this.now();
    this.touching = true;
    this.lastTouch = sentAt;
    try {
      const { idleRemainingMs } = await this.touch();
      if (generation !== this.generation || accountId !== this.accountId || !this.check()) return;
      if (!Number.isFinite(idleRemainingMs) || idleRemainingMs < 0) return;
      // Deduct the full round trip: a slow response must not extend the server's deadline.
      this.serverDeadline = sentAt + Math.min(IDLE_TIMEOUT_MS, idleRemainingMs);
      this.broadcast({ type: "renewed", accountId, at: sentAt, remainingMs: idleRemainingMs });
      this.arm();
    } catch (error) {
      if (generation === this.generation && error.status === 401) this.lock();
      // Network failure never grants extra time, including while offline.
    } finally {
      if (generation === this.generation) this.touching = false;
    }
  }
  receive(message) {
    if (!message || !this.accountId || message.accountId !== this.accountId) return;
    if (message.type === "lock") {
      this.lock(false);
      return;
    }
    if (
      !this.check() ||
      !Number.isFinite(message.at) ||
      message.at > this.now() + 1000 ||
      this.now() - message.at > IDLE_TIMEOUT_MS
    )
      return;
    if (message.type === "activity") this.lastActivity = Math.max(this.lastActivity, message.at);
    if (
      message.type === "renewed" &&
      Number.isFinite(message.remainingMs) &&
      message.remainingMs >= 0
    ) {
      this.serverDeadline = Math.max(
        this.serverDeadline,
        message.at + Math.min(IDLE_TIMEOUT_MS, message.remainingMs),
      );
    }
    this.arm();
  }
}
