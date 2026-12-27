// The orb: a small living ball in the colour of a project that shows what is going on there. Nothing of it is a picture or
// a film, every frame is calculated. All orbs share one drawing surface, because a browser allows only a few.
//
// An orb asks for frames only while its state moves and somebody can see it. At rest it is a still picture.
import { BALL, SHADER } from './orb-look.js';

/**
 * How each state moves and shines; the words are explained in orb-look.js. speed: rounds per second. tint: the colour the state brings along,
 * the same as its words have. Only what goes on by itself moves; done and error settle and rest.
 */
export const ORB_STATES = {
  idle: { speed: 0, spread: 0.8, fill: 0.55, light: 0.62, size: 1, pulse: 0, sink: 0 },
  loading: { speed: 0.36, spread: 1.05, fill: 0.95, light: 1.12, size: 1, pulse: 0, sink: 0 },
  working: { speed: 0.13, spread: 0.85, fill: 0.85, light: 1.06, size: 1, pulse: 0.15, sink: 0 },
  waiting: { speed: 0.05, spread: 0.32, fill: 0.55, light: 0.98, size: 1, pulse: 1, sink: 0, tint: '#ffb340', share: 1 },
  done: { speed: 0, spread: 0, fill: 0.8, light: 0.92, size: 1, pulse: 0, sink: 0, tint: '#57e39b', share: 1 },
  error: { speed: 0, spread: 0.25, fill: 0.5, light: 0.96, size: 1, pulse: 0, sink: 1, tint: '#ff6b62', share: 1 },
};
const NUMBERS = ['speed', 'spread', 'fill', 'light', 'size', 'pulse', 'sink', 'share'];
const BLEND = 900;
const FRAME = 1000 / 31; // every second frame of a 60 Hz screen, every fourth of a 120 Hz one
const SLOW = 1000 / 20; // enough while nothing but a slow glow moves
const EARLY = 9; // the frame is asked for this long before it is due: in between the page sleeps
const LOOK = 400; // how often it is checked whether an orb can still be seen

const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
export function seedOf(text) {
  let n = 2166136261;
  for (const c of String(text)) n = Math.imul(n ^ c.codePointAt(0), 16777619);
  return ((n >>> 0) % 9973) / 9973;
}
const targetOf = (state) => { const s = ORB_STATES[state] ?? ORB_STATES.idle; return { ...s, share: s.share ?? 0, tint: channels(s.tint ?? '#ffffff'), tinted: Boolean(s.tint) }; };
const ease = (t) => t * t * (3 - 2 * t);
export function blend(a, b, t) {
  const k = ease(Math.min(1, Math.max(0, t)));
  const out = Object.fromEntries(NUMBERS.map((n) => [n, a[n] + (b[n] - a[n]) * k]));
  // A state without a colour of its own fades the old one out instead of passing through white.
  const [from, to] = [a.tinted ? a.tint : b.tint, b.tinted ? b.tint : a.tint];
  return { ...out, tint: from.map((v, i) => v + (to[i] - v) * k), tinted: a.tinted || b.tinted };
}

/* ------------------------------------------------------------------ the shared surface */

const LOOKS = ['share', 'spread', 'fill', 'light', 'size', 'beat', 'sink'];
const VERTEX = 'attribute vec2 p;varying vec2 uv;void main(){uv=p;gl_Position=vec4(p,0.,1.);}';
let surface;

