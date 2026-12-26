import test from 'node:test';
import assert from 'node:assert/strict';
import { createGestures, gestureAction, isNotched, naturalFromDefault } from '../../src/renderer/parts/gestures.js';
import { interrupt, later, macNotches, merge, mute, pinch, random, swipe, touchSwipe } from './trackpad.mjs';

// Natural scrolling, sidebar on the right: fingers to the right = content to the right = deltaX < 0 = towards the edge.
const TO_EDGE = -1;
const AWAY = 1;

function play(events, { lead = 1000, until = 3000, ...options } = {}) {
  const h = { t: 0, log: [], progress: [], taken: [], timers: new Map(), id: 0, places: 0, where: 'card' };
  const at = options.where ?? (() => h.where);
  h.gestures = createGestures({
    now: () => h.t,
    setTimer: (fn, ms) => { h.id += 1; h.timers.set(h.id, { fn, at: h.t + ms }); return h.id; },
    clearTimer: (id) => h.timers.delete(id),
    ...options,
    where: (e) => { h.places += 1; return at(e); },
    onSwipe: (i) => { h.log.push(i.to); options.onSwipe?.(h, i); },
    onStep: (i) => { h.log.push(i.by); options.onStep?.(h, i); },
    onPinch: (i) => { h.log.push(i.to); options.onPinch?.(h, i); },
    onProgress: (p) => h.progress.push({ ...p, t: h.t }),
  });
  h.run = (ms) => {
    for (;;) {
      const next = [...h.timers].filter(([, v]) => v.at <= ms).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      h.timers.delete(next[0]);
      h.t = next[1].at;
      next[1].fn();
    }
    h.t = Math.max(h.t, ms);
  };
  h.play = (list, start) => {
    for (const { at: when, ...e } of list) {
      h.run(start + when);
      h.taken.push(h.gestures[e.type === 'wheel' ? 'wheel' : 'pointer']({ ...e, timeStamp: start + when }));
    }
  };
  h.play(events, lead);
  h.run(h.t + until);
  return h;
}
const log = (events, options) => play(events, options).log;

/** Every stream is checked with and without the browser's word on momentum. */
const both = (fn) => { fn((e) => e, 'momentum reported'); fn(mute, 'momentum unknown'); };
const HZ = [60, 120];

test('one swipe is one intent: any speed, length, rate and unevenness, with all of its momentum', () => {
  both((view, name) => {
    let n = 0;
    for (const hz of HZ) for (const speed of [0.7, 1.2, 2, 4, 7]) for (const fingersMs of [70, 110, 180, 320]) for (let seed = 1; seed <= 12; seed += 1) {
      if (speed * fingersMs < 75) continue; // may well be too small; below
      const s = view(swipe({ x: 1, y: 0.1, speed, fingersMs, hz, seed, jitter: 0.3, tau: 200 + seed * 25, liftGap: (seed % 4) * 12, pairs: hz === 120 && seed % 2 === 0 }));
      assert.deepEqual(log(s), ['away'], `${name} ${JSON.stringify({ hz, speed, fingersMs, seed })}`);
      n += 1;
    }
    assert.ok(n > 300);
  });
});

test('all four directions, and both edges', () => {
  both((view) => {
    for (const hz of HZ) {
      assert.deepEqual(log(view(swipe({ x: TO_EDGE, hz }))), ['edge']);
      assert.deepEqual(log(view(swipe({ x: AWAY, hz }))), ['away']);
      assert.deepEqual(log(view(swipe({ x: TO_EDGE, hz })), { edge: () => 'left' }), ['away']);
      assert.deepEqual(log(view(swipe({ x: AWAY, hz })), { edge: () => 'left' }), ['edge']);
      assert.deepEqual(log(view(swipe({ y: 1, hz }))), [1]);
      assert.deepEqual(log(view(swipe({ y: -1, hz }))), [-1]);
    }
  });
});

test('the classic scrolling direction turns swipes round, steps stay with the scrolling direction', () => {
  const classic = { natural: () => false };
  assert.deepEqual(log(swipe({ x: 1 }), classic), ['edge']);
  assert.deepEqual(log(swipe({ x: 1 }), { ...classic, edge: () => 'left' }), ['away']);
  assert.deepEqual(log(swipe({ y: 1 }), classic), [1]);
  for (const [text, natural] of [['1', true], ['0', false], ['', true], [undefined, true], ['YES', true], ['NO', false]]) assert.equal(naturalFromDefault(text), natural, text);
});

