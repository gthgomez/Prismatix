import { test, expect } from '@playwright/test';

for (const width of [390, 1280]) {
  test('public chat runs locally at ' + width, async ({ page }) => {
    const remote: string[] = [];
    await page.route('**/*', route => {
      const request = route.request();
      if (request.method() !== 'GET' || /\/(functions|rest|storage|auth)\/v1\//.test(request.url())) {
        remote.push(request.url());
        return route.abort();
      }
      return route.continue();
    });
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/demo');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await expect(page.getByText(/Scripted demo/)).toBeVisible();
    expect(await page.locator('main').evaluate(el => el.clientWidth)).toBeGreaterThan(width - 20);
    await button('Build an app').click();
    await page.getByRole('textbox').press('Enter');
    await expect(page.locator('pre')).toContainText('def low_point');
    await button('New chat').click();
    await button('Compare ideas').click();
    await button('Send message').click();
    await expect(page.locator('.comparison-column')).toHaveCount(2);
    await button('New chat').click();
    await button('Debate').click();
    await button('Send message').click();
    await expect(page.getByText('Synthesis', { exact: true })).toBeVisible();
    await page.getByRole('textbox').fill('A freeform question');
    await button('Send message').click();
    await expect(page.getByText(/This is a scripted preview/)).toBeVisible();
    expect(remote).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}
