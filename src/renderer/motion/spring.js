// Damped springs solved in closed form, so a step of any length is exact: no blow-ups after a stalled frame,
// and a new target simply continues from the current position and velocity.

/** One spring. `response` is roughly the time in seconds to get there, `damping` 1 = no overshoot. */
export class Spring {
  constructor(value = 0, { response = 0.35, damping = 1, rest = 0.01 } = {}) {
    this.x = value;
    this.v = 0;
    this.target = value;
    this.rest = rest;
    this.tune(response, damping);
  }

  tune(response, damping) {
    this.w = (2 * Math.PI) / Math.max(0.01, response);
    this.z = Math.max(0.05, damping);
    return this;
  }

  to(target, response, damping) {
    if (response !== undefined) this.tune(response, damping ?? this.z);
    this.target = target;
    return this;
  }

  jump(value = this.target) {
    this.x = this.target = value;
    this.v = 0;
    return this;
  }

  get done() {
    return this.x === this.target && this.v === 0;
  }

  /** Advances by dt seconds. Returns true while still moving. */
  step(dt) {
    if (this.done) return false;
    const { w, z } = this;
    const y = this.x - this.target;
    const v = this.v;
    if (z < 0.9999) {
      const wd = w * Math.sqrt(1 - z * z);
      const e = Math.exp(-z * w * dt);
      const c = Math.cos(wd * dt);
      const s = Math.sin(wd * dt);
      const b = (v + z * w * y) / wd;
      this.x = this.target + e * (y * c + b * s);
      this.v = e * (v * c - ((z * w * v + w * w * y) / wd) * s);
    } else if (z > 1.0001) {
      const q = w * Math.sqrt(z * z - 1);
      const r1 = -z * w + q;
      const r2 = -z * w - q;
      const c1 = (v - r2 * y) / (r1 - r2);
      const c2 = y - c1;
      const e1 = c1 * Math.exp(r1 * dt);
      const e2 = c2 * Math.exp(r2 * dt);
      this.x = this.target + e1 + e2;
      this.v = r1 * e1 + r2 * e2;
    } else {
      const e = Math.exp(-w * dt);
      const b = v + w * y;
      this.x = this.target + e * (y + b * dt);
      this.v = e * (v - w * b * dt);
    }
    if (!Number.isFinite(this.x) || !Number.isFinite(this.v)
      || (Math.abs(this.x - this.target) < this.rest && Math.abs(this.v) < this.rest * w * 2)) {
      this.x = this.target;
      this.v = 0;
      return false;
    }
    return true;
  }
}

/** Runs requestAnimationFrame only while `frame(dt)` returns true. */
export class Ticker {
  constructor(frame, raf = (f) => requestAnimationFrame(f)) {
    this.frame = frame;
    this.raf = raf;
    this.running = false;
    this.last = null;
    this.dead = false;
    this.scale = 1; // slow motion
    this.tick = (now) => {
      if (this.dead) return;
      // The first frame after idling has no predecessor: assume one display refresh.
      const dt = this.last === null ? 1 / 60 : Math.min(0.064, Math.max(0, (now - this.last) / 1000));
      this.last = now;
      if (this.frame(dt * this.scale)) {
        this.raf(this.tick);
      } else {
        this.running = false;
        this.last = null;
      }
    };
  }

  stop() {
    this.dead = true;
    this.running = false;
  }

  wake() {
    if (this.running || this.dead) return;
    this.running = true;
    this.raf(this.tick);
  }
}