test('the intent comes while the fingers are still moving', () => {
  for (const hz of HZ) {
    const h = play(swipe({ x: 1, speed: 2, fingersMs: 120, hz }));
    const done = h.progress.find((p) => p.state === 'done');
    assert.ok(done.t - 1000 < 90, `${done.t - 1000} ms`);
  }
});

test('tiny and slow movements do nothing', () => {
  both((view) => {
    assert.deepEqual(log(view(swipe({ x: 1, speed: 0.15, fingersMs: 60, tail: false }))), []);
    assert.deepEqual(log(view(swipe({ x: 1, speed: 0.4, fingersMs: 50, tail: false }))), []);
    // Fingers that rest and drift: 1 px now and then, for ten seconds.
    const drift = Array.from({ length: 200 }, (_, i) => ({ ...swipe({ x: 1, tail: false })[2], at: i * 50, deltaX: 1, deltaY: 0 }));
    assert.deepEqual(log(view(drift)), []);
  });
});

test('diagonal swipes are left alone, slanted ones count', () => {
  both((view, name) => {
    for (const hz of HZ) for (let seed = 1; seed <= 10; seed += 1) {
      assert.deepEqual(log(view(swipe({ x: 1, y: 1, speed: 3, hz, seed, jitter: 0 }))), [], name);
      assert.deepEqual(log(view(swipe({ x: 1, y: -0.9, speed: 1.5, fingersMs: 250, hz, seed, jitter: 0 }))), [], name);
      assert.deepEqual(log(view(swipe({ x: 1, y: 0.4, hz, seed }))), ['away'], name);
      assert.deepEqual(log(view(swipe({ x: 0.4, y: -1, hz, seed }))), [-1], name);
    }
  });
});

test('the axis stays locked when the fingers curve away', () => {
  const curve = [...swipe({ x: 1, speed: 0.6, fingersMs: 60, tail: false }), ...later(swipe({ y: 1, speed: 1, fingersMs: 200, tail: false }), 66)];
  both((view) => assert.deepEqual(log(view(curve)).filter((i) => typeof i === 'number'), []));
});

test('a second swipe during the momentum of the first counts, once', () => {
  both((view, name) => {
    for (const hz of HZ) for (const second of [1, 1.6, 3]) for (const at of [230, 300, 450, 700, 1000]) for (const pause of [16, 40, 90]) for (let seed = 1; seed <= 5; seed += 1) {
      const why = `${name} ${JSON.stringify({ hz, second, at, pause, seed })}`;
      const first = swipe({ x: 1, speed: 2.4, hz, seed });
      const same = swipe({ x: 1, speed: second, fingersMs: 150, hz, seed: seed + 50 });
      const stopped = first.filter((e) => e.at < at);
      assert.deepEqual(log(view([...stopped, ...later(same, at + pause)])), ['away', 'away'], why);
      const back = swipe({ x: -1, speed: second, fingersMs: 150, hz, seed: seed + 50 });
      assert.deepEqual(log(view([...stopped, ...later(back, at + pause)])), ['away', 'edge'], `back ${why}`);
      const down = swipe({ y: 1, speed: second, fingersMs: 150, hz, seed: seed + 50 });
      assert.deepEqual(log(view([...stopped, ...later(down, at + pause)])), ['away', 1], `down ${why}`);
    }
  });
});

test('five quick swipes are five steps', () => {
  both((view, name) => {
    for (const hz of HZ) {
      let all = [];
      for (let i = 0; i < 5; i += 1) {
        // The fingers land a moment before they move, and that stops the momentum.
        const start = i * 260;
        all = [...all.filter((e) => e.at < start - 25), ...later(swipe({ y: 1, speed: 2 + (i % 2), fingersMs: 100, hz, seed: i + 1 }), start)];
      }
      assert.deepEqual(log(view(all)), [1, 1, 1, 1, 1], `${name} ${hz}`);
    }
  });
});

test('fingers that stay down: slowing down and speeding up again is still one swipe', () => {
  for (const hz of HZ) {
    const long = [...swipe({ x: 1, speed: 2, fingersMs: 150, tail: false, hz }), ...later(swipe({ x: 1, speed: 2, fingersMs: 200, hz }), 160)];
    assert.deepEqual(log(long, { momentumKnown: true }), ['away']);
  }
});

