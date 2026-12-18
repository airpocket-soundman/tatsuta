// The mouse wheel and a swipe on the shared browser's picture scroll the page, gathered into one
// request, and only while the person holds the controls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { createUiServer } from './helper.mjs';

const pixel = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';

test('wheel and swipe on the browser picture scroll the page while the person holds it', async () => {
  const server = createUiServer();
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  let state = { id: 'b1', version: 1, owner: 'agent', url: 'https://example.com/', activeTabId: 'tab1', width: 1280, height: 800, pointers: {}, tabs: [], presentation: null };
  const scrolls = [];
  let browser;
  try {
    browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
    await context.route('**/api/chat/messages', route => route.fulfill({ json: [] }));
    await context.route(/\/api\/browser(\?.*)?$/, route => route.fulfill({ json: { ...state, image: pixel } }));
    await context.route('**/api/browser/action', route => {
      const body = route.request().postDataJSON();
      if (body.action === 'scroll') scrolls.push(body.y);
      route.fulfill({ json: state });
    });
    await context.route('**/api/browser/pointer', route => route.fulfill({ json: state }));
    const page = await context.newPage();
    await page.goto(base + '/');
    await page.click('#open-browser');
    await page.waitForSelector('#bp-image:not([hidden])');
    const box = await page.locator('#bp-image').boundingBox();
    const wheel = async deltaY => { await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.wheel(0, deltaY); };

    // Tatsuta holds it: the wheel does not reach the page.
    await wheel(300);
    await page.waitForTimeout(400);
    assert.deepEqual(scrolls, []);

    // The person holds it: wheel steps are gathered into fewer scrolls, in page pixels.
    state = { ...state, owner: 'user', version: 2 };
    await page.waitForFunction(() => document.getElementById('bp-toggle').textContent === 'Tatsutaに渡す');
    for (let i = 0; i < 3; i++) await wheel(100);
    await page.waitForTimeout(400);
    assert.ok(scrolls.length >= 1 && scrolls.length < 3, String(scrolls));
    assert.ok(scrolls.every(y => y > 0));
    const before = scrolls.length;

    // A swipe up scrolls down and is not taken as a click.
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.evaluate(({ x, y }) => {
      const image = document.getElementById('bp-image');
      const touch = clientY => new Touch({ identifier: 1, target: image, clientX: x, clientY });
      image.dispatchEvent(new TouchEvent('touchstart', { touches: [touch(y)], bubbles: true, cancelable: true }));
      for (const step of [y - 40, y - 80, y - 120]) image.dispatchEvent(new TouchEvent('touchmove', { touches: [touch(step)], bubbles: true, cancelable: true }));
      image.dispatchEvent(new TouchEvent('touchend', { touches: [], bubbles: true, cancelable: true }));
    }, { x, y });
    await page.waitForTimeout(500);
    assert.ok(scrolls.length > before);
    assert.ok(scrolls.slice(before).every(y => y > 0));
  } finally {
    await browser?.close();
    server.close();
  }
});

test('the browser panel stays fixed, fits the page picture inside, and draws the page scrollbar', async () => {
  const server = createUiServer();
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const state = { id: 'b1', version: 1, owner: 'user', url: 'https://example.com/', activeTabId: 'tab1', width: 1280, height: 800, pointers: {}, tabs: [], presentation: null, scroll: { y: 2000, height: 8000, viewport: 800 } };
  let browser;
  try {
    browser = await chromium.launch();
    for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 780 }]) {
      const context = await browser.newContext({ viewport });
      await context.route('**/api/chat/messages', route => route.fulfill({ json: [] }));
      await context.route(/\/api\/browser(\?.*)?$/, route => route.fulfill({ json: { ...state, image: pixel } }));
      const page = await context.newPage();
      await page.route('**/api/browser/open', route => route.fulfill({ json: { ...state, image: pixel } }));
      await page.goto(base + '/');
      await page.evaluate(() => document.getElementById('open-browser').click());   // in the menu on a phone
      await page.waitForSelector('#bp-image:not([hidden])');
      await page.waitForTimeout(300);
      const layout = await page.evaluate(() => {
        const panel = document.getElementById('browser-panel'), frame = document.getElementById('bp-frame').getBoundingClientRect();
        const stage = document.getElementById('bp-stage').getBoundingClientRect(), thumb = document.getElementById('bp-thumb');
        return { scrolls: panel.scrollHeight > panel.clientHeight + 1, overflow: getComputedStyle(panel).overflowY,
          inside: frame.top >= stage.top - 1 && frame.bottom <= stage.bottom + 1 && frame.left >= stage.left - 1 && frame.right <= stage.right + 1,
          ratio: frame.width / frame.height, bar: !document.getElementById('bp-scrollbar').hidden,
          thumbTop: thumb.style.top, thumbHeight: thumb.style.height, cursor: getComputedStyle(document.getElementById('bp-image')).cursor };
      });
      assert.equal(layout.scrolls, false, JSON.stringify(viewport));
      assert.equal(layout.overflow, 'hidden');
      assert.ok(layout.inside, JSON.stringify(viewport));
      assert.ok(Math.abs(layout.ratio - 1.6) < 0.02, String(layout.ratio));
      assert.equal(layout.bar, true);
      assert.equal(layout.thumbTop, '25%');
      assert.equal(layout.thumbHeight, '10%');
      assert.equal(layout.cursor, 'default');
      await context.close();
    }
  } finally {
    await browser?.close();
    server.close();
  }
});

test('a show request opens the panel on a screen that is already open, not on one opened later', async () => {
  const server = createUiServer();
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  let state = { id: 'b1', version: 1, owner: 'agent', url: 'https://example.com/', activeTabId: 'tab1', width: 1280, height: 800, pointers: {}, tabs: [], presentation: null, frame: 'f1' };
  let browser;
  try {
    browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.route('**/api/chat/messages', route => route.fulfill({ json: [] }));
    await context.route(/\/api\/browser(\?.*)?$/, route => route.fulfill({ json: { ...state, image: pixel } }));
    const open = await context.newPage();
    await open.goto(base + '/');
    await open.waitForTimeout(800);
    assert.equal(await open.evaluate(() => document.getElementById('browser-panel').open), false);
    state = { ...state, presentation: { requestId: 'r1', id: 'b1', reason: '見てください' } };
    await open.waitForFunction(() => document.getElementById('browser-panel').open, null, { timeout: 6000 });
    const later = await context.newPage();
    await later.goto(base + '/');
    await later.waitForTimeout(2500);
    assert.equal(await later.evaluate(() => document.getElementById('browser-panel').open), false);
  } finally {
    await browser?.close();
    server.close();
  }
});
