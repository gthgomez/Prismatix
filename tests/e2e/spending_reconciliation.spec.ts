import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { MOCK_USER, signInAsMockUser } from './fixtures/mockAuth';
import { isolatedChat } from './fixtures/isolatedChat';

test.use({ serviceWorkers: 'block' });

test('overview reconciles qualified totals and memory, history preserves small receipts, CSV exports the selected UTC scope', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const { requests, checkIsolation } = await isolatedChat(page, baseURL);
  const date = new Date().toISOString().slice(0, 10);
  // One additional microdollar for settled memory, absent from the chat CSV.
  const bucket = { settled: 0.100002, pending: 0.020002, estimatedLegacy: 0.003003 };
  const all = { ...bucket, settled: 0.110003 };
  const stats = {
    today: 0.123007, thisWeek: 0.123007, thisMonth: 0.123007, allTime: 0.133008,
    lastMessageCost: 0.003003, messageCount: 4,
    qualified: { today: bucket, thisWeek: bucket, thisMonth: bucket, allTime: all },
  };
  await page.route('**/functions/v1/spend_stats*', route => route.fulfill({ json: stats }));
  const model = 'prior-model/long-version-identifier-without-breaks-2021';
  await page.addInitScript(({ userId, date, model }) => {
    localStorage.setItem('prismatix_finance_v1.' + userId, JSON.stringify({
      cachedAt: new Date(Date.now() - 3600_000 * 5).toISOString(),
      history: [{ model, cost: 0.000451, date, costStatus: 'settled' }], totals: { week: 0.000451, month: 0.000451 },
    }));
  }, { userId: MOCK_USER.id, date, model });

  const csvQueries: URLSearchParams[] = [];
  const costs = [
    { id: 'r1', cost_status: 'settled', total_cost: 0.100001 },
    { id: 'r2', cost_status: 'pending', total_cost: 0.020002 },
    { id: 'r3', cost_status: 'estimated_legacy', total_cost: 0.003003 },
  ].map(row => ({ ...row, provider: 'openai', model: 'chat-ledger-only', created_at: date + 'T00:00:00Z', breakdown_source: 'unavailable' }));
  await page.route('**/rest/v1/cost_logs*', route => {
    const params = new URL(route.request().url()).searchParams;
    if (!params.has('created_at')) return route.fulfill({ json: [] });
    csvQueries.push(params);
    const complete = csvQueries.length > 1;
    return route.fulfill({
      json: costs,
      headers: complete ? { 'Access-Control-Expose-Headers': 'Content-Range', 'Content-Range': '0-2/3' } : {},
    });
  });
  await signInAsMockUser(page, { verifyConfiguredProviders: false });
  await expect(page.locator('.spend-pill-label')).toHaveText('Today · USD');
  await expect(page.locator('.spend-pill-label')).toBeInViewport();
  await page.getByRole('button', { name: /Spend today \(UTC\) .* USD/ }).click();
  const panel = page.getByRole('complementary', { name: 'Spend analytics' });
  const today = panel.locator('.spend-card').first();
  await expect(today).toBeInViewport({ ratio: 1 });
  await expect(today.locator('.spend-value')).toHaveText('$0.123007');
  await expect(today.locator('.spend-card-breakdown b')).toHaveText(['$0.100002', '$0.020002', '$0.003003']);
  await expect(panel.locator('.spend-card').last().locator('.spend-value')).toHaveText('$0.133008');
  await expect(panel).toContainText('Totals include settled memory');
  await panel.getByRole('button', { name: 'Breakdown' }).click();
  await expect(panel).toContainText('Local chat receipts');
  await expect(panel).toContainText('Updated 5 h ago');
  await expect(panel).toContainText('incomplete or stale');
  await expect(panel.locator('.spend-groups')).toContainText('Historical model');
  await expect(panel.locator('.spend-groups')).toContainText(model);
  await expect(panel.locator('.spend-groups')).toContainText('Settled $0.000451');
  expect(await panel.evaluate(root => root.scrollWidth <= root.clientWidth)).toBe(true);
  await panel.getByLabel('Filter date range').selectOption('today');
  await expect(panel.locator('.spend-export-note')).toContainText(`server chat records since ${date} UTC`);
  const exportButton = panel.getByRole('button', { name: 'Export Spend CSV' });
  let downloads = 0;
  page.on('download', () => { downloads++; });
  await exportButton.click();
  await expect(panel.getByRole('alert')).toContainText('Complete server cost records could not be loaded');
  expect(downloads).toBe(0);
  const downloaded = page.waitForEvent('download');
  await exportButton.click();
  const csv = await readFile(await (await downloaded).path(), 'utf8');
  expect(csvQueries).toHaveLength(2);
  for (const params of csvQueries) {
    expect(params.get('user_id')).toEqual('eq.' + MOCK_USER.id);
    expect(params.get('created_at')).toBe(`gte.${date}T00:00:00.000Z`);
  }
  expect(csv).not.toContain(model);
  const lines = csv.trim().split('\n').slice(1).map(row => row.split(','));
  expect(lines.map(row => row[4])).toEqual(['settled', 'pending', 'estimated_legacy']);
  expect(lines.reduce((total, row) => total + Math.round(Number(row[8]) * 1e6), 0)).toBe(123006);
  expect(requests).toHaveLength(0);
  checkIsolation();
});

test('a reached daily cap and an unavailable total both preserve the draft without dispatch', async ({ page, baseURL }) => {
  const { requests, checkIsolation } = await isolatedChat(page, baseURL);
  let billing: 'at-cap' | 'missing' | 'under-cap' = 'at-cap';
  await page.route('**/functions/v1/spend_stats*', route => {
    if (billing === 'missing') return route.fulfill({ status: 503, json: {} });
    const total = billing === 'at-cap' ? 2 : 0;
    return route.fulfill({ json: { today: total, thisWeek: total, thisMonth: total, allTime: total, lastMessageCost: total, messageCount: 1 } });
  });
  await signInAsMockUser(page);
  const composer = page.getByRole('textbox', { name: 'Message Prismatix' });
  const prompt = 'Check the budget before this send';
  await composer.fill(prompt);
  await composer.press('Enter');
  await expect(page.getByText(/Daily budget exceeded/).first()).toBeVisible();
  await expect(composer).toHaveValue(prompt);
  expect(requests).toHaveLength(0);
  billing = 'missing';
  await composer.press('Enter');
  await expect(page.getByText(/Daily budget check did not finish/).first()).toBeVisible();
  await expect(composer).toHaveValue(prompt);
  expect(requests).toHaveLength(0);
  billing = 'under-cap';
  await composer.press('Enter');
  await expect(page.getByText('Hello from verified Prismatix test environment!')).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(requests[0]?.query).toBe(prompt);
  checkIsolation();
});
