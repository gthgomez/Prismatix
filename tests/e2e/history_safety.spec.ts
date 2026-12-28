import { expect, test, type Page } from '@playwright/test';
import { setupAuthenticatedMock, signInAsMockUser, selectMockCompareRoutes } from './fixtures/mockAuth';
import { sampleTextContrast } from './fixtures/contrast';
import { isolatedChat } from './fixtures/isolatedChat';

const conversation = 'c1111111-1111-4111-8111-111111111111';
const saved = [
  ['user', 'First question'],
  ['assistant', 'Keep this answer'],
  ['user', 'A later question'],
  ['assistant', 'Keep this later answer'],
] as const;

async function openHistory(page: Page, withFile = false) {
  const messages = saved.map(([role, content], index) => ({
    id: 'saved-' + index,
    conversation_id: conversation,
    role,
    content,
    created_at: new Date(1700000000000 + index * 1000).toISOString(),
    attachments: withFile && !index ? [{ ordinal: 0, kind: 'file', name: 'source.txt', size: 1024 }] : [],
  }));
  await setupAuthenticatedMock(page, { messages });
  const queries: string[] = [];
  await page.route('**/functions/v1/router*', async route => {
    queries.push(route.request().postDataJSON().query);
    await route.fulfill({ status: 503, json: { code: 'admission_unavailable' } });
  });
  await signInAsMockUser(page);
  await page.getByRole('button', { name: 'Toggle conversations sidebar' }).click();
  await page.getByText('Architectural Discussion', { exact: true }).click();
  await expect(page.getByText('Keep this later answer', { exact: true })).toBeVisible();
  page.on('dialog', dialog => dialog.accept());
  return queries;
}

async function edit(page: Page) {
  await page.getByRole('button', { name: 'Edit prompt', exact: true }).first().click();
  const editor = page.getByRole('textbox', { name: 'Edit prompt', exact: true });
  await editor.fill('An unsaved revision');
  await page.getByRole('button', { name: 'Save & Submit' }).click();
  return editor;
}

