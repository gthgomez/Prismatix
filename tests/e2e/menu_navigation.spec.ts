import { expect, test } from '@playwright/test';
import { setupAuthenticatedMock, signInAsMockUser } from './fixtures/mockAuth';

test('one outside press dismisses the account menu without activating a send', async ({ page }) => {
  await setupAuthenticatedMock(page);
  await signInAsMockUser(page);
  let sends = 0;
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/functions/v1/router') sends++;
  });
  const composer = page.getByRole('textbox', { name: 'Message Prismatix' });
  await composer.fill('Do not send');
  const send = page.locator('.send-button');
  await expect(send).toBeEnabled();
  const account = page.getByRole('button', { name: 'Account menu' });
  await account.click();
  const menu = page.locator('.user-dropdown');
  await expect(menu).toBeVisible();
  const box = (await send.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(menu).toBeHidden();
  await expect(composer).toHaveValue('Do not send');
  await expect(account).toBeFocused();
  expect(sends).toBe(0);
  await send.click();
  await expect(page.locator('.message-assistant').last()).toContainText('Hello from verified');
  expect(sends).toBe(1);
});

test('Back dismisses floating history once and leaves the draft in place', async ({ page }) => {
  await setupAuthenticatedMock(page);
  await page.goto('/demo');
  await signInAsMockUser(page);
  const composer = page.getByRole('textbox', { name: 'Message Prismatix' });
  await composer.fill('Stay here');
  const toggle = page.getByRole('button', { name: 'Toggle conversations sidebar' });
  const drawer = page.getByRole('dialog', { name: 'Conversations' });
  await toggle.click();
  await expect(drawer).toBeVisible();
  await page.goBack();
  await expect(drawer).toBeHidden();
  await expect(composer).toHaveValue('Stay here');
  await expect(toggle).toBeFocused();
  await toggle.click();
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  await expect.poll(() => page.evaluate(() => !!history.state?.prismatixDrawer)).toBe(false);
  await page.goBack();
  await expect(page).toHaveURL(/\/demo$/);
});

test('keyboard shortcuts stay legible, scrollable and return focus to the menu', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await setupAuthenticatedMock(page);
  await signInAsMockUser(page);
  const account = page.getByRole('button', { name: 'Account menu' });
  await account.click();
  await page.locator('.user-dropdown').getByRole('button', { name: 'Keyboard shortcuts' }).press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Keyboard Shortcuts' });
  const close = dialog.getByRole('button', { name: 'Close keyboard shortcuts' });
  await expect(close).toBeFocused();
  const keys = dialog.locator('kbd');
  await expect(keys.first()).toBeVisible();
  expect(await keys.evaluateAll(elements => elements.every(k => {
    const range = document.createRange();
    range.selectNodeContents(k);
    return range.getClientRects().length === 1;
  }))).toBe(true);
  await page.keyboard.press('Tab');
  const list = dialog.getByRole('region', { name: 'Shortcut list' });
  await expect(list).toBeFocused();
  expect(await list.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await page.keyboard.press('End');
  await expect(dialog.getByText(/Recall previous prompt/)).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Shift+Tab');
  await expect(close).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(account).toBeFocused();
  await expect(dialog).toBeHidden();
});
