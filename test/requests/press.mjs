// Runs a table of ways to press, each on a fresh page, and returns those that ended in other answers than they should.
export async function press(kit, cases, fixture = 'three') {
  const wrong = [];
  const run = async ({ name, want, what }) => {
    const p = await kit.page(`case=${fixture}`, { area: 'requests', reducedMotion: 'reduce', hasTouch: true });
    try {
      p.setDefaultTimeout(8000);
      const ready = async (left) => { if (left) await p.waitForSelector('.rq-foot:not([data-phase=ready])'); await p.waitForSelector('.rq-foot[data-phase=ready]'); };
      await ready();
      const middle = async (selector) => { const b = await p.locator(selector).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
      const at = await middle('[data-answer=allow]');
      const cdp = await p.context().newCDPSession(p);
      await p.mouse.move(...at);
      await what({
        p, at, ready,
        text: () => middle('.rq-page:not(.leaving) .rq-title'),
        focus: (selector = '[data-answer=allow]') => p.evaluate((s) => [...document.querySelectorAll(s)].at(-1).focus(), selector),
        click: () => p.evaluate(() => document.querySelector('[data-answer=allow]').click()),
        change: async (way) => { await p.evaluate(way); await ready(true); },
        touch: (type, ...points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) }),
        pen: (type) => cdp.send('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1, pointerType: 'pen' }),
      });
      await p.waitForTimeout(80);
      const got = await p.evaluate(() => t.answers);
      if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${name}: ${JSON.stringify(got)}`);
    } catch (e) { wrong.push(`${name}: ${e.message.slice(0, 200)}`); } finally { await p.context().close(); }
  };
  const left = [...cases];
  await Promise.all(Array.from({ length: 5 }, async () => { while (left.length) await run(left.shift()); }));
  return wrong;
}
