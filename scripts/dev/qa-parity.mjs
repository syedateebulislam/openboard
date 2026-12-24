import { PNG } from 'pngjs';
import { join } from 'node:path';
import assert from 'node:assert/strict';

export const viewport = { width: 1280, height: 900 };

export async function verifySales(page, mode) {
  const bars = page.locator('.recharts-bar-rectangle path');
  await bars.first().waitFor();
  assert.deepEqual(await page.locator('output').allTextContents(), ['2548', '4']);
  assert.equal(await bars.count(), 2);
  const capture = async (size) => {
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(400);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const file = process.env.OPENBOARD_QA_CAPTURE;
    if (file) await page.screenshot({ fullPage: true, path: join(file, mode + '-' + size + '.png') });
    for (const bar of await bars.all()) {
      const fill = await bar.evaluate((el) => getComputedStyle(el).fill);
      const rgb = fill.match(/\d+/g).slice(0, 3).map(Number);
      const image = PNG.sync.read(await bar.screenshot());
      let pixels = 0;
      for (let i = 0; i < image.data.length; i += 4)
        if (rgb.every((c, j) => image.data[i + j] === c)) pixels++;
      assert(pixels > 500);
      console.log(mode, size, fill, pixels, 'painted pixels');
    }
  };
  await capture('desktop');
  await page.locator('.icon-btn').click();
  await page.locator('html[data-theme=light]').waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await capture('mobile');
  await page.locator('.tabs-toggler').click();
  await page.locator('.tab-group-btn').filter({ hasText: 'Finance' }).click();
  await page.locator('#tab-sales').click();
  await page.locator('details summary').click();
  assert.deepEqual(await page.locator('.data-table td').allTextContents(), ['1998', '550']);
  await page.locator('select').selectOption({ label: 'Rides' });
  await page.getByRole('button', { name: 'Filter' }).click();
  await page.locator('output').filter({ hasText: '550' }).waitFor();
  assert.deepEqual(await page.locator('output').allTextContents(), ['550', '2']);
  console.log(mode, 'category filter and tab passed');
  await page.setViewportSize(viewport);
}
