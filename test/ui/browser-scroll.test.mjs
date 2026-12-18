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

    // The person holds it: several wheel steps become one scroll, in page pixels.
    state = { ...state, owner: 'user', version: 2 };
    await page.waitForFunction(() => document.getElementById('bp-toggle').textContent === 'Tatsutaに渡す');
    for (let i = 0; i < 3; i++) await wheel(100);
    await page.waitForTimeout(400);
    assert.equal(scrolls.length, 1);
    assert.ok(scrolls[0] > 0);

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
    assert.equal(scrolls.length, 2);
    assert.ok(scrolls[1] > 0);
  } finally {
    await browser?.close();
    server.close();
  }
});
