const { test, expect } = require('@playwright/test');

const PASSCODE = 'localdash-ci-browser-test-2026';
const pages = ['Websites', 'Create Website', 'Build Queue', 'QA Center', 'Blueprints', 'Cost Analytics', 'Settings'];

test('owner login and navigation work on desktop and mobile', async ({ page }, info) => {
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Unlock Website Factory' })).toBeVisible();

  await page.getByLabel('Master Passcode').fill(PASSCODE);
  await page.getByRole('button', { name: 'Unlock Workspace' }).click();
  await expect(page.getByRole('heading', { name: 'Portfolio Operations' })).toBeVisible();

  const isMobile = info.project.name.startsWith('mobile');
  await page.screenshot({ path: info.outputPath('overview.png'), fullPage: true });

  for (const name of pages) {
    if (isMobile) {
      await page.getByRole('button', { name: 'Open menu' }).click();
    }
    await page.getByRole('navigation').getByRole('button', { name: new RegExp(`^${name}`) }).click();
    await expect(page.locator('header h2')).toHaveText(name);
  }

  await page.getByRole('button', { name: 'Toggle light and dark theme' }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.screenshot({ path: info.outputPath('settings-dark.png'), fullPage: true });

  await page.getByRole('button', { name: 'New Website' }).click();
  await expect(page.locator('header h2')).toHaveText('Create Website');

  const templates = page.getByRole('region', { name: 'Visual Template' });
  await expect(templates).toBeVisible();
  await expect(templates.getByText('24 curated presets')).toBeVisible();
  await templates.getByRole('button', { name: /Modern Fintech/ }).click();
  await expect(templates.getByText('Modern Fintech / Signature')).toBeVisible();
  await templates.getByRole('button', { name: '3', exact: true }).click();
  await expect(templates.getByText('Modern Fintech / Centered')).toBeVisible();
  await templates.getByRole('button', { name: /Auto Diversity/ }).click();
  await expect(templates.getByRole('button', { name: /Auto Diversity/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(templates.getByText('Mobile schematic')).toBeVisible();

  const width = await page.evaluate(() => ({
    doc: document.documentElement.scrollWidth,
    window: window.innerWidth,
  }));
  expect(width.doc, `document must not overflow viewport: ${JSON.stringify(width)}`).toBeLessThanOrEqual(width.window + 2);
  expect(pageErrors).toEqual([]);
});