function createSurface() {
  // Finished pictures are handed on inside the graphics chip where that is possible. Copying them back made slow phones stutter.
  const direct = typeof OffscreenCanvas === 'function' && typeof ImageBitmapRenderingContext === 'function' && typeof OffscreenCanvas.prototype.transferToImageBitmap === 'function';
  const canvas = direct ? new OffscreenCanvas(16, 16) : document.createElement('canvas');
  const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, powerPreference: 'low-power' });
  if (!gl) return null;
  const part = (type, source) => { const s = gl.createShader(type); gl.shaderSource(s, source); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader'); return s; };
  const program = gl.createProgram();
  gl.attachShader(program, part(gl.VERTEX_SHADER, VERTEX));
  gl.attachShader(program, part(gl.FRAGMENT_SHADER, SHADER));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || 'program');
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.bindAttribLocation(program, 0, 'p');
  gl.vertexAttribPointer(gl.getAttribLocation(program, 'p'), 2, gl.FLOAT, false, 0, 0);
  const at = Object.fromEntries(['turn', 'px', 'color', 'tint', ...LOOKS].map((n) => [n, gl.getUniformLocation(program, n)]));
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); surface = undefined; for (const orb of orbs) orb.stale = true; setTimeout(wake, 200); });
  return {
    kind: direct ? 'bitmaprenderer' : '2d',
    draw(orb, look) {
      const px = orb.node.width;
      if (direct ? canvas.width !== px : canvas.width < px) canvas.width = canvas.height = px;
      gl.viewport(0, canvas.height - px, px, px);
      gl.uniform1f(at.turn, look.turn); gl.uniform1f(at.px, px);
      gl.uniform3fv(at.color, orb.rgb); gl.uniform3fv(at.tint, look.tint);
      for (const n of LOOKS) gl.uniform1f(at[n], look[n]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (direct) { orb.ctx.transferFromImageBitmap(canvas.transferToImageBitmap()); return; }
      orb.ctx.clearRect(0, 0, px, px);
      orb.ctx.drawImage(canvas, 0, 0, px, px, 0, 0, px, px);
    },
  };
}

/** Without a graphics chip: a plain shaded ball. It still has the colour and the size of its state. */
const plain = {
  kind: '2d',
  draw(orb, look) {
    const px = orb.node.width;
    const rgb = orb.rgb.map((v, i) => Math.round(255 * Math.min(1, (v + (look.tint[i] - v) * look.share) * look.light)));
    const r = (px / 2) * BALL * look.size * (1 + 0.035 * look.beat);
    const g = orb.ctx.createRadialGradient(px / 2, px / 2, 0, px / 2, px / 2, r);
    g.addColorStop(0, `rgb(${rgb.map((v) => Math.min(255, v + 90)).join(',')})`);
    g.addColorStop(0.45, `rgb(${rgb.join(',')})`);
    g.addColorStop(1, `rgb(${rgb.map((v) => Math.round(v * 0.24)).join(',')})`);
    orb.ctx.clearRect(0, 0, px, px);
    orb.ctx.fillStyle = g;
    orb.ctx.beginPath();
    orb.ctx.arc(px / 2, px / 2, r, 0, Math.PI * 2);
    orb.ctx.fill();
  },
};

function painter() {
  if (surface === undefined) {
    try { surface = createSurface(); } catch (error) { console.warn('The orb is drawn plainly', error); surface = null; }
  }
  return surface ?? plain;
}

/* ------------------------------------------------------------------ orbs */

const orbs = new Set();
const known = new WeakMap(); // node -> orb
const memory = new Map(); // key -> { state, from, at, phase }: cards are built anew when something in them changes, the orb goes on
let timer = 0;
let last = 0;
let looked = 0;
let pace = FRAME;
let tries = 0;
let due = 0; // when the frame that was asked for last should come
let pause = 0;
// Scrolled away, also inside a card.
let watcher = null;
/** With the first orb, not before: whoever only wants the words of a panel needs no browser. */
function watch() {
  if (watcher) return;
  watcher = new IntersectionObserver((entries) => {
    for (const e of entries) { const orb = known.get(e.target); if (orb) orb.near = e.isIntersecting; }
    if (entries.some((e) => e.isIntersecting)) wake();
  }, { rootMargin: '20px' });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });
}
const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const lookOf = (m, now) => blend(m.from, targetOf(m.state), (now - m.at) / BLEND);
const moves = (m, now) => now - m.at < BLEND || (ORB_STATES[m.state] ?? ORB_STATES.idle).speed > 0;
const seen = (orb) => orb.node.isConnected && orb.near && !document.hidden && orb.node.checkVisibility({ visibilityProperty: true, opacityProperty: true });

function paint(orb, now, still) {
  const m = orb.memory;
  const look = still ? targetOf(m.state) : lookOf(m, now);
  const beat = still ? 0 : look.pulse * Math.sin(now / 1000 * 2);
  const by = painter();
  // After the graphics chip was lost for good, the last picture stays.
  if (by.kind === orb.kind) by.draw(orb, { ...look, beat, turn: m.phase });
  orb.stale = false;
}