test('fingers that stay down: a little way back is nothing, a long way back is the opposite', () => {
  const out = swipe({ x: 1, speed: 1.5, fingersMs: 200, tail: false });
  both((view) => {
    assert.deepEqual(log(view([...out, ...later(swipe({ x: -1, speed: 0.25, fingersMs: 90, tail: false }), 210)])), ['away']);
    assert.deepEqual(log(view([...out, ...later(swipe({ x: -1, speed: 1.5, fingersMs: 220, tail: false }), 210)])), ['away', 'edge']);
  });
});

test('a page that was busy: the tail that arrives late and merged is not a new swipe', () => {
  both((view, name) => {
    for (const hz of HZ) for (const from of [120, 200, 400]) for (const ms of [40, 90, 180, 350]) for (let seed = 1; seed <= 5; seed += 1) {
      const s = swipe({ x: 1, speed: 3, hz, seed, chunk: (at) => at > from && at < from + ms });
      assert.deepEqual(log(view(s)), ['away'], `${name} ${JSON.stringify({ hz, from, ms, seed })}`);
    }
  });
});

test('where it began counts for all of it, and is asked once', () => {
  // The swipe closes the card; its tail goes over what is there then.
  const h = play(swipe({ x: TO_EDGE }), { onSwipe: (self) => { self.where = 'dot'; } });
  assert.deepEqual(h.log, ['edge']);
  assert.equal(h.places, 1);
  assert.ok(h.taken.every(Boolean), 'the whole stream is ours');
  // Dwelling on the dot opens the rail in the middle of the swipe: it is still a swipe on the dot.
  const seen = [];
  const d = play(swipe({ x: AWAY, speed: 1.5, fingersMs: 150 }), { where: () => (h.places > 99 ? 'rail' : 'dot'), onSwipe: (_, i) => seen.push(i.where) });
  assert.deepEqual(d.log, ['away']);
  assert.deepEqual(seen, ['dot']);
});

test('elsewhere and over scrolling panels events are left alone', () => {
  for (const place of [null, 'panel']) {
    const h = play([...swipe({ y: 1 }), ...later(macNotches(4), 3000)], { where: () => place });
    assert.deepEqual(h.log, []);
    assert.deepEqual(h.progress, []);
    assert.ok(h.taken.every((v) => v === false));
  }
  // But the tail of the swipe that opened a panel does not scroll it.
  const h = play(swipe({ x: 1 }), { onSwipe: (self) => { self.where = 'panel'; } });
  assert.ok(h.taken.every(Boolean));
  // A tail that began over another window is nobody's.
  const tail = play(swipe({ x: 1 }).filter((e) => e.momentum));
  assert.deepEqual([tail.log, tail.taken.some(Boolean)], [[], false]);
});

test('progress follows the fingers, never falls while they go on, and ends in done or cancel', () => {
  for (const hz of HZ) {
    const h = play(swipe({ x: 1, speed: 0.7, fingersMs: 200, hz, jitter: 0 }));
    const track = h.progress.filter((p) => p.state === 'track');
    assert.ok(track.length >= 4);
    for (let i = 1; i < track.length; i += 1) assert.ok(track[i].progress >= track[i - 1].progress);
    assert.ok(track.every((p) => p.progress > 0 && p.progress < 1 && p.to === 'away' && p.where === 'card'));
    assert.deepEqual(h.progress.at(-1).state, 'done');
    assert.equal(h.progress.filter((p) => p.state === 'done').length, 1);

    const short = play(swipe({ x: 1, speed: 0.4, fingersMs: 80, hz, tail: false }));
    assert.deepEqual(short.log, []);
    assert.equal(short.progress.at(-1).state, 'cancel');
    assert.equal(short.progress.at(-1).progress, 0);
  }
});

test('turning back before the threshold lets go of the first direction and shows the other', () => {
  const h = play([...swipe({ x: 1, speed: 0.5, fingersMs: 80, tail: false }), ...later(swipe({ x: -1, speed: 0.7, fingersMs: 280, tail: false }), 90)]);
  const states = h.progress.map((p) => `${p.to}:${p.state}`).filter((s, i, all) => s !== all[i - 1]);
  assert.deepEqual(states, ['away:track', 'away:cancel', 'edge:track', 'edge:done']);
  assert.deepEqual(h.log, ['edge']);
});

