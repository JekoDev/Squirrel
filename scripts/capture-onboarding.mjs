// Run after building apps/web. Use a fresh browser profile and an in-memory workspace.
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { buildServer } from '../apps/api/src/server.ts';

const { chromium } = createRequire(import.meta.url)(process.env.PW_LIB || 'playwright-core');
const executablePath = process.env.SQUIRREL_TEST_CHROME;
for (const key of Object.keys(process.env)) if (key.startsWith('SQUIRREL_')) delete process.env[key];
const output = resolve('.squirrel/onboarding');
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath, headless: true });
try {
  for (const lang of ['de', 'en']) await capture(lang);
} finally {
  await browser.close();
}

async function capture(lang) {
  const de = lang === 'de';
  const app = buildServer({ dbPath: ':memory:', webRoot: resolve('apps/web/dist'), logger: false,
    bootstrapToken: '', containerMode: false, mfaPolicy: 'optional', secureCookies: false });
  const desktop = { width: 1440, height: 960 };
  const mobile = { width: 390, height: 844 };
  const context = await browser.newContext({ locale: de ? 'de-DE' : 'en-US', viewport: desktop });
  try {
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    await page.addInitScript(locale => localStorage.setItem('squirrel.ui-locale.v1', locale), lang);
    async function shot(name) {
      await page.evaluate(() => document.fonts.ready.then(() => true));
      await page.waitForFunction(() => Array.from(document.images).every(i => i.complete && i.naturalWidth));
      assert.equal(await page.locator('input[type=password]').evaluateAll(inputs => inputs.some(i => i.value)), false);
      await page.evaluate(() => Promise.all(document.getAnimations()
        .filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime))
        .map(a => a.finished.catch(() => {}))));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name);
      await page.screenshot({ path: resolve(output, name + '.png'), animations: 'disabled', caret: 'hide' });
    }
    await page.goto(origin);
    const next = page.getByRole('button', { name: de ? 'Weiter' : 'Continue', exact: true });
    await next.waitFor();
    const advanced = page.locator('.setup-advanced');
    assert.ok(!await advanced.locator('input').isVisible());
    await advanced.locator('summary').click();
    assert.equal(await advanced.locator('input').inputValue(), 'demo-leafypaw');
    await advanced.locator('summary').click();
    await shot(de ? 'setup' : 'first-run');
    if (de) {
      await page.setViewportSize(mobile);
      await next.click();
      const samples = page.locator('.setup-samples input');
      await samples.waitFor();
      assert.ok(await samples.isChecked());
      await shot('setup-mobile');
      await page.setViewportSize(desktop);
    }
    const result = await context.request.post(origin + '/api/v1/auth/bootstrap', { data: {
      username: 'hazel', displayName: 'Hazel', password: randomBytes(24).toString('hex'), sampleData: true
    } });
    assert.ok(result.ok(), String(result.status()));
    await page.reload();
    await page.locator('.connection-connected').waitFor();
    await page.locator('.metric-value').filter({ hasText: /^123$/ }).first().waitFor();
    await shot(de ? 'dashboard' : 'overview');
    await page.setViewportSize(mobile);
    await page.locator('.menu-open').waitFor();
    await shot(de ? 'dashboard-mobile' : 'mobile-stock');
    if (de) {
      await page.locator('.menu-open').click();
      await page.locator('.mobile-menu[open]').waitFor();
      await shot('navigation-mobile');
      await context.clearCookies();
      await page.setViewportSize(desktop);
      await page.reload();
      await page.locator('.auth-forgot-link').waitFor();
      await shot('login');
    }
  } finally {
    await context.close();
    await app.close();
  }
}
