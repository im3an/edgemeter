// "Always allow" takes two presses. Each of them counts only where and when it began; nothing that was one press may count as two.
import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from '../settings/browser.mjs';
import { press } from './press.mjs';

const kit = await launch();
const RULE = '.rq-rule';
const SURE = '.rq-always';
const ALWAYS = [['id-1', 'always']];
const cases = [];
/** Like the other table; `open` presses the first button and waits until the second one can be pressed. */
const add = (name, want, what) => cases.push({ name, want, what: (o) => {
  const { p } = o;
  const settled = () => p.waitForSelector(`${SURE}[aria-disabled=false]`);
  const at = async (s) => { const b = await p.locator(s).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
  const over = async (s) => p.mouse.move(...await at(s));
  return what({ ...o, settled, over, where: at, open: async () => { await over(RULE); await p.mouse.down(); await p.mouse.up(); await settled(); }, script: (s) => p.evaluate((x) => document.querySelector(x).click(), s) });
} });

add('two clicks', ALWAYS, async ({ p, open, over }) => { await open(); await over(SURE); await p.mouse.down(); await p.mouse.up(); });
add('two taps', ALWAYS, async ({ p, settled, where }) => { await p.touchscreen.tap(...await where(RULE)); await settled(); await p.touchscreen.tap(...await where(SURE)); });
add('two keys', ALWAYS, async ({ p, focus, settled }) => { await focus(RULE); await p.keyboard.press('Enter'); await settled(); await focus(SURE); await p.keyboard.press('Space'); });
add('two assistive clicks', ALWAYS, async ({ script, settled }) => { await script(RULE); await settled(); await script(SURE); });
add('the first click alone', [], async ({ p, open }) => { await open(); await p.waitForTimeout(300); });

// Too early
add('second click at once', [], async ({ p, over }) => { await over(RULE); await p.mouse.down(); await p.mouse.up(); await over(SURE); await p.mouse.down(); await p.mouse.up(); });
add('assistive click at once', [], async ({ script }) => { await script(RULE); await script(SURE); });
add('begun too early, let go later', [], async ({ p, over, settled }) => { await over(RULE); await p.mouse.down(); await p.mouse.up(); await over(SURE); await p.mouse.down(); await settled(); await p.mouse.up(); });
add('ten clicks in a row in one place', [], async ({ p, over }) => { await over(RULE); for (let i = 0; i < 10; i += 1) { await p.mouse.down({ clickCount: i + 1 }); await p.mouse.up({ clickCount: i + 1 }); await p.waitForTimeout(90); } });
add('Enter held on', [], async ({ p, focus, settled }) => { await focus(RULE); await p.keyboard.down('Enter'); await settled(); await focus(SURE); for (let i = 0; i < 5; i += 1) await p.keyboard.down('Enter'); await p.keyboard.up('Enter'); });
add('Space held from before, focus on the second button', [], async ({ p, script, focus, settled }) => { await focus(RULE); await p.keyboard.down('Space'); await script(RULE); await focus(SURE); await p.waitForTimeout(900); await p.keyboard.up('Space'); });
add('Space held on the text, then on the second button', [], async ({ p, open, focus }) => { await open(); await focus('.rq-meaning'); await p.keyboard.down('Space'); await focus(SURE); await p.keyboard.up('Space'); });
add('without looking at it: scripts, 20 ms apart', [], async ({ p }) => { await p.evaluate(async () => { for (const s of ['.rq-rule', '.rq-always', '.rq-always', '.rq-always']) { document.querySelector(s).click(); await new Promise((r) => setTimeout(r, 20)); } }); });

// The first step does not count for the other ones, nor they for it
add('pressed on Always allow..., let go on the second button', [], async ({ p, over, script, settled }) => { await over(RULE); await p.mouse.down(); await over(SURE); await p.mouse.up(); await script(RULE); await settled(); });
add('held on Allow meanwhile, let go on it: a plain Allow', [['id-1', 'allow']], async ({ p, over, script, settled }) => { await over('[data-answer=allow]'); await p.mouse.down(); await script(RULE); await settled(); await p.mouse.up(); });
add('pressed on Allow, let go on the second button', [], async ({ p, open, over }) => { await open(); await over('[data-answer=allow]'); await p.mouse.down(); await over(SURE); await p.mouse.up(); });
add('Allow while it is open is a plain Allow', [['id-1', 'allow']], async ({ p, open, over }) => { await open(); await over('[data-answer=allow]'); await p.mouse.down(); await p.mouse.up(); });
add('Deny while it is open', [['id-1', 'deny']], async ({ p, open, over }) => { await open(); await over('[data-answer=deny]'); await p.mouse.down(); await p.mouse.up(); });
add('Not now, and at once where the terminal button comes back', [], async ({ p, open, over }) => { await open(); await over('.rq-small:not(.rq-always)'); for (const n of [1, 2]) { await p.mouse.down({ clickCount: n }); await p.mouse.up({ clickCount: n }); } });
add('Not now, back again: the press of the first time does not count', [], async ({ p, open, over, script, settled }) => {
  await open(); await over(SURE); await p.mouse.down();
  await script('.rq-pair .rq-small'); await p.waitForSelector(`${RULE}[aria-disabled=false]`); await script(RULE); await settled(); await p.mouse.up();
});

// The request changes between or during the presses
const ways = {
  withdrawn: () => t.set(t.list.slice(1)), 'closed and opened': () => { t.panel.close(); t.panel.open(); }, 'show(id)': () => t.panel.show(t.list[1].id),
  'show(b), show(a)': () => { t.panel.show(t.list[1].id); t.panel.show(t.list[0].id); },
  replaced: () => { const x = structuredClone(t.list); x[0].detail = { command: 'npm run lint', json: { command: 'npm run lint' } }; x[0].rule.text = 'npm run lint'; t.set(x); },
};
for (const [name, way] of Object.entries(ways)) {
  add(`held on the second button, ${name}`, [], async ({ p, open, over, change, script, settled }) => { await open(); await over(SURE); await p.mouse.down(); await change(way); await script(RULE); await settled(); await p.mouse.up(); });
  add(`held on the first button, ${name}`, [], async ({ p, over, change }) => { await over(RULE); await p.mouse.down(); await change(way); await p.mouse.up(); await p.waitForTimeout(800); assert.equal(await p.locator('.rq-foot').getAttribute('data-step'), 'offer'); });
  add(`open, then ${name}: it starts over`, [], async ({ p, open, over, change }) => { await open(); await over(SURE); await change(way); assert.equal(await p.locator(SURE).isVisible(), false); await p.mouse.down(); await p.mouse.up(); await p.waitForTimeout(100); assert.deepEqual((await p.evaluate(() => t.answers)).filter(([, a]) => a === 'always'), []); await p.evaluate(() => { t.answers.length = 0; }); });
  add(`touch held on the second button, ${name}`, [], async ({ open, where, touch, change, script, settled }) => { await open(); await touch('touchStart', await where(SURE)); await change(way); await script(RULE); await settled(); await touch('touchEnd'); });
  add(`Space held on the second button, ${name}`, [], async ({ p, open, focus, change }) => { await open(); await focus(SURE); await p.keyboard.down('Space'); await change(way); await p.keyboard.up('Space'); });
}
add('one finger on the text, another on the second button', ALWAYS, async ({ p, open, where, text }) => { await open(); await p.mouse.move(...await text()); await p.mouse.down(); await p.touchscreen.tap(...await where(SURE)); await p.mouse.up(); });
add('one finger held since before, let go; the second button is not pressed', [], async ({ open, where, touch, settled, script }) => { await touch('touchStart', await where(RULE)); await script(RULE); await settled(); await touch('touchEnd'); void open; });
add('cancelled by the system', [], async ({ open, where, touch }) => { await open(); await touch('touchStart', await where(SURE)); await touch('touchCancel'); });
add('right button', [], async ({ p, open, over }) => { await open(); await over(SURE); await p.mouse.down({ button: 'right' }); await p.mouse.up({ button: 'right' }); });
add('five times', ALWAYS, async ({ p, open, over }) => { await open(); await over(SURE); for (let i = 0; i < 5; i += 1) { await p.mouse.down(); await p.mouse.up(); } });
add('the same press does not answer the next request', ALWAYS, async ({ p, open, over, ready }) => { await open(); await over(SURE); await p.mouse.down(); await p.mouse.up(); await p.mouse.down(); await ready(true); await p.mouse.up(); });

test('both presses of "Always allow" count only where and when they began', { skip: kit ? false : 'Playwright is not installed' }, async () => {
  try { assert.deepEqual(await press(kit, cases, 'rules'), []); } finally { await kit.close(); }
});
