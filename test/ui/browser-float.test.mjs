// The small shared-browser window stays in the turn where the AI used the browser, also after a
// reload or on another device, and moves only when a later turn uses it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { createUiServer } from './helper.mjs';

const turn = (id, message, browser = false) => ({ id, message, status: 'succeeded', response: '返信 ' + id, attachments: [],
  progress: browser ? [{ message: '操作を実行しています：browser_open' }, { message: '操作が完了しました：browser_open' }] : [] });
const pixel = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';

test('the browser window stays in the turn where the browser was used', async () => {
  const server = createUiServer();
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  let turns = [turn('t0', 'こんにちは'), turn('t1', 'ブラウザで調べて', true)];
  let browserState = { id: 'b1', version: 1, owner: 'agent', url: 'https://example.com/', activeTabId: 'tab1', width: 1280, height: 800, pointers: {}, tabs: [] };
  let browser;
  try {
    browser = await chromium.launch();
    const open = async () => {
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      await context.route('**/api/chat/messages', route => route.fulfill({ json: turns }));
      await context.route(/\/api\/browser(\?.*)?$/, route => route.fulfill({ json: { ...browserState, image: pixel } }));
      const page = await context.newPage();
      await page.goto(base + '/');
      await page.waitForFunction(n => document.querySelectorAll('#messages>.turn').length === n, turns.length);
      await page.waitForTimeout(600);
      return page;
    };
    const host = page => page.evaluate(() => document.getElementById('browser-float').closest('.turn')?.dataset.turn ?? null);
    const page = await open();
    assert.equal(await host(page), 't1');

    // Later turns that do not use the browser, and the browser moving on, leave it there,
    // after a reload and on another device alike.
    turns = [...turns, turn('t2', '別の話'), turn('t3', 'さらに別の話')];
    browserState = { ...browserState, version: 5, url: 'https://example.com/next' };
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('#messages>.turn').length === 4);
    await page.waitForTimeout(600);
    assert.equal(await host(page), 't1');
    assert.equal(await host(await open()), 't1');

    // A later turn that uses the browser takes it.
    turns = [...turns, turn('t4', 'もう一度見せて', true)];
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('#messages>.turn').length === 5);
    await page.waitForTimeout(600);
    assert.equal(await host(page), 't4');

    // Opening it yourself puts it in the latest turn, and it stays there after a reload.
    turns = [...turns, turn('t5', '自分で見る')];
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('#messages>.turn').length === 6);
    await page.evaluate(() => document.getElementById('open-browser').click());
    await page.evaluate(() => document.getElementById('browser-panel').close());
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('#messages>.turn').length === 6);
    await page.waitForTimeout(600);
    assert.equal(await host(page), 't5');
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
});
