import { expect, test, type Page } from '@playwright/test';
import { setupAuthenticatedMock, signInAsMockUser, selectMockCompareRoutes } from './fixtures/mockAuth';

async function start(page: Page) {
  await setupAuthenticatedMock(page, { conversations: [], messages: [] });
  const calls: { query: string }[] = [];
  await page.route('**/functions/v1/router*', async route => {
    calls.push(route.request().postDataJSON());
    await route.fallback();
  });
  await signInAsMockUser(page);
  const draft = page.getByRole('textbox', { name: 'Message Prismatix' });
  const send = page.locator('.send-button');
  await draft.fill('Check this for me');
  await expect(send).toBeEnabled();
  return { calls, draft, send };
}

test('failed spend check lets the user retry deliberately without changing the draft', async ({ page }) => {
  const { calls, draft, send } = await start(page);
  let blocked = true;
  await page.route('**/functions/v1/spend_stats*', route => blocked
    ? route.fulfill({ status: 503, json: { error: 'temporary' } }) : route.fallback());
  await send.click();
  await expect(page.locator('.send-validation-error')).toContainText(/budget check did not finish/i);
  await expect(draft).toHaveValue('Check this for me');
  expect(calls).toHaveLength(0);
  blocked = false;
  await expect(send).toBeEnabled();
  await send.click();
  await expect(page.locator('.message-assistant').last()).toContainText('Hello from verified');
  expect(calls).toHaveLength(1);
});

test('a failed image upload stops dispatch and leaves text and all files recoverable', async ({ page }) => {
  const { calls, draft, send } = await start(page);
  let uploads = 0;
  await page.route('**/storage/v1/object/**', route => {
    uploads++;
    return route.fulfill({ status: 403, json: { message: 'Fixture upload rejected' } });
  });
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFAAH/VscvDQAAAABJRU5ErkJggg==';
  await page.locator('input.file-input-hidden').setInputFiles([
    { name: 'sample.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') },
    { name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('ordinary file contents') },
  ]);
  await expect(page.locator('.draft-remove-btn')).toHaveCount(2);
  await send.click();
  await expect(page.locator('.draft-recovery-bar')).toContainText(/upload.*not sent/i);
  await expect(draft).toHaveValue('Check this for me');
  await expect(page.locator('.draft-remove-btn')).toHaveCount(2);
  expect(uploads).toBe(1);
  expect(calls).toHaveLength(0);
  await page.locator('.draft-remove-btn').first().click();
  await send.click();
  await expect(page.locator('.message-assistant').last()).toContainText('Hello from verified');
  expect(calls.map(call => call.query)).toEqual(['Check this for me\n\n--- File: note.txt ---\nordinary file contents']);
});

test('before sending, text attachment size changes the quote and Compare names both charges', async ({ page }) => {
  const { calls } = await start(page);
  const routing = page.getByRole('button', { name: 'Routing details', exact: true });
  const quote = page.locator('.arctic-route-field').filter({ hasText: 'Estimated cost' }).locator('p');
  await routing.click();
  const amount = async () => Number((await quote.innerText()).match(/\$([0-9.]+)/)?.[1]);
  const before = await amount();
  await page.getByRole('button', { name: 'Close routing details' }).click();
  await page.locator('input.file-input-hidden').setInputFiles({
    name: 'description.txt', mimeType: 'text/plain', buffer: Buffer.alloc(4000, 'A'),
  });
  await expect(page.locator('.draft-remove-btn')).toHaveCount(1);
  await routing.click();
  const withFile = await amount();
  expect(withFile).toBeGreaterThan(before);
  await page.getByRole('button', { name: 'Close routing details' }).click();
  await page.locator('.arctic-mode-button').filter({ hasText: 'Compare' }).click();
  await selectMockCompareRoutes(page);
  const note = page.locator('.compact-composer .workflow-cost-notice');
  await expect(note).toContainText(/two requests/i);
  await expect(note).toContainText(/combined/i);
  expect(Number((await note.innerText()).match(/\$([0-9.]+)/)?.[1])).toBeCloseTo(withFile * 2, 3);
  expect(calls).toHaveLength(0);
});
