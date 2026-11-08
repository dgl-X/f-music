// A fallback for browsers which keep waiting without dispatching a media error.
export class MediaStallGuard {
  constructor({ timeoutMs = 45000, maxTickGapMs = 10000 } = {}) {
    this.timeoutMs = timeoutMs;
    this.maxTickGapMs = maxTickGapMs;
    this.reset();
  }

  reset() { this.key = ''; this.position = 0; this.progressAt = 0; this.lastTick = 0; this.fired = false; }

  check({ key, position = 0, active = false, waiting = false }, now = Date.now()) {
    if (!active || !waiting || !key) { this.reset(); return false; }
    if (key !== this.key || Math.abs(position - this.position) > .05 || now < this.lastTick || now - this.lastTick > this.maxTickGapMs) {
      this.key = key; this.position = position; this.progressAt = now; this.fired = false;
    }
    this.lastTick = now;
    if (this.fired || now - this.progressAt < this.timeoutMs) return false;
    this.fired = true;
    return true;
  }
}
