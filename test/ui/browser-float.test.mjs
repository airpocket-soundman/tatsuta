// The small shared-browser window stays in the turn where the browser was used, also after a reload,
// and moves to the latest turn only when the browser itself changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { createUiServer } from './helper.mjs';

const turn = (id, message) => ({ id, message, status: 'succeeded', response: '返信 ' + id, progress: [], attachments: [] });
const pixel = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';

test('the browser window stays in the turn where the browser was used', async () => {
  const server = createUiServer();
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  let turns = [turn('t1', 'ブラウザで調べて')];
  let browserState = { id: 'b1', version: 1, owner: 'agent', url: 'https://example.com/', activeTabId: 'tab1', width: 1280, height: 800, pointers: {}, tabs: [] };
  let browser;
  try {
    browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.route('**/api/chat/messages', route => route.fulfill({ json: turns }));
    await context.route('**/api/browser?*', route => route.fulfill({ json: { ...browserState, image: pixel } }));
    await context.route('**/api/browser', route => route.fulfill({ json: { ...browserState, image: pixel } }));
    const page = await context.newPage();
    const host = () => page.evaluate(() => document.getElementById('browser-float').closest('.turn')?.dataset.turn ?? null);
    await page.goto(base + '/');
    await page.waitForFunction(() => document.getElementById('browser-float').closest('.turn'));
    assert.equal(await host(), 't1');

    // Later turns that do not touch the browser leave the window where it was, also after a reload.
    turns = [...turns, turn('t2', '別の話'), turn('t3', 'さらに別の話')];
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('#messages>.turn').length === 3);
    await page.waitForTimeout(500);
    assert.equal(await host(), 't1');

    // The browser moves on (a new page): the window follows to the latest turn.
    browserState = { ...browserState, url: 'https://example.com/next' };
    await page.waitForFunction(() => document.getElementById('browser-float').closest('.turn')?.dataset.turn === 't3', null, { timeout: 5000 });
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('#messages>.turn').length === 3);
    await page.waitForTimeout(500);
    assert.equal(await host(), 't3');
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
});
