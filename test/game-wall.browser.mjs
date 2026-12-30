// Run after building. The offline game view must match the first server snapshot.
import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { GameEngine } from '../server/game-engine.mjs';

test('switching modes restores the 1080p mark, its position and the original materials', async t => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    channel: process.env.CHROMIUM_PATH ? undefined : 'chrome',
    args: ['--single-process', '--in-process-gpu', '--disable-gpu', '--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader'],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  await page.goto(new URL('../dist/game.html?manual&hold', import.meta.url).href);
  const { boss } = new GameEngine().snapshot();
  for (const game of [false, true, false, true]) {
    if (await page.isVisible('#arena') !== game) await page.keyboard.press('g');
    const pose = await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => {
      const px = v => Math.round(v / pxToWorld(1) * 10) / 10;
      resolve({
        radius: px(mark.scale.x),
        x: G.W / 2 + px(mark.position.x),
        y: G.H / 2 - px(mark.position.y),
        original: mark.material[0] === face && mark.material[1] === side,
      });
    })));
    assert.deepEqual(pose, { radius: game ? 275.4 : 367.2, x: game ? 960 : 652.8, y: 496.8, original: !game });
    if (game) assert.equal(pose.radius, boss.radius * 1080);
  }
  assert.deepEqual(errors, []);
});
