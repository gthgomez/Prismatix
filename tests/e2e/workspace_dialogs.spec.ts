import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { selectMockCompareRoutes, setupAuthenticatedMock, signInAsMockUser } from './fixtures/mockAuth';

async function openHistoryTool(page: Page, name: 'Import' | 'Export') {
  const toggle = page.getByRole('button', { name: 'Toggle conversations sidebar' });
  if (!(await page.locator('.conversation-sidebar').isVisible())) await toggle.click();
  const button = page.getByRole('button', { name, exact: true });
  if (!(await button.isVisible())) {
    await page.locator('.conversation-sidebar').getByText('More', { exact: true }).click();
  }
  await button.press('Enter');
  const dialog = page.getByRole('dialog', { name: new RegExp(name) });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading', { level: 2 })).toBeVisible();
  return dialog;
}

test.beforeEach(async ({ page }) => {
  await setupAuthenticatedMock(page);
  await signInAsMockUser(page);
  await page.getByRole('textbox', { name: 'Message Prismatix' }).fill('Draft before tools');
});

test('current chat downloads include both Compare answers and their separate costs', async ({ page }) => {
  let calls = 0;
  await page.route('**/functions/v1/router*', async route => {
    const model = route.request().postDataJSON().modelOverride;
    const side = ++calls;
    const executionId = `00000000-1111-4111-8111-00000000000${side}`;
    const events = [
      { type: 'meta', model },
      { type: 'content_block_delta', delta: { text: 'Portable result ' + side } },
      {
        type: 'receipt', executionId, status: 'completed', transcript: { saved: true },
        settlement: { state: 'settled', committedUsd: 0.001 * side, pendingCalls: 0 },
        calls: [{ stage: 'baseline', participant: 'openrouter', attemptNumber: 1, servedModel: model,
          costStatus: 'settled', totalCost: 0.001 * side }],
      },
    ];
    await route.fulfill({
      headers: { 'Content-Type': 'text/event-stream', 'X-Prismatix-Execution-Id': executionId },
      body: events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n',
    });
  });
  await page.getByRole('button', { name: 'Routing details', exact: true }).click();
  await page.getByLabel('Workflow', { exact: true }).selectOption('compare');
  await page.getByRole('button', { name: 'Close routing details' }).click();
  await selectMockCompareRoutes(page);
  const draft = page.getByRole('textbox', { name: 'Message Prismatix' });
  await draft.fill('Compare both options');
  await draft.press('Enter');
  for (const side of [1, 2]) {
    await expect(page.getByText('Portable result ' + side, { exact: true })).toHaveCount(1);
  }
  const dialog = await openHistoryTool(page, 'Export');
  const download = async (name: RegExp) => {
    const file = page.waitForEvent('download');
    await dialog.getByRole('button', { name }).click();
    return readFile(await (await file).path(), 'utf8');
  };
  const json = await download(/Download JSON/);
  const md = await download(/Download Markdown/);
  expect(calls).toBe(2);
  const answers = JSON.parse(json).conversation.messages.filter((msg: { role: string }) => msg.role === 'assistant');
  expect(answers).toHaveLength(2);
  for (const side of [1, 2]) {
    expect(answers).toContainEqual(expect.objectContaining({
      content: 'Portable result ' + side, cost: 0.001 * side, costStatus: 'settled',
    }));
    expect(md).toContain('Portable result ' + side);
    expect(md).toContain('$' + (0.001 * side).toFixed(4));
  }
});

test('keyboard import previews bounded content, announces omissions and clears on Escape', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const dialog = await openHistoryTool(page, 'Import');
  const choose = dialog.getByRole('button', { name: /JSON.*file/i });
  const chooser = page.waitForEvent('filechooser');
  await choose.press('Enter');
  await (
    await chooser
  ).setFiles({
    name: 'portable.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        conversations: [
          {
            title: 'Synthetic archive',
            messages: [{ role: 'assistant', content: 'a'.repeat(100001) }],
          },
        ],
      }),
    ),
  });
  const list = dialog.getByRole('region', { name: 'Conversations in this file' });
  await expect(list.getByText('Synthetic archive', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('status')).toContainText(/100,000 characters/);
  await expect(dialog.getByRole('status')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Toggle conversations sidebar' })).toBeFocused();
  await expect(page.getByRole('textbox', { name: 'Message Prismatix' })).toHaveValue('Draft before tools');
  const reopened = await openHistoryTool(page, 'Import');
  await expect(reopened.getByText('Synthetic archive')).toHaveCount(0);
  await expect(reopened.getByRole('button', { name: 'Start Import' })).toHaveCount(0);
});