test('what means nothing in a place is not shown there', () => {
  const h = play(swipe({ x: AWAY }), { where: () => 'rail' });
  assert.deepEqual([h.log, h.progress], [[], []]);
  assert.deepEqual(log(swipe({ x: TO_EDGE }), { where: () => 'dot' }), []);
  assert.deepEqual(log(swipe({ x: AWAY }), { where: () => 'dot' }), ['away']);
});

test('what each gesture does', () => {
  const at = (where, kind, to) => gestureAction({ where, kind, to });
  assert.equal(at('dot', 'swipe', 'away'), 'open');
  assert.equal(at('dot', 'swipe', 'edge'), null);
  assert.equal(at('rail', 'swipe', 'edge'), 'close');
  assert.equal(at('card', 'swipe', 'edge'), 'close');
  assert.equal(at('card', 'swipe', 'away'), 'next-period');
  assert.equal(at('rail', 'swipe', 'away'), null);
  assert.equal(at('rail', 'step'), 'step');
  assert.equal(at('card', 'pinch', 'out'), 'insights');
  assert.equal(at('panel', 'pinch', 'in'), 'back');
  for (const kind of ['swipe', 'step']) for (const to of ['away', 'edge']) assert.equal(at('panel', kind, to), null);
});

test('a wheel with notches steps once per notch, and no faster than the eye can follow', () => {
  assert.deepEqual(log(macNotches(1)), [1]);
  assert.deepEqual(log(macNotches(3, { sign: -1 })), [-1, -1, -1]);
  assert.deepEqual(log(merge(macNotches(2), later(macNotches(2, { sign: -1 }), 330))), [1, 1, -1, -1]);
  const spun = log(macNotches(40, { every: 10, lines: 30 }));
  assert.ok(spun.length >= 4 && spun.length <= 5, `${spun.length}`);
  // Other systems and Firefox.
  const tick = { ...macNotches(1)[0], deltaY: 120, wheelDeltaY: -120 };
  assert.deepEqual(log([tick]), [1]);
  assert.deepEqual(log([{ ...tick, deltaY: 3, wheelDeltaY: undefined, deltaMode: 1 }]), [1]);
  assert.deepEqual(log([{ ...tick, deltaY: 1, wheelDeltaY: undefined, deltaMode: 2 }]), [1]);
  // Tilting it does not swipe.
  assert.deepEqual(log([{ ...tick, deltaX: 120, deltaY: 0, wheelDeltaX: -120, wheelDeltaY: 0 }]), []);
});

test('a trackpad is not taken for a wheel', () => {
  for (const hz of HZ) for (const speed of [0.5, 2, 5, 9]) for (const e of swipe({ y: 1, speed, hz })) assert.equal(isNotched(e), false);
});

test('pinch out and in: once each, also when it goes on', () => {
  both((view) => {
    for (const hz of HZ) {
      assert.deepEqual(log(view(pinch({ scale: 1.6, hz }))), ['out']);
      assert.deepEqual(log(view(pinch({ scale: 0.6, hz }))), ['in']);
      assert.deepEqual(log(view(pinch({ scale: 4, ms: 900, hz }))), ['out']);
      assert.deepEqual(log(view(pinch({ scale: 1.1, hz }))), []);
      // The last event has no movement and ends it: the next pinch counts at once.
      assert.deepEqual(log(view([...pinch({ scale: 1.6, hz }), ...later(pinch({ scale: 0.6, hz }), 290)])), ['out', 'in']);
    }
  });
  const h = play(pinch({ scale: 1.15 }));
  assert.equal(h.progress.at(-1).state, 'cancel');
  assert.deepEqual(log(pinch({ scale: 0.5 }), { where: () => 'panel' }), ['in']);
});

test('the uneven movement of a pinch does not swipe, and a pinch during momentum counts', () => {
  const wobble = later(swipe({ x: 1, speed: 0.5, fingersMs: 260, tail: false }), 5);
  assert.deepEqual(log(merge(pinch({ scale: 1.6 }), wobble)), ['out']);
  assert.deepEqual(log(interrupt(swipe({ y: 1 }), pinch({ scale: 1.6 }), 400)), [1, 'out']);
});