function step(now) {
  timer = 0;
  // A late frame: something larger is moving, a panel opens perhaps. It comes first.
  if (now - due > 24 && now - due < 400) pause = now + 90;
  if (now - last < pace - 1 || (now < pause && now - last < 500)) { ask(now < pause ? FRAME : 0); return; }
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  const check = now - looked > LOOK;
  if (check) looked = now;
  const still = calm();
  let going = false;
  let quick = false;
  let hidden = false;
  const advanced = new Set();
  for (const orb of orbs) {
    if (check || orb.stale) orb.visible = seen(orb);
    if (!orb.node.isConnected) { orbs.delete(orb); watcher.unobserve(orb.node); continue; }
    if (!orb.visible) { hidden ||= !still && moves(orb.memory, now); continue; }
    const m = orb.memory;
    const moving = !still && moves(m, now);
    // Two orbs of one project move as one.
    if (moving && !advanced.has(m)) { m.phase = (m.phase + dt * lookOf(m, now).speed) % 1; advanced.add(m); }
    if (moving || orb.stale || orb.last) paint(orb, now, still || !moving);
    orb.last = moving; // one more picture when it has come to rest
    going ||= moving;
    quick ||= moving && (now - m.at < BLEND || ORB_STATES[m.state].speed > 0.2);
  }
  pace = quick ? FRAME : SLOW;
  if (going) { tries = 0; ask(pace - EARLY); } else if (hidden && !document.hidden && tries < 6) {
    // A panel that is still opening. After a while nobody is waiting any more; the next change wakes the orb.
    tries += 1;
    setTimeout(resume, 250);
  }
}

/** The next frame, not before `wait` ms from now. */
function ask(wait) {
  const frame = () => { due = performance.now(); timer = requestAnimationFrame(step); };
  if (wait > 0) timer = setTimeout(frame, wait); else frame();
}

function wake() { tries = 0; resume(); }
function resume() {
  if (timer || !orbs.size) return;
  pace = FRAME;
  last = performance.now() - FRAME;
  looked = 0;
  ask(0);
}

/** For a panel that opens or shows cards again: orbs in it that have rested go on. */
export function wakeOrbs(root) {
  for (const node of root.querySelectorAll('canvas.orb')) if (known.has(node)) { orbs.add(known.get(node)); watcher.observe(node); }
  wake();
}

/** createOrb({ size, color, key, seed, state }) -> a canvas. key: one place of one project, there the orb goes on when it is made anew; seed: decides how its light lies. */
export function createOrb({ size, color, key = '', seed = key, state = 'idle' }) {
  const node = document.createElement('canvas');
  node.className = 'orb';
  node.setAttribute('aria-hidden', 'true');
  // The ball is as large as `size`; the clean edge around it takes no room.
  const whole = Math.round(size / BALL / 2) * 2;
  // A soft picture gains nothing from more points than this.
  node.width = node.height = Math.min(320, Math.round(whole * Math.min(size < 28 ? 3 : 2.5, Math.max(2, window.devicePixelRatio || 1))));
  Object.assign(node.style, { width: `${whole}px`, height: `${whole}px`, margin: `${(size - whole) / 2}px`, display: 'block', flex: 'none', pointerEvents: 'none' });
  const now = performance.now();
  let m = memory.get(key);
  if (!m) {
    m = { state, from: targetOf(state), at: -BLEND, phase: seedOf(seed) };
    if (memory.size > 400) memory.delete(memory.keys().next().value);
    memory.set(key, m);
  } else if (m.state !== state) {
    m.from = lookOf(m, now);
    m.at = now;
    m.state = state;
  }
  const { kind } = painter();
  const orb = { node, kind, ctx: node.getContext(kind), rgb: channels(color), memory: m, stale: true, visible: true, near: true, last: false };
  node.dataset.state = state;
  known.set(node, orb);
  orbs.add(orb);
  watch();
  watcher.observe(node);
  // A picture at once, so that nothing flashes when a card is built anew.
  paint(orb, now, calm() || !moves(m, now));
  wake();
  return node;
}
/** How many orbs ask for frames right now; for tests. */
export const orbsRunning = () => Boolean(timer);
