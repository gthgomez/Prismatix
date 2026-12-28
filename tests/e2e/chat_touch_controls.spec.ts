import { expect, test } from '@playwright/test';
import { isolatedChat } from './fixtures/isolatedChat';
import { signInAsMockUser } from './fixtures/mockAuth';

test.use({ viewport: { width: 320, height: 568 }, hasTouch: true });

for (const size of [100, 200]) {
  test(`two taps on Send preserve one response at ${size}% text size`, async ({ page, baseURL }) => {
    const { requests, checkIsolation } = await isolatedChat(page, baseURL);
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/functions/v1/router*', async route => {
      await held;
      return route.fallback();
    });
    await signInAsMockUser(page);
    await page.evaluate(percent => { document.documentElement.style.fontSize = percent + '%'; }, size);
    const draft = page.getByRole('textbox', { name: 'Message Prismatix' });
    await draft.fill('One response');
    const send = page.locator('.send-button');
    await expect(send).toBeEnabled();
    const point = await send.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    const stop = page.getByRole('button', { name: 'Stop generating' });
    try {
      await page.touchscreen.tap(point.x, point.y);
      await expect(stop).toBeEnabled();
      const position = await stop.evaluate((el, tap) => {
        const rect = el.getBoundingClientRect();
        const row = el.closest('.input-row')!;
        return {
          coversSend: el.contains(document.elementFromPoint(tap.x, tap.y)),
          reachable: el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)),
          bounded: rect.x >= 0 && rect.right <= innerWidth && row.scrollWidth <= row.clientWidth + 1,
        };
      }, point);
      expect(position).toEqual({ coversSend: false, reachable: true, bounded: true });
      await page.touchscreen.tap(point.x, point.y);
      await expect(stop).toBeEnabled();
    } finally {
      release();
    }
    await expect(page.getByText('Hello from verified Prismatix test environment!')).toBeVisible();
    expect(requests.map(request => request.query)).toEqual(['One response']);
    checkIsolation();
  });
}

test('message cost and model controls are reachable after scrolling, including short landscape', async ({ page, baseURL }) => {
  const { requests, checkIsolation } = await isolatedChat(page, baseURL);
  await page.route('**/functions/v1/router*', route => {
    requests.push(route.request().postDataJSON());
    const model = 'gemini-3.8-flash';
    // A metadata event alone does not prove which model served the request.
    return route.fulfill({
      headers: {
        'Content-Type': 'text/event-stream', 'X-Router-Model': model,
        'Access-Control-Expose-Headers': 'X-Router-Model',
      },
      body: [
        { type: 'meta', model, cost: { finalUsd: 0.00032 } },
        { type: 'content_block_delta', delta: { text: 'Hello from verified test response' } },
      ].map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('') + 'data: [DONE]\n\n',
    });
  });
  await signInAsMockUser(page);
  const input = page.getByRole('textbox', { name: 'Message Prismatix' });
  await input.fill('Review this amount');
  await input.press('Enter');
  const answer = page.locator('.message-assistant').last();
  await expect(answer).toContainText('Hello from verified');
  await input.fill('Keep my next draft');
  const cost = answer.locator('.cost-badge-interactive');
  const model = answer.locator('.message-model-pill');
  await expect(model).toHaveCount(1);
  await expect(cost).toHaveCount(1);
  await expect(page.locator('.cost-estimator')).toBeHidden();
  for (const [width, height] of [[320, 568], [915, 412], [640, 480]] as const) {
    await page.setViewportSize({ width, height });
    for (const trigger of [cost, model]) {
      await trigger.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }));
      await expect.poll(() => trigger.evaluate(el => {
        const box = el.getBoundingClientRect();
        const owns = (u: number, v: number) =>
          el.contains(document.elementFromPoint(box.x + box.width * u, box.y + box.height * v));
        return {
          fits: box.width >= 44 && box.height >= 44 && box.left >= 0 && box.right <= innerWidth,
          reachable: owns(0.5, 0.5) && owns(0.5, 0.1) && owns(0.5, 0.9) && owns(0.1, 0.5) && owns(0.9, 0.5),
        };
      })).toEqual({ fits: true, reachable: true });
    }
    await cost.tap();
    const details = page.getByRole('dialog', { name: 'Cost and performance intelligence' });
    await expect(details).toBeVisible();
    await details.getByRole('button', { name: 'Close cost details' }).tap();
    await expect(details).toHaveCount(0);
    await expect(input).toHaveValue('Keep my next draft');
  }
  expect(requests).toHaveLength(1);
  checkIsolation();
});

test('large text leaves room to read a reply and type again with the receipt open', async ({ page, baseURL }) => {
  const { requests, checkIsolation } = await isolatedChat(page, baseURL);
  await signInAsMockUser(page);
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  const draft = page.getByRole('textbox', { name: 'Message Prismatix' });
  const lineFits = () => draft.evaluate(el => {
    const style = getComputedStyle(el);
    return el.clientHeight + 1 >= parseFloat(style.lineHeight) + parseFloat(style.paddingBlockStart)
      + parseFloat(style.paddingBlockEnd);
  });
  const send = page.locator('.send-button');
  const sendVisible = () => send.evaluate(el => {
    const r = el.getBoundingClientRect();
    return [0.12, 0.5, 0.88].every(y => el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height * y)));
  });
  await expect.poll(lineFits).toBe(true);
  await draft.fill('Reply once');
  await expect(send).toBeEnabled();
  await expect.poll(sendVisible).toBe(true);
  await send.tap();
  await expect(page.locator('.message-assistant').last()).toContainText('Hello from verified');
  const receipt = page.locator('.receipt-details summary').first();
  const recovery = page.locator('.response-recovery summary').first();
  await expect(receipt).toBeVisible();
  for (const [width, height] of [[320, 568], [740, 360], [568, 320], [320, 320]] as const) {
    await page.setViewportSize({ width, height });
    await draft.fill('Igjyp');
    await expect.poll(lineFits).toBe(true);
    await expect.poll(sendVisible).toBe(true);
    await recovery.focus();
    await expect.poll(() => recovery.evaluate(el => {
      const main = el.closest('main')!;
      const available = main.closest('.chat-container')!.clientHeight;
      const line = parseFloat(getComputedStyle(document.documentElement).fontSize) * 1.5;
      const r = main.getBoundingClientRect();
      const target = el.getBoundingClientRect();
      const y = (Math.max(r.top, target.top, 0) + Math.min(r.bottom, target.bottom, innerHeight)) / 2;
      return main.clientHeight + 1 >= Math.min(3 * line, available * 0.45)
        && el.contains(document.elementFromPoint(target.left + target.width / 2, y));
    })).toBe(true);
    await receipt.press('Enter');
    await expect(receipt.locator('..')).toHaveAttribute('open', '');
    await draft.fill('Preserve this draft\nand its next line');
    await expect.poll(sendVisible).toBe(true);
    await receipt.press('Enter');
    await expect(draft).toHaveValue('Preserve this draft\nand its next line');
  }
  expect(requests.map(request => request.query)).toEqual(['Reply once']);
  checkIsolation();
});
