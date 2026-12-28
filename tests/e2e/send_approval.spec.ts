import { expect, test, type Page } from '@playwright/test';
import { sampleTextContrast } from './fixtures/contrast';
import { isolatedChat } from './fixtures/isolatedChat';
import { MOCK_CHAT_ROUTES, signInAsMockUser } from './fixtures/mockAuth';

test.use({ serviceWorkers: 'block', reducedMotion: 'reduce', viewport: { width: 320, height: 568 } });

async function readable(page: Page, selectors: string[]) {
  for (const selector of selectors) await expect(page.locator(selector)).toBeVisible();
  for (const { selector, ratio } of await sampleTextContrast(page, selectors)) {
    expect.soft(ratio, selector).toBeGreaterThanOrEqual(4.5);
  }
}

for (const theme of ['light', 'dark']) {
  test(`the approval and expired price recovery are readable in ${theme} mode`, async ({ page, baseURL }) => {
    const model = MOCK_CHAT_ROUTES[0]!;
    const tariff = {
      ...model.tariff, inputPerMillion: 0, outputPerMillion: 0, requestUsd: 0.61,
      expiresAt: new Date(Date.now() + 120_000).toISOString(),
    };
    const { requests, checkIsolation } = await isolatedChat(page, baseURL, [{ ...model, tariff }]);
    await page.route('**/functions/v1/spend_stats*', route => route.fulfill({
      json: { today: 0.22, thisWeek: 0.22, thisMonth: 0.22, allTime: 0.22, lastMessageCost: 0.22, messageCount: 1 },
    }));
    await page.addInitScript(value => localStorage.setItem('prismatix-theme', value), theme);
    await signInAsMockUser(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await page.clock.install();
    const draft = page.getByRole('textbox', { name: 'Message Prismatix' });
    const text = 'Keep this draft if the current price expires';
    await draft.fill(text);
    await draft.press('Enter');
    const guard = page.getByRole('dialog', { name: 'High-Cost Message Warning' });
    const cancel = guard.getByRole('button', { name: 'Cancel' });
    await expect(cancel).toBeFocused();
    await expect(guard).toContainText('$0.6100');
    await expect(guard).toContainText('$0.8300 / $2.00');
    await readable(page, [
      '#budget-guard-title', '.budget-guard-modal p:first-of-type', '.budget-guard-modal strong',
      '.budget-guard-modal p:last-of-type', '.budget-guard-btn-cancel', '.budget-guard-btn-confirm',
    ]);
    await expect.soft(guard).toHaveAccessibleDescription(/\$0\.6100.*\$0\.8300.*\$2\.00/);
    expect(requests).toHaveLength(0);
    await page.clock.fastForward(180_000);
    await guard.getByRole('button', { name: 'Send Anyway' }).press('Enter');
    await expect(guard).toHaveCount(0);
    await expect(page.locator('.send-validation-summary')).toContainText('Routing or pricing changed');
    await readable(page, ['.send-validation-summary', '.send-validation-provider-cta']);
    await expect(draft).toHaveValue(text);
    await expect(page.locator('.send-validation-provider-cta')).toBeInViewport({ ratio: 0.99 });
    expect(requests).toHaveLength(0);
    checkIsolation();
  });

  test(`an incomplete video request shows its reason and a usable way back in ${theme} mode`, async ({ page, baseURL }) => {
    const { requests, checkIsolation } = await isolatedChat(page, baseURL);
    await page.addInitScript(value => localStorage.setItem('prismatix-theme', value), theme);
    await signInAsMockUser(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const toggle = page.getByRole('button', { name: 'Routing details', exact: true });
    await toggle.click();
    const panel = page.getByRole('complementary', { name: 'Routing details' });
    await panel.getByText('Debate mode', { exact: true }).click();
    await panel.getByLabel('Debate profile').selectOption('video_ui');
    await panel.getByRole('button', { name: 'Close routing details' }).click();
    const draft = page.getByRole('textbox', { name: 'Message Prismatix' });
    await draft.fill('Review the video');
    await draft.press('Enter');
    await expect(page.locator('.send-validation-detail')).toContainText('requires at least one ready video');
    await readable(page, ['.send-validation-summary', '.send-validation-detail', '.send-validation-routing-cta']);
    await page.locator('.send-validation-routing-cta').click();
    await expect(panel).toBeVisible();
    await expect(draft).toHaveValue('Review the video');
    expect(requests).toHaveLength(0);
    checkIsolation();
  });
}
