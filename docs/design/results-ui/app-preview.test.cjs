const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const { handle } = require('./app-preview-fixture.cjs');
test('Expo comparison: pose toggle, phase details, enlargement and responsive layout', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('http://127.0.0.1:8799/**', async route => {
      const result = await handle(new URL(route.request().url()).pathname);
      await route.fulfill({ status: result ? 200 : 404, headers: { 'Access-Control-Allow-Origin': '*' }, ...result });
    });
    await page.goto('http://localhost:8091/session?skill=tennis-forehand&justSubmittedAttemptId=comparison-preview');
    const hero = page.getByTestId('first-screen').first();
    await hero.getByText('Reach through the ball', { exact: true }).waitFor({ timeout: 90000 });
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="pose-focus-ring"]').length === 2);
    const toggle = hero.getByRole('switch', { name: 'Show pose' });
    await toggle.click();
    assert.equal(await hero.getByTestId('pose-overlay').count(), 0);
    await toggle.click();
    assert.equal(await hero.getByTestId('pose-overlay').count(), 2);
    await page.screenshot({ path: path.join(__dirname, 'app-phone.png'), fullPage: true });
    await hero.getByRole('button', { name: 'Enlarge your image' }).click();
    assert.equal(await hero.getByTestId('pose-overlay').count(), 1);
    await page.screenshot({ path: path.join(__dirname, 'app-enlarged.png'), fullPage: true });
    await hero.getByRole('button', { name: 'Back to comparison', exact: true }).last().click();
    await page.getByRole('button', { name: 'Explore breakdown' }).first().click();
    await hero.getByRole('button', { name: /^Ready,/ }).click();
    assert.equal(await hero.getByTestId('pose-focus-ring').count(), 0);
    await page.getByText('Keep your base steady.', { exact: true }).first().waitFor();
    for (const width of [320, 768, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(200);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await page.screenshot({ path: path.join(__dirname, 'app-' + width + '.png'), fullPage: true });
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
