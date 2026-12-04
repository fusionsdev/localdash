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

test('plans, approves and reports a persistent demo campaign', async ({ page }, info) => {
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  const mobile = info.project.name.startsWith('mobile');
  const prefix = `browser-${mobile ? 'mobile' : 'desktop'}-${Date.now()}`;
  const name = mobile ? 'Mobile batch verification' : 'Desktop batch verification';
  const csv = ['brand_name,domain,areas,cloudflare_account', ...Array.from({ length: 3 }, (_, index) =>
    `Batch Demo ${index + 1},${prefix}-${index}.example,California;Alaska;Wyoming;Arizona;Alabama;Colorado;Connecticut;District of Columbia;Delaware;Florida,LocalSEO`)].join('\n');

  await page.goto('/');
  await page.getByLabel('Master Passcode').fill(PASSCODE);
  await page.getByRole('button', { name: 'Unlock Workspace' }).click();

  async function openStudio() {
    if (mobile) await page.getByRole('button', { name: 'Open menu' }).click();
    await page.getByRole('navigation').getByRole('button', { name: 'Batch Campaign Studio' }).click();
  }

  await openStudio();
  await page.getByLabel('Campaign name').fill(name);
  await page.getByLabel('Campaign budget cap (USD)').fill('40');
  await page.getByLabel('Parallel workers').selectOption('1');
  if (mobile) {
    await page.getByLabel('Upload CSV').setInputFiles({ name: 'batch.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  } else {
    await page.getByLabel('Website CSV').fill(csv);
  }
  await page.getByRole('button', { name: 'Run campaign dry-run' }).click();
  const report = page.getByRole('region', { name: 'Campaign report' });
  const results = page.getByRole('region', { name: 'Website plan and results' });
  await expect(report.getByText('Awaiting approval', { exact: false })).toBeVisible();
  await expect(results.getByText('Dry-run ready')).toHaveCount(3);
  await expect(report.getByRole('button', { name: 'Approve demo batch' })).toBeDisabled();
  await page.screenshot({ path: info.outputPath('campaign-plan.png'), fullPage: true });

  await report.getByRole('checkbox').check();
  await report.getByRole('button', { name: 'Approve demo batch' }).click();
  await report.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(report.getByText('Paused · 1 worker')).toBeVisible();

  await page.reload();
  await openStudio();
  await page.getByRole('button', { name: new RegExp(name) }).first().click();
  await expect(report.getByText('Paused · 1 worker')).toBeVisible();
  await report.getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(report.getByText('Completed · 1 worker')).toBeVisible({ timeout: 20_000 });
  await expect(results.getByText('Simulated QA', { exact: false })).toHaveCount(3);
  await expect(report.getByText('$0.00')).toBeVisible();
  await page.screenshot({ path: info.outputPath('campaign-report.png'), fullPage: true });

  const downloaded = page.waitForEvent('download');
  await report.getByRole('button', { name: 'Download report' }).click();
  const download = await downloaded;
  const fs = require('node:fs/promises');
  const exported = JSON.parse(await fs.readFile(await download.path(), 'utf8'));
  expect(exported).toMatchObject({ name, status: 'completed', mode: 'demo', providerCostUsd: 0 });
  expect(exported.sites.map(site => site.status)).toEqual(['completed', 'completed', 'completed']);
  await download.saveAs(info.outputPath('campaign-report.json'));
  const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2);
  expect(fits).toBe(true);
  expect(pageErrors).toEqual([]);
});

test('requires a second approval to publish selected provider drafts', async ({ page }, info) => {
  const mobile = info.project.name.startsWith('mobile');
  const tag = `${mobile ? 'mobile' : 'desktop'}-${Date.now()}`;
  const first = `draft-first-${tag}.example`;
  const second = `draft-second-${tag}.example`;
  const csv = `brand_name,domain,city,state\nFirst fixture,${first},Mesa,AZ\nSecond fixture,${second},Tempe,AZ`;

  await page.goto('/');
  await page.getByLabel('Master Passcode').fill(PASSCODE);
  await page.getByRole('button', { name: 'Unlock Workspace' }).click();
  if (mobile) await page.getByRole('button', { name: 'Open menu' }).click();
  await page.getByRole('navigation').getByRole('button', { name: 'Batch Campaign Studio' }).click();
  await page.getByLabel('Execution mode').selectOption('mock');
  await page.getByLabel('Campaign name').fill(`Mock release ${tag}`);
  await page.getByLabel('Website CSV').fill(csv);
  await page.getByRole('button', { name: 'Run campaign dry-run' }).click();

  const report = page.getByRole('region', { name: 'Campaign report' });
  const draftApproval = report.getByRole('button', { name: 'Approve draft creation' });
  await expect(draftApproval).toBeDisabled();
  await expect(page.getByRole('region', { name: 'Publish approval' })).toHaveCount(0);
  await report.getByRole('checkbox').check();
  await draftApproval.click();

  const results = page.getByRole('region', { name: 'Website plan and results' });
  await expect(results.getByText('Draft confirmed', { exact: true })).toHaveCount(2);
  await expect(results.getByText('Awaiting publish approval', { exact: true })).toHaveCount(2);
  const publish = page.getByRole('region', { name: 'Publish approval' });
  await expect(publish.getByRole('button', { name: /Review publish selection/ })).toBeDisabled();
  await results.getByLabel(`Select ${first} for publish`).check();
  await publish.getByRole('button', { name: 'Review publish selection (1)' }).click();
  await expect(publish.getByText(first, { exact: true })).toBeVisible();
  await expect(publish.getByText(second, { exact: true })).toHaveCount(0);
  const confirm = publish.getByRole('button', { name: 'Confirm mock publish' });
  await expect(confirm).toBeDisabled();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: info.outputPath('mock-publish-approval.png'), fullPage: true });

  await publish.getByRole('checkbox').check();
  await confirm.click();
  await expect(results.getByText(`Mock destination · https://${first}/`, { exact: true })).toBeVisible({ timeout: 15000 });
  await expect(results.getByLabel(`Select ${second} for publish`)).toBeEnabled();
  await expect(results.getByText('Awaiting publish approval', { exact: true })).toHaveCount(1);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: info.outputPath('mock-publish-report.png'), fullPage: true });
});