test('switched off or cancelled', () => {
  assert.deepEqual(log(swipe({ x: 1 }), { enabled: () => false }), []);
  const h = play([]);
  const s = swipe({ x: 1, speed: 0.8, fingersMs: 250 });
  h.play(s.slice(0, 4), 2000);
  assert.equal(h.gestures.busy(), true);
  h.gestures.cancel();
  assert.equal(h.gestures.busy(), false);
  h.play(s.slice(4).map((e) => e), 2000);
  assert.deepEqual(h.log, []);
  h.gestures.destroy();
});

/* ---- fingers on glass ---- */

test('touch: the same intents; the finger itself says the direction', () => {
  for (const options of [{}, { natural: () => false }]) {
    assert.deepEqual(log(touchSwipe({ by: [110, 8] }), options), ['edge']);
    assert.deepEqual(log(touchSwipe({ by: [-110, 8] }), options), ['away']);
    assert.deepEqual(log(touchSwipe({ by: [-110, 0] }), { ...options, edge: () => 'left' }), ['edge']);
    assert.deepEqual(log(touchSwipe({ by: [6, -90] }), options), [1]);
    assert.deepEqual(log(touchSwipe({ by: [6, 90] }), options), [-1]);
  }
});

test('touch: a quick short one counts when the finger lifts, a slow short one does not', () => {
  assert.deepEqual(log(touchSwipe({ by: [30, 0], ms: 60 })), ['edge']);
  assert.deepEqual(log(touchSwipe({ by: [30, 0], ms: 600 })), []);
  assert.deepEqual(log(touchSwipe({ by: [30, 0], ms: 60, hold: 300 })), [], 'stopped before lifting');
  assert.deepEqual(log(touchSwipe({ by: [50, 0], ms: 600 })), ['edge'], 'more than half of the way');
  const h = play(touchSwipe({ by: [30, 0], ms: 600 }));
  assert.equal(h.progress.at(-1).state, 'cancel');
});

test('touch: taps, diagonals, cancelled fingers and mice are nothing', () => {
  assert.deepEqual(log(touchSwipe({ by: [6, 5] })), []);
  assert.deepEqual(log(touchSwipe({ by: [90, 90] })), []);
  assert.deepEqual(log(touchSwipe({ by: [40, 0], cancel: true })), []);
  assert.deepEqual(log(touchSwipe({ by: [110, 0] }).map((e) => ({ ...e, pointerType: 'mouse' }))), []);
  assert.deepEqual(log(touchSwipe({ by: [110, 0] }), { where: () => 'panel' }), []);
  assert.deepEqual(log(touchSwipe({ by: [0, 110] }), { where: () => 'rail' }), [], 'moves the sidebar along the edge');
});

test('touch: two fingers pinch', () => {
  const two = (scale) => merge(
    touchSwipe({ from: [150, 200], by: [-50 * (scale - 1), 0], id: 1, ms: 200 }),
    later(touchSwipe({ from: [250, 200], by: [50 * (scale - 1), 0], id: 2, primary: false, ms: 200 }), 1),
  );
  assert.deepEqual(log(two(1.8)), ['out']);
  assert.deepEqual(log(two(0.5)), ['in']);
  assert.deepEqual(log(two(1.05)), []);
  assert.deepEqual(log(two(0.5), { where: () => 'panel' }), ['in']);
  // And afterwards one finger works again.
  assert.deepEqual(log([...two(1.8), ...later(touchSwipe({ by: [110, 0], id: 3 }), 500)]), ['out', 'edge']);
});

test('a thousand random swipes, each followed by another one', () => {
  const rnd = random(11);
  const pick = (a, b) => a + rnd() * (b - a);
  for (let i = 0; i < 1000; i += 1) {
    const make = (seed) => ({
      x: 1, y: pick(-0.3, 0.3), speed: Math.exp(pick(-0.3, 2)), fingersMs: pick(130, 350), hz: rnd() < 0.5 ? 60 : 120, seed,
      jitter: pick(0, 0.4), tau: pick(150, 500), liftGap: pick(0, 45), pairs: rnd() < 0.3,
    });
    const a = make(i);
    const at = a.fingersMs + pick(60, 900);
    const all = [...swipe(a).filter((e) => e.at < at), ...later(swipe(make(i + 5000)), at + pick(15, 110))];
    assert.deepEqual(log(all, { momentumKnown: true }), ['away', 'away'], JSON.stringify(a));
  }
});