for (const action of ['regenerate', 'edit']) {
  test(`failed ${action} keeps the original response, later history and a newer draft`, async ({ page }) => {
    const queries = await openHistory(page);
    const draft = page.getByRole('textbox', { name: 'Message Prismatix' });
    await draft.fill('My separate draft');
    if (action === 'edit') await edit(page);
    else await page.getByRole('button', { name: 'Regenerate response', exact: true }).first().click();
    await expect(page.getByRole('button', { name: 'Copy draft' })).toBeVisible();
    expect(queries).toEqual([action === 'edit' ? 'An unsaved revision' : 'First question']);
    await expect(draft).toHaveValue('My separate draft');
    for (const [,content] of saved) await expect(page.getByText(content, { exact: true })).toHaveCount(1);
    // A history edit is not a new send appended after an unrelated last turn.
    await expect(page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
    await expect(page.getByText(/original messages were kept/i)).toBeVisible();
  });

  test(`blocks ${action} with file metadata alone before dispatch`, async ({ page }) => {
    const queries = await openHistory(page, true);
    if (action === 'edit') await edit(page);
    else await page.getByRole('button', { name: 'Regenerate response', exact: true }).first().click();
    await expect(page.getByText(/reattach.*before sending/i)).toBeVisible();
    expect(queries).toHaveLength(0);
    for (const [, content] of saved.slice(1)) await expect(page.getByText(content, { exact: true })).toHaveCount(1);
    if (action === 'edit') await expect(page.getByRole('textbox', { name: 'Edit prompt', exact: true })).toHaveValue('An unsaved revision');
  });
}

test('an unavailable budget check keeps the unsent inline revision editable', async ({ page }) => {
  const queries = await openHistory(page);
  await page.route('**/functions/v1/spend_stats*', route => route.fulfill({ status: 503, json: {} }));
  const editor = await edit(page);
  await expect(page.locator('.send-validation-error')).toContainText(/budget check did not finish/i);
  await expect(editor).toHaveValue('An unsaved revision');
  expect(queries).toHaveLength(0);
});

test('switching a failed single send to Compare cannot silently turn Retry into two requests', async ({ page }) => {
  await setupAuthenticatedMock(page, { conversations: [], messages: [] });
  const queries: string[] = [];
  await page.route('**/functions/v1/router*', async route => {
    queries.push(route.request().postDataJSON().query);
    await route.fulfill({ status: 503, json: { code: 'admission_unavailable' } });
  });
  await signInAsMockUser(page);
  const draft = page.getByRole('textbox', { name: 'Message Prismatix' });
  await draft.fill('One route');
  await draft.press('Enter');
  const retry = page.getByRole('button', { name: 'Retry', exact: true });
  await expect(retry).toBeVisible();
  await page.getByRole('button', { name: 'Routing details', exact: true }).click();
  await page.getByLabel('Workflow', { exact: true }).selectOption('compare');
  await page.getByRole('button', { name: 'Close routing details' }).click();
  await selectMockCompareRoutes(page);
  if (await retry.isVisible() && await retry.isEnabled()) {
    await retry.click();
    await expect.poll(() => queries.length).toBe(1);
  }
  await expect(retry).toHaveCount(0);
  await expect(page.getByText(/settings changed.*review/i)).toBeVisible();
  expect(queries).toEqual(['One route']);
  await expect(draft).toHaveValue('One route');
});

test('failed changes keep the chat, tag text and composer draft until the server acknowledges a retry', async ({ page }) => {
  await setupAuthenticatedMock(page);
  const attempts: Array<{ archived?: boolean; tags?: string[] }> = [];
  await page.route('**/rest/v1/conversations*', async route => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    const url = new URL(route.request().url());
    expect(url.searchParams.get('id')).toBe('eq.' + conversation);
    expect(url.searchParams.get('select')).toBe('id');
    attempts.push(route.request().postDataJSON());
    if (attempts.length === 1) return route.fulfill({ status: 503, json: { message: 'private fixture detail' } });
    if (attempts.length === 2) return route.fulfill({ status: 204 });
    return route.fulfill({ json: { id: conversation } });
  });
  await signInAsMockUser(page);
  const draft = page.getByRole('textbox', { name: 'Message Prismatix' });
  await draft.fill('Personal draft');
  await page.getByRole('button', { name: 'Toggle conversations sidebar' }).click();
  const sidebar = page.locator('.conversation-sidebar');
  const trigger = sidebar.getByRole('button', { name: 'Actions for Architectural Discussion' });
  await trigger.press('Enter');
  const archive = sidebar.getByRole('menuitem', { name: 'Archive chat' });
  await archive.press('Enter');
  await expect(sidebar.getByRole('alert')).toContainText('archive');
  await expect(trigger).toBeVisible();
  await expect(page.getByText('Conversation archived', { exact: true })).toHaveCount(0);
  await expect(sidebar).not.toContainText('private fixture detail');
  await sidebar.getByRole('menuitem', { name: 'Tags...' }).press('Enter');
  const input = sidebar.getByRole('textbox', { name: 'Chat tags, comma separated' });
  const text = '#research, notes, research';
  await input.fill(text);
  await input.press('Home');
  await expect(input).toBeFocused();
  expect(await input.evaluate(node => (node as HTMLInputElement).selectionStart)).toBe(0);
  await input.press('End');
  expect(await input.evaluate(node => (node as HTMLInputElement).selectionStart)).toBe(text.length);
  await input.press('Enter');
  await expect(sidebar.getByRole('alert')).toContainText('save tags');
  const notice = page.locator('.action-notice-toast');
  const readableNotice = async (text: string) => {
    await expect(notice).toContainText(text);
    const samples = await sampleTextContrast(page, ['.action-notice-toast span', '.action-notice-toast button']);
    for (const { selector, ratio } of samples) expect.soft(ratio, selector).toBeGreaterThanOrEqual(4.5);
  };
  await readableNotice('Could not save tags');
  await expect(input).toHaveValue(text);
  await expect(input).toBeFocused();
  await expect(sidebar.locator('.conversation-tags')).toHaveCount(0);
  await sidebar.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(input).toHaveCount(0);
  await expect(sidebar.locator('.conversation-tags span')).toHaveText(['#research', '#notes']);
  await readableNotice('Tags updated');
  await expect(trigger).toBeFocused();
  await trigger.click();
  await archive.click();
  await expect(trigger).toHaveCount(0);
  expect(attempts).toEqual([
    { archived: true }, { tags: ['research', 'notes'] }, { tags: ['research', 'notes'] }, { archived: true },
  ]);
  await expect(draft).toHaveValue('Personal draft');
});

for (const source of ['history', 'shortcut']) {
  test(`search from ${source} can close, return focus and reopen without duplicating dialogs`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    const { requests, checkIsolation } = await isolatedChat(page, baseURL);
    await signInAsMockUser(page);
    const draft = page.getByRole('textbox', { name: 'Message Prismatix' });
    const history = page.getByRole('button', { name: 'Toggle conversations sidebar' });
    const dialog = page.getByRole('dialog', { name: 'Search conversation history' });
    const query = dialog.getByRole('combobox', { name: 'Search query' });
    await draft.fill('Keep my separate draft');
    for (const action of ['Escape', 'Close']) {
      if (source === 'shortcut') {
        await draft.press('Control+Shift+f');
      } else {
        await history.press('Enter');
        await page.getByRole('button', { name: 'Search all conversations', exact: true }).press('Enter');
      }
      await expect(query).toBeFocused();
      await expect(query).toHaveValue('');
      if (action === 'Escape') {
        await query.press('Escape');
      } else {
        await query.press('Shift+Tab');
        const close = dialog.getByRole('button', { name: 'Close search modal' });
        await expect(close).toBeFocused();
        await close.press('Enter');
      }
      await expect(dialog).toHaveCount(0);
      await expect(source === 'shortcut' ? draft : history).toBeFocused();
      await expect(draft).toHaveValue('Keep my separate draft');
    }
    expect(requests).toEqual([]);
    checkIsolation();
  });
}