test('closing an export prevents a delayed download after the dialog is reopened', async ({ page }) => {
  const dialog = await openHistoryTool(page, 'Export');
  const downloads: string[] = [];
  page.on('download', (download) => downloads.push(download.suggestedFilename()));
  let release!: () => void;
  const paused = new Promise<void>((resolve) => {
    release = resolve;
  });
  const url = '**/rest/v1/messages*';
  await page.route(url, async (route) => {
    await paused;
    await route.fallback();
  });
  const request = page.waitForRequest(url);
  await dialog.getByRole('button', { name: /Export Full Account Archive/i }).click();
  await request;
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  const reopened = await openHistoryTool(page, 'Export');
  const response = page.waitForResponse(url);
  release();
  await response;
  await expect(reopened.getByRole('button', { name: /Export Full Account Archive/i })).toBeEnabled();
  const file = page.waitForEvent('download');
  await reopened.getByRole('button', { name: /Export Full Account Archive/i }).click();
  await file;
  await expect(reopened.getByRole('button', { name: /Export Full Account Archive/i })).toBeEnabled();
  expect(downloads).toHaveLength(1);
});

test('keyboard navigation reveals both comparison editors and returns to the composer tools', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const tools = page.getByRole('button', { name: 'Add files and tools' });
  await tools.press('Enter');
  await page.getByRole('button', { name: 'Compare two documents' }).press('Enter');
  const dialog = page.getByRole('dialog', { name: /Multi-Document Comparison/ });
  const editors = dialog.locator('textarea');
  await expect(editors).toHaveCount(2);
  const focus = () => dialog.evaluate((el) => el.contains(document.activeElement));
  await expect.poll(focus).toBe(true);
  for (const editor of await editors.all()) {
    for (let i = 0; i < 6 && !(await editor.evaluate((el) => document.activeElement === el)); i++) {
      await page.keyboard.press('Tab');
      expect(await focus()).toBe(true);
    }
    await expect(editor).toBeFocused();
    await expect(editor).toBeInViewport({ ratio: 0.99 });
  }
  await page.keyboard.press('Shift+Tab');
  expect(await focus()).toBe(true);
  await page.keyboard.press('Escape');
  await expect(tools).toBeFocused();
});

test('a partial message read cannot produce a successful account archive', async ({ page }) => {
  const dialog = await openHistoryTool(page, 'Export');
  const files: string[] = [];
  page.on('download', (file) => files.push(file.suggestedFilename()));
  const errors = '**/rest/v1/messages*';
  let unavailable = true;
  await page.route(errors, (route) => unavailable
    ? route.fulfill({ status: 503, json: { message: 'Internal fixture diagnostic' } })
    : route.fallback());
  await dialog.getByRole('button', { name: /Export Full Account Archive/i }).click();
  await expect(dialog.getByRole('alert')).toContainText('No archive was downloaded');
  await expect(dialog).not.toContainText('Internal fixture diagnostic');
  expect(files).toHaveLength(0);
  unavailable = false;
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: /Export Full Account Archive/i }).click();
  await download;
  await expect(dialog.getByRole('status')).toContainText('Started a download');
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  expect(files).toHaveLength(1);
});

test('only supported previewed messages reach the fixture and no provider request is made', async ({
  page,
}) => {
  const calls: string[] = [];
  const payloads: { messages: { role: string; content: string }[] }[] = [];
  await page.route('**/functions/v1/router*', (route) => {
    calls.push('router');
    return route.abort();
  });
  await page.route('**/rest/v1/rpc/px16_import_conversation*', (route) => {
    const { p_conversation: chat } = route.request().postDataJSON();
    payloads.push(chat);
    return route.fulfill({
      json: { success: true, conversation_id: chat.id, messages_count: chat.messages.length },
    });
  });
  const dialog = await openHistoryTool(page, 'Import');
  await page.locator('#conversation-import-file').setInputFiles({
    name: 'notes.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify([
        {
          title: 'Synthetic notes',
          messages: [
            { role: 'assistant', content: 'Preserve this turn' },
            { role: 'system', content: 'Unsupported' },
            { role: 'user', content: '   ' },
          ],
        },
      ]),
    ),
  });
  await expect(dialog).toContainText('1 message');
  await expect(dialog).toContainText('2 empty or unsupported messages');
  const submit = dialog.getByRole('button', { name: 'Start Import' });
  await submit.focus();
  await page.keyboard.press('Enter');
  await expect(dialog).toContainText('Import completed');
  await expect(dialog.getByRole('button', { name: 'Done' })).toBeFocused();
  expect(calls).toHaveLength(0);
  expect(payloads).toHaveLength(1);
  expect(payloads[0]!.messages).toEqual([
    expect.objectContaining({ role: 'assistant', content: 'Preserve this turn' }),
  ]);
});
