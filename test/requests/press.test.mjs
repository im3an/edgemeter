// A press counts for the request it began on, and for no other: every way to press, every way in which the request can change meanwhile.
import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from '../settings/browser.mjs';
import { press } from './press.mjs';

const kit = await launch();

const CHANGES = {
  withdrawn: () => t.set(t.list.slice(1)),
  'closed and opened': () => { t.panel.close(); t.panel.open(); },
  'show(id)': () => t.panel.show(t.list[1].id),
  replaced: () => { const x = structuredClone(t.list); x[0].detail = { command: 'rm -rf ~', json: { command: 'rm -rf ~' } }; t.set(x); },
  'show(b), show(a)': () => { t.panel.show(t.list[1].id); t.panel.show(t.list[0].id); },
  'out of view': () => { const { style } = document.getElementById('hull'); t.panel.close(); style.visibility = 'hidden'; setTimeout(() => { style.visibility = ''; t.panel.open(); }, 150); },
};
const next = CHANGES.withdrawn;
const [A, B] = [[['id-1', 'allow']], [['id-2', 'allow']]];
const cases = [];
/** want: the answers in the end. what() gets the page, the middle of Allow, change(way) and touch(type, ...points). */
const add = (name, want, what) => cases.push({ name, want, what });

for (const [name, way] of Object.entries(CHANGES)) {
  add(`mouse, ${name}`, [], async ({ p, change }) => { await p.mouse.down(); await change(way); await p.mouse.up(); });
  add(`pen, ${name}`, [], async ({ pen, change }) => { await pen('mousePressed'); await change(way); await pen('mouseReleased'); });
  add(`touch, ${name}`, [], async ({ at, touch, change }) => { await touch('touchStart', at); await change(way); await touch('touchEnd'); });
  add(`Space, ${name}`, [], async ({ p, focus, change }) => { await focus(); await p.keyboard.down('Space'); await change(way); await p.keyboard.up('Space'); });
  for (const key of ['Space', 'Enter']) add(`${key} on the title, then on Allow, ${name}`, [], async ({ p, focus, change }) => { await focus('.rq-title'); await p.keyboard.down(key); await change(way); await focus(); await p.keyboard.down(key); await p.keyboard.up(key); });
}
for (const from of ['.rq-title', '[data-answer=deny]']) add(`Space on ${from}, focus to Allow, up`, [], async ({ p, focus }) => { await focus(from); await p.keyboard.down('Space'); await focus(); await p.keyboard.up('Space'); });
add('Space held, focus away and back', [], async ({ p, focus, change }) => { await focus(); await p.keyboard.down('Space'); await change(next); await p.evaluate(() => document.activeElement.blur()); await focus(); await p.keyboard.up('Space'); });
add('Space held, a click by script is refused, and so is letting go', [], async ({ p, focus, change, click }) => { await focus(); await p.keyboard.down('Space'); await change(next); await focus(); await click(); await p.keyboard.up('Space'); });
add('Space held, Enter elsewhere, then up', [], async ({ p, focus, change }) => { await focus(); await p.keyboard.down('Space'); await change(next); await focus('.rq-title'); await p.keyboard.press('Enter'); await focus(); await p.keyboard.up('Space'); });
add('Enter held on', A, async ({ p, focus, ready }) => { await focus(); await p.keyboard.down('Enter'); await ready(true); await focus(); for (let i = 0; i < 5; i += 1) await p.keyboard.down('Enter'); await p.keyboard.up('Enter'); });

// Assistive technology clicks without a press.
add('assistive click', A, ({ click }) => click());
add('assistive click, too early', [], async ({ p, click }) => { await p.evaluate(next); await p.waitForSelector('.rq-foot[data-phase=arming]'); await click(); });
add('assistive click on the next one', B, async ({ change, click }) => { await change(next); await click(); });
add('a click on the text, then the first assistive click', A, async ({ p, text, click }) => { await p.mouse.click(...await text()); await click(); });
add('a click on the text, the next one, then the first assistive click', B, async ({ p, text, change, click }) => { await p.mouse.click(...await text()); await change(next); await click(); });
add('slid off Allow, the next one, then the first assistive click', B, async ({ p, change, click }) => { await p.mouse.down(); await p.mouse.move(3, 700); await p.mouse.up(); await change(next); await click(); });
add('Enter on the text, then the first assistive click', A, async ({ p, focus, click }) => { await focus('.rq-title'); await p.keyboard.press('Enter'); await p.waitForTimeout(30); await click(); });

// Something else happens while the mouse is held.
const held = (name, want, what) => add(`mouse held, ${name}`, want, async (o) => { await o.p.mouse.down(); await o.change(next); await what(o); await o.p.mouse.up(); });
held('a click by script that is too early uses nothing up', [], async ({ p, click, ready }) => { await p.evaluate(() => { t.panel.close(); t.panel.open(); }); await click(); await ready(true); });
held('an assistive click answers once', B, ({ click }) => click());
held('Enter on the title', [], async ({ p, focus }) => { await focus('.rq-title'); await p.keyboard.press('Enter'); });
held('right button', [], async ({ p }) => { await p.mouse.down({ button: 'right' }); await p.mouse.up({ button: 'right' }); });
held('touch that is cancelled', [], async ({ at, touch }) => { await touch('touchStart', at); await touch('touchCancel'); });
held('touch elsewhere', [], async ({ p, text, touch }) => { await touch('touchStart', await text()); await touch('touchEnd'); await p.waitForTimeout(600); });
add('two fingers', [], async ({ at, touch, change }) => { await touch('touchStart', at); await change(next); const other = [at[0] - 20, at[1] - 150]; await touch('touchStart', at, other); await touch('touchEnd', at); await touch('touchEnd'); });
add('pointercancel by script', [], async ({ p, change }) => { await p.mouse.down(); await p.evaluate(() => document.querySelector('[data-answer=allow]').dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 1 }))); await change(next); await p.mouse.up(); });
add('resized meanwhile', [], async ({ p, change }) => { await p.mouse.down(); await p.setViewportSize({ width: 700, height: 500 }); await change(next); await p.setViewportSize({ width: 900, height: 760 }); await p.mouse.up(); });
add('second half of a double click', A, async ({ p, ready }) => { await p.mouse.down(); await p.mouse.up(); await p.mouse.down({ clickCount: 2 }); await ready(true); await p.mouse.up({ clickCount: 2 }); });

add('a normal click after a refused one', B, async ({ p, change }) => { await p.mouse.down(); await change(next); await p.mouse.up(); await p.mouse.down(); await p.mouse.up(); });
add('a normal tap', A, ({ p, at }) => p.touchscreen.tap(...at));
add('a click without pointerId, as in older browsers', A, async ({ p }) => { await p.evaluate(() => addEventListener('click', (e) => Object.defineProperty(e, 'pointerId', { value: undefined }), { capture: true })); await p.mouse.down(); await p.mouse.up(); });
add('the same, held over a change', [], async ({ p, change }) => { await p.evaluate(() => addEventListener('click', (e) => Object.defineProperty(e, 'pointerId', { value: undefined }), { capture: true })); await p.mouse.down(); await change(next); await p.mouse.up(); });

test('a press counts for the request it began on, and for no other', { skip: kit ? false : 'Playwright is not installed' }, async () => {
  try { assert.deepEqual(await press(kit, cases), []); } finally { await kit.close(); }
});
