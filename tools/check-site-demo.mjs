// Run after npm run site:build. Exercise the hydrated demo without a server or live traffic.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { extname } from 'node:path';
import { launchBrowser } from '../src/core/worker/browser.ts';

const browser = await launchBrowser(undefined, ['--host-resolver-rules=MAP * ~NOTFOUND']);
try {
  const page = await browser.newPage();
  const types = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.html': 'text/html' };
  await page.setOfflineMode(true);
  await page.setRequestInterception(true);
  page.on('request', request => {
    const { origin, pathname } = new URL(request.url());
    if (origin !== 'https://site.invalid' || request.method() !== 'GET') return request.abort();
    const file = pathname === '/' ? '/index.html' : extname(pathname) ? pathname : pathname + '.html';
    if (!Object.hasOwn(types, extname(file))) return request.abort();
    return request.respond({ body: readFileSync('site/dist' + file), contentType: types[extname(file)] });
  });
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  page.setDefaultTimeout(5000);
  for (const width of [320, 390, 767, 768, 960, 1440]) {
    await page.setViewport({ width, height: 900, hasTouch: true });
    await page.goto('https://site.invalid/');
    await page.evaluate(() => document.fonts.ready);
    const height = await page.$eval('.wb-frame', el => el.clientHeight);
    await page.tap('.workbench [role=tab]:last-of-type');
    await page.waitForSelector('.wb-panel.is-on .wb-tab');
    for (const [index, text] of [[2, '@theme'], [1, 'export function Landing']]) {
      await page.tap('.wb-tab:nth-of-type(' + index + ')');
      const active = '.wb-source-file.is-on .code';
      await page.waitForFunction((s, t) => document.querySelector(s)?.textContent.includes(t), {}, active, text);
      assert(await page.$eval(active, el => el.checkVisibility() && el.clientWidth >= el.scrollWidth), width + 'px: ' + text);
      assert.equal(await page.$eval('.wb-frame', el => el.clientHeight), height);
      for (const selector of ['.wb-tabs', '.wb-grid-code'])
        assert(await page.$eval(selector, el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight), width + 'px: ' + selector);
    }
    assert.equal(await page.$eval('.wb-render-canvas', el => el.checkVisibility()), width >= 768);
    await Promise.all([page.waitForNavigation(), page.tap('a[href*="#try-a-broken-layout"]')]);
    await page.evaluate(() => document.fonts.ready);
    assert(await page.evaluate(() => document.querySelector(location.hash).getBoundingClientRect().top >=
      document.querySelector('.nav').getBoundingClientRect().bottom), width + 'px: guide heading');
    console.log(width, 'px passed');
  }
} finally {
  await browser.close();
}
