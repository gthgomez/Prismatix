import { expect, test } from '@playwright/test';
import { sampleTextContrast } from './fixtures/contrast';

test('public demo describes provider routes and saved keys without unsupported security claims', async ({ page }) => {
  await page.goto('/about');
  const routing = page.locator('.feature-subcard').filter({ hasText: 'Dynamic Multi-Model Routing' });
  await expect(routing).toContainText('OpenRouter or enabled direct providers');
  const credentials = page.locator('.feature-subcard').filter({ hasText: 'Encrypted Provider Keys' });
  await expect(credentials).toContainText('sent from your browser when you connect them');
  await expect(page.getByText('100% Server-Side')).toHaveCount(0);
  await expect(page.getByText('Client Token Exposure')).toHaveCount(0);
  await expect(page.getByText('All architecture assertions verified against repository AST.')).toHaveCount(0);
  await expect(page.getByText(/synthetic.*no live billable queries/i)).toBeVisible();
});

// A mobile full-page screenshot at device resolution is expensive. Keep
// both viewports, the theme transition and every contrast check in each run.
for (const theme of ['light', 'dark'] as const) {
  test(`public demo text stays readable on its dark panels in the ${theme} theme`, async ({ page }, testInfo) => {
    await page.goto('/about');
    const skip = page.getByRole('button', { name: 'Show full response', exact: true });
    if (await skip.isEnabled()) await skip.click();

    // `.resume-demo-button` animates color/background over 150ms. Sampling while
    // that transition runs reads a blended intermediate color and produced a
    // false 2.42:1 failure on CI. Wait for the element's animations to finish
    // before every measurement instead of relying on machine timing.
    const settleTransitions = async () => {
      await page.evaluate(async () => {
        const element = document.querySelector('.resume-demo-button-primary');
        if (!element) return;
        await Promise.all(
          element.getAnimations({ subtree: true }).map((animation) => animation.finished.catch(() => undefined)),
        );
      });
    };

    const collectSamples = () => sampleTextContrast(page, [
      '.resume-demo-brand', '.resume-demo-nav-links a', '.resume-demo-button-primary', '.spec-label', '.spec-val',
      '.demo-badge-synthetic', '.demo-title', '.demo-subtitle', '.demo-tab.active',
      '.route-model-name', '.demo-route-meta', '.demo-message-sender', '.demo-message-content',
      '.code-block-lang', '.code-copy-btn', '.code-block-content',
      '.bento-card-arch h2', '.node-name', '.node-role', '.arch-desc',
      '.proof-text', '.feature-subcard h3', '.feature-subcard p',
      '.safety-paragraph', '.safety-item', '.safety-btn',
    ]);

    await page.evaluate((value) => document.documentElement.setAttribute('data-theme', value), theme === 'dark' ? 'light' : 'dark');
    await settleTransitions();
    await page.evaluate((value) => document.documentElement.setAttribute('data-theme', value), theme);
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.mouse.move(0, 0);
      await settleTransitions();
      // Resting state first: the previous version of this test only measured
      // the hovered color, so a low-contrast resting state could slip through.
      const resting = await collectSamples();
      await page.locator('.resume-demo-button-primary').hover();
      await settleTransitions();
      const hovered = await collectSamples();
      for (const { selector, ratio } of [...resting, ...hovered]) {
        expect(ratio, `${theme} ${width}px ${selector}`).toBeGreaterThanOrEqual(4.5);
      }
      await page.screenshot({ path: testInfo.outputPath(`public-demo-${theme}-${width}.png`), fullPage: true });
    }
  });
}

test('public demo code is readable and keyboard-scrollable on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/about');
  const skip = page.getByRole('button', { name: 'Show full response', exact: true });
  if (await skip.isEnabled()) await skip.click();
  const code = page.locator('.demo-formatted-output .code-block-pre');
  await expect(code).toHaveCount(1);
  await expect(code).toHaveAttribute('aria-label', /code block/i);
  await expect(code).toHaveCSS('overflow-x', 'auto');
  const dimensions = await code.evaluate((element) => ({ width: element.clientWidth, content: element.scrollWidth }));
  expect(dimensions.content).toBeGreaterThan(dimensions.width);
  await code.focus();
  await expect(code).toBeFocused();
  for (let i = 0; i < 8; i += 1) await page.keyboard.press('ArrowRight');
  await expect.poll(() => code.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
