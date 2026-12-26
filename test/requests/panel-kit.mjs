// The request panel on a test page of its own, for the panel tests. `p` is the page of the last open().
import { after } from 'node:test';
import { launch } from '../settings/browser.mjs';

export const kit = await launch();
export const skip = kit ? false : 'Playwright is not installed';
export let p;
export const open = async (query = '', options) => { await p?.context().close(); p = await kit.page(query, { area: 'requests', reducedMotion: 'reduce', ...options }); p.setDefaultTimeout(3000); return p; };
export const phase = () => p.locator('.rq-foot').getAttribute('data-phase');
export const until = (name) => p.waitForSelector(`.rq-foot[data-phase=${name}]`);
export const answers = () => p.evaluate(() => t.answers);
export const button = (name) => p.getByRole('button', { name, exact: true });
export const text = () => p.locator('.rq-page:not(.leaving)').innerText();
export const title = () => p.locator('.rq-page:not(.leaving) .rq-title').innerText();
export const ids = () => p.evaluate(() => t.list.map((r) => r.id));
export const active = () => p.evaluate(() => document.activeElement.className || document.activeElement.id || document.activeElement.tagName);
after(async () => { await p?.context().close(); await kit?.close(); });
