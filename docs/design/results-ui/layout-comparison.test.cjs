const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(require.resolve('playwright', { paths: [process.cwd()] }));
const fragment = fs.readFileSync(path.join(__dirname, 'layout-comparison.html'), 'utf8');
test('layouts, phase selection, disclosures, responsive fit, and runtime errors', async () => {
 const browser = await chromium.launch({ headless: true });
 try {
  const page = await browser.newPage({ viewport: { width: 760, height: 1100 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setContent('<html style="color-scheme:light"><body style="margin:12px">' + fragment + '</body></html>');
  assert.equal(await page.locator('.phone').count(), 2);
  const a = page.locator('[data-option="a"]');
  const b = page.locator('[data-option="b"]');
  assert.equal(await a.locator('.reference').isVisible(), false);
  assert.equal(await b.locator('.reference').isVisible(), true);
  await a.locator('.compare').click();
  assert.equal(await a.locator('.reference').isVisible(), true);
  await a.locator('.compare').click();
  for (const phase of ['Setup', 'Load', 'Finish', 'Contact']) {
   await a.getByRole('button', { name: phase, exact: true }).click();
   assert.equal(await b.getByRole('button', { name: phase, exact: true }).getAttribute('aria-pressed'), 'true');
   assert.match(await b.locator('.moment').innerText(), new RegExp(phase));
  }
  await a.locator('summary').click();
  assert.equal(await a.locator('.explanation').isVisible(), true);
  await a.locator('summary').click();
  assert.equal(await a.locator('.explanation').isVisible(), false);
  await a.locator('.primary').click();
  assert.equal(await a.locator('.capture-note').isVisible(), true);
  await a.locator('.primary').click();
  await page.screenshot({ path: path.join(__dirname, 'layout-comparison-preview.png'), fullPage: true });
  for (const width of [320, 390, 736]) {
   await page.setViewportSize({ width, height: 1100 });
   assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `overflow at ${width}`);
  }
  assert.deepEqual(errors, []);
 } finally { await browser.close(); }
});
