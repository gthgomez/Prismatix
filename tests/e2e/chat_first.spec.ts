import { expect, test, type Locator } from '@playwright/test';
import { setupAuthenticatedMock, signInAsMockUser } from './fixtures/mockAuth';

async function reachable(control: Locator) {
  await expect(control).toBeInViewport({ ratio: 1 });
  await expect.poll(() => control.evaluate(element => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return hit === element || element.contains(hit);
  })).toBe(true);
}

test('chat owns both sides of the desktop breakpoint and history only docks by choice', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 700 });
  await setupAuthenticatedMock(page);
  await signInAsMockUser(page);
  const drawer = page.locator('.conversation-sidebar');
  const toggle = page.locator('.sidebar-toggle-button');
  const chat = page.locator('.chat-container');
  const input = page.getByRole('textbox', { name: 'Message Prismatix' });
  await input.fill('Keep this draft');
  for (const width of [1200, 1201, 1366, 1440]) {
    await page.setViewportSize({ width, height: 700 });
    await expect(drawer).toBeHidden();
    await expect(page.locator('.arctic-routing-panel')).toBeHidden();
    await expect.poll(async () => (await chat.boundingBox())?.width).toBe(width);
    await reachable(toggle);
    await reachable(page.locator('.px-new'));
  }
  await page.keyboard.press('Control+Shift+s');
  await expect(drawer).toHaveCSS('width', '240px');
  expect((await chat.boundingBox())?.width).toBe(1440);
  await page.keyboard.press('Control+k');
  await expect(page.locator('.composer-model-popover')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  await page.keyboard.press('Control+Shift+s');
  await page.getByRole('button', { name: 'Pin history' }).click();
  await expect.poll(async () => (await chat.boundingBox())?.width).toBe(1200);
  await page.setViewportSize({ width: 769, height: 600 });
  await expect(drawer).toBeHidden();
  await expect(input).toHaveValue('Keep this draft');
  await page.keyboard.press('Control+Shift+f');
  await expect(page.locator('.search-modal-container')).toBeVisible();
  await page.keyboard.press('Control+Shift+s');
  await expect(drawer).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(page.locator('.search-modal-container')).toBeHidden();
});

test('small phones and landscape keep the draft, history and Send reachable', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
  await setupAuthenticatedMock(page);
  await signInAsMockUser(page);
  const toggle = page.locator('.sidebar-toggle-button');
  await toggle.click();
  const drawer = page.getByRole('dialog', { name: 'Conversations' });
  await expect(drawer).toBeVisible();
  expect((await drawer.boundingBox())!.width).toBeLessThanOrEqual(250);
  const first = drawer.locator('.conversation-item-button').first();
  await reachable(first);
  expect((await first.boundingBox())!.y).toBeLessThan(190);
  await first.click();
  await expect(drawer).toBeHidden();
  await expect(page.locator('.message-assistant').first()).toBeVisible();
  const input = page.getByRole('textbox', { name: 'Message Prismatix' });
  const draft = 'A line in the draft\n'.repeat(15);
  await input.fill(draft);
  for (const [width, height] of [[320,568], [390,844], [844,390], [915,412], [412,915]] as const) {
    await page.setViewportSize({ width, height });
    await expect(input).toHaveValue(draft);
    await reachable(toggle);
    await reachable(page.locator('.send-button'));
    await reachable(page.locator('.arctic-routing-toggle'));
    expect((await page.locator('.chat-messages').boundingBox())!.height).toBeGreaterThan(90);
    expect((await input.boundingBox())!.height).toBeLessThanOrEqual(height * .30);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

test('saved chats disclose two-model sends and account menus dismiss before other overlays', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await setupAuthenticatedMock(page);
  await signInAsMockUser(page);
  const account = page.getByRole('button', { name: 'Account menu' });
  await account.click();
  await page.keyboard.press('Escape');
  await expect(account).toBeFocused();
  await expect(account).toHaveAttribute('aria-expanded', 'false');
  await page.getByRole('group', { name: 'Chat workflow' }).getByRole('button', { name: 'Compare' }).click();
  await account.click();
  await page.keyboard.press('Control+Shift+s');
  await expect(account).toHaveAttribute('aria-expanded', 'false');
  await page.locator('.conversation-item-button').first().click();
  await expect(page.locator('.message-assistant').first()).toBeVisible();
  const compare = page.getByRole('button', { name: 'Compare · 2 models' });
  await reachable(compare);
  await compare.click();
  const panel = page.locator('.arctic-routing-panel');
  const workflow = panel.getByLabel('Workflow');
  await expect(workflow).toHaveValue('compare');
  await workflow.selectOption('chat');
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await reachable(page.locator('.composer-model-pill'));
});
