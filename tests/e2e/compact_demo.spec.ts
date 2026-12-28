import { expect, test, type Page } from '@playwright/test';

async function openLocalDemo(page: Page, baseURL: string | undefined) {
  if (!baseURL || new URL(baseURL).hostname !== '127.0.0.1') throw new Error('Requires a local preview');
  const unexpected: string[] = [];
  await page.route('**/*', (route) => {
    const { origin, hostname, pathname } = new URL(route.request().url());
    if (origin === baseURL && !/^\/(functions|auth|rest)\//.test(pathname)) return route.continue();
    if (!['fonts.googleapis.com', 'fonts.gstatic.com'].includes(hostname)) unexpected.push(hostname);
    return route.abort();
  });
  await page.goto('/about');
  return unexpected;
}

test('synthetic costs and all three examples are discoverable at narrow widths', async ({ page, baseURL }) => {
  const unexpected = await openLocalDemo(page, baseURL);
  const cost = page.getByText(/synthetic costs/i).and(page.locator('.topbar-status-text'));
  await expect(cost).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => true));
  for (const width of [320, 360, 375, 640, 641, 768, 1280]) {
    await page.setViewportSize({ width, height: 740 });
    const geometry = await cost.evaluate((label) => ({
      hiddenWidth: label.scrollWidth - label.clientWidth,
      hiddenHeight: label.scrollHeight - label.clientHeight,
      left: label.getBoundingClientRect().left,
      right: label.getBoundingClientRect().right,
    }));
    expect(geometry.hiddenWidth, 'cost disclosure at ' + width).toBeLessThanOrEqual(1);
    expect(geometry.hiddenHeight).toBeLessThanOrEqual(1);
    expect(geometry.left).toBeGreaterThanOrEqual(0);
    expect(geometry.right).toBeLessThanOrEqual(width);
  }
  await page.setViewportSize({ width: 320, height: 568 });
  const next = page.getByRole('button', { name: 'Next scenario' });
  const tabs = page.getByRole('tab');
  await page.getByRole('tablist').evaluate((list) => list.scrollIntoView({ block: 'center' }));
  for (const i of [0, 1, 2, 0]) {
    await expect(page.getByText('Scenario ' + (i + 1) + ' of 3')).toBeVisible();
    await expect(tabs.nth(i)).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', (await tabs.nth(i).getAttribute('id'))!);
    await expect(tabs.nth(i)).toBeInViewport({ ratio: 0.99 });
    await next.click();
  }
  await page.getByRole('button', { name: 'Previous scenario' }).click();
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
  expect(unexpected).toEqual([]);
});

// At 200% text size the document can still report its original width while
// overflow: clip hides words. Check text ranges within each card as well.
test('public headings, features and routing diagram reflow without losing text', async ({ page, baseURL }) => {
  const unexpected = await openLocalDemo(page, baseURL);
  const title = page.locator('#resume-demo-title');
  await expect(title).toBeVisible();
  await expect(page.locator('.feature-subcard')).toHaveCount(6);
  await expect(page.locator('.pipeline-node')).toHaveCount(5);
  await page.evaluate(() => document.fonts.ready.then(() => true));
  const titleSizes = new Map<number, number>();
  for (const scale of [1, 2]) {
    await page.evaluate(s => { document.documentElement.style.fontSize = (s * 100) + '%'; }, scale);
    for (const width of [320, 349, 350, 640, 768, 769, 900, 901, 1080, 1081, 1280]) {
      await page.setViewportSize({ width, height: 568 });
      const measure = await page.evaluate(() => {
        const problems: string[] = [];
        const elements = document.querySelectorAll(
          '.resume-demo-nav a, .resume-demo-button, .resume-demo-hero h1, .bento-card h2, .feature-subcard, .pipeline-node, .topbar-status-text',
        );
        for (const element of elements) {
          const box = element.getBoundingClientRect();
          const parent = element.closest('.bento-card, .resume-demo-nav, .resume-demo-hero')!.getBoundingClientRect();
          const left = Math.max(0, box.left, parent.left);
          const right = Math.min(innerWidth, box.right, parent.right);
          const range = document.createRange();
          range.selectNodeContents(element);
          if (!box.width || !box.height || box.left < left - 1 || box.right > right + 1 ||
              [...range.getClientRects()].some(rect => rect.left < left - 1 || rect.right > right + 1)) {
            problems.push(element.id || element.className || element.tagName);
          }
        }
        const titleSize = parseFloat(getComputedStyle(document.querySelector('#resume-demo-title')!).fontSize);
        return { problems, contentWidth: document.documentElement.scrollWidth, titleSize };
      });
      expect.soft(measure.contentWidth, width + ' at ' + scale + 'x').toBe(width);
      if (scale === 1) titleSizes.set(width, measure.titleSize);
      else expect.soft(measure.titleSize, width + ' title at double text size').toBeCloseTo(titleSizes.get(width)! * 2, 1);
      expect.soft(measure.problems, width + ' at ' + scale + 'x').toEqual([]);
    }
  }
  expect(unexpected).toEqual([]);
});

test('demo comparison scrolls by keyboard and each cell fits at double text size', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const unexpected = await openLocalDemo(page, baseURL);
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  const tabs = page.getByRole('tab');
  await tabs.first().press('ArrowRight');
  await expect(tabs.nth(1)).toBeFocused();
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  const table = page.getByRole('region', { name: 'Scrollable table' });
  await expect(table.getByRole('columnheader')).toHaveCount(3);
  await expect(table.getByRole('cell')).toHaveCount(12);
  await table.press('ArrowRight');
  await expect.poll(() => table.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
  const fit = await table.evaluate(element => {
    const misses: number[] = [];
    element.querySelectorAll('th,td').forEach((cell, i) => {
      cell.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'instant' });
      const bounds = element.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(cell);
      if ([...range.getClientRects()].some(rect => rect.left < bounds.left - 1 || rect.right > bounds.right + 1)) {
        misses.push(i);
      }
    });
    return { misses, documentWidth: document.documentElement.scrollWidth, pageScroll: window.scrollX };
  });
  expect(fit).toEqual({ misses: [], documentWidth: 320, pageScroll: 0 });
  expect(unexpected).toEqual([]);
});
