import { expect, test, type Page } from '@playwright/test';
import { isolatedChat } from './fixtures/isolatedChat';
import { MOCK_SESSION, MOCK_USER, signInAsMockUser } from './fixtures/mockAuth';

test.use({ serviceWorkers: 'block' });

const unsaved = 'My next unsaved memory.';
const original = ['My sample is aqua.', 'My sample is blue.'];

async function openEditor(page: Page, baseURL?: string) {
  const { requests, checkIsolation } = await isolatedChat(page, baseURL);
  const calls: string[] = [];
  const items = original.map((text, i) => ({
    id: `40000000-0000-4000-8000-00000000000${i}`, text, kind: 'fact', basis: 'manual', state: 'active',
    sources: [{ conversation_id: 'c1111111-1111-4111-8111-111111111111' }],
  }));
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let reject = false;
  await page.route('**/functions/v1/memory*', async route => {
    const { action, text, id, query } = route.request().postDataJSON();
    calls.push(action);
    if (action === 'status') return route.fulfill({ json: {
      enabled: true, setting_enabled: true, entitled: true, forget_on_chat_delete: false,
      jobs: [], count: items.length, last_saved_at: null,
    } });
    if (action === 'list') return route.fulfill({ json: items });
    if (action === 'search_memory') return route.fulfill({ json: items.filter(item => item.text.includes(query)) });
    if (action === 'correct' || action === 'remember') {
      await gate;
      if (reject) return route.fulfill({ status: 503, json: { error: 'Fixture rejected the save' } });
      const saved = { ...items[0]!, id: '40000000-0000-4000-8000-000000000004', text };
      if (action === 'correct') items.splice(items.findIndex(item => item.id === id), 1, saved);
      else items.unshift(saved);
      return route.fulfill({ json: saved });
    }
    return route.abort();
  });
  await signInAsMockUser(page);
  const chat = page.getByRole('textbox', { name: 'Message Prismatix' });
  await chat.fill('Independent chat draft');
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.locator('.user-dropdown').getByRole('button', { name: 'Memory', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Memory', exact: true });
  const button = (name: string) => dialog.getByRole('button', { name, exact: true });
  const editor = dialog.locator('textarea');
  await expect(editor).toBeEnabled();
  const messages: string[] = [];
  let accept = false;
  page.on('dialog', prompt => {
    messages.push(prompt.message());
    return accept ? prompt.accept() : prompt.dismiss();
  });
  const clickBackdrop = async () => {
    const viewport = page.viewportSize()!;
    // The phone dialog fills the screen. Widen it to expose a real backdrop.
    const fullScreen = viewport.width <= 768;
    if (fullScreen) {
      await expect.poll(async () => (await dialog.boundingBox())?.width).toBe(viewport.width);
      await page.setViewportSize({ width: 900, height: viewport.height });
    }
    await expect.poll(async () => (await dialog.boundingBox())?.x).toBeGreaterThan(2);
    await page.mouse.click(2, 2);
    if (fullScreen) await page.setViewportSize(viewport);
  };
  const verify = async (actions: string[], expectedChat = 'Independent chat draft') => {
    await expect(chat).toHaveValue(expectedChat);
    expect(calls).toEqual(['status', 'list', ...actions]);
    expect(requests).toEqual([]);
    checkIsolation();
  };
  return {
    editor, button, dialog, messages, verify, release, calls, clickBackdrop,
    allowDiscard: () => { accept = true; },
    rejectSave: () => { reject = true; },
  };
}

test('starting a correction replaces a new draft only after explicit discard', async ({ page, baseURL }) => {
  const { editor, button, messages, verify, allowDiscard } = await openEditor(page, baseURL);
  await editor.fill(unsaved);
  await button('Correct').last().press('Enter');
  await expect.poll(() => messages).toEqual([expect.stringMatching(/discard/i)]);
  await expect(editor).toHaveValue(unsaved);
  await expect(editor).toBeFocused();
  await expect(button('Remember')).toBeEnabled();
  allowDiscard();
  await button('Correct').last().press('Enter');
  await expect(editor).toHaveValue(original[1]!);
  await expect(button('Save correction')).toBeEnabled();
  expect(messages).toHaveLength(2);
  await verify([]);
});

test('declining discard preserves both the correction and the target record', async ({ page, baseURL }) => {
  const { editor, button, messages, dialog, verify, release, clickBackdrop } = await openEditor(page, baseURL);
  await button('Correct').first().press('Enter');
  await editor.fill(unsaved);
  const attempts = {
    switch: () => button('Correct').last().press('Enter'),
    Escape: () => page.keyboard.press('Escape'),
    close: () => button('Close memory').press('Enter'),
    backdrop: clickBackdrop,
    cancel: () => button('Cancel correction').press('Enter'),
    source: () => button('Open source chat').first().press('Enter'),
    forget: () => button('Forget').first().press('Enter'),
  };
  for (const [gesture, attempt] of Object.entries(attempts)) {
    await test.step(gesture, async () => {
      const count = messages.length;
      await attempt();
      await expect.poll(() => messages.length).toBe(count + 1);
      expect(messages[count]).toMatch(/discard/i);
      await expect(editor).toHaveValue(unsaved);
      await expect(editor).toBeFocused();
      await expect(button('Save correction')).toBeEnabled();
      await verify([]);
    });
  }
  // The editor must still save A even if a subsequent search only shows B.
  await dialog.getByLabel('Search memories').fill('blue');
  await button('Search').press('Enter');
  await expect(dialog.locator('li')).toHaveCount(1);
  await button('Correct').press('Enter');
  await expect(editor).toHaveValue(unsaved);
  release();
  await button('Save correction').press('Enter');
  await expect(dialog.locator('li p')).toHaveText([unsaved, original[1]!]);
  await verify(['search_memory', 'correct', 'status', 'list']);
});

test('unchanged text needs no prompt and explicit discard works with the keyboard', async ({ page, baseURL }) => {
  const { editor, button, messages, allowDiscard, dialog, verify } = await openEditor(page, baseURL);
  await button('Correct').first().press('Enter');
  await button('Correct').last().press('Enter');
  await expect(editor).toHaveValue(original[1]!);
  await editor.fill(unsaved);
  await button('Correct').last().press('Enter');
  await expect(editor).toHaveValue(unsaved);
  expect(messages).toEqual([]);
  allowDiscard();
  await button('Cancel correction').press('Enter');
  await expect(editor).toHaveValue('');
  await editor.fill(unsaved);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(messages).toHaveLength(2);
  await verify([]);
});

for (const action of ['correct', 'remember']) {
  test('pending ' + action + ' stays visible and commits once', async ({ page, baseURL }) => {
    const { editor, button, calls, verify, release, messages, dialog, clickBackdrop } = await openEditor(page, baseURL);
    try {
      if (action === 'correct') await button('Correct').first().press('Enter');
      await editor.fill(unsaved);
      await button(action === 'correct' ? 'Save correction' : 'Remember').press('Enter');
      await expect.poll(() => calls[calls.length - 1]).toBe(action);
      await expect(editor).toBeDisabled();
      if (action === 'correct') await expect(button('Cancel correction')).toBeDisabled();
      await expect(button('Close memory')).toBeDisabled();
      await expect(button('Open source chat').first()).toBeDisabled();
      await page.keyboard.press('Escape');
      await clickBackdrop();
      await expect(editor).toHaveValue(unsaved);
    } finally {
      release();
    }
    await expect(dialog.locator('li').getByText(unsaved)).toBeVisible();
    await expect(editor).toHaveValue('');
    await expect(button('Close memory')).toBeEnabled();
    expect(messages).toEqual([]);
    await verify([action, 'status', 'list']);
  });
}

test('rejected save keeps work editable and cancellable', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 375, height: 670 });
  const { editor, button, rejectSave, release, dialog, verify } = await openEditor(page, baseURL);
  rejectSave();
  release();
  await button('Correct').first().press('Enter');
  await editor.fill(unsaved);
  await button('Save correction').press('Enter');
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(dialog.getByRole('alert')).toBeInViewport({ ratio: 1 });
  await expect(editor).toHaveAccessibleDescription(/Memory could not be updated/);
  await expect(editor).toHaveValue(unsaved);
  await expect(editor).toBeEditable();
  await expect(button('Cancel correction')).toBeEnabled();
  await expect(dialog.getByText(original[0]!, { exact: true })).toBeVisible();
  await verify(['correct']);
});

test('a response for another memory cannot erase this correction', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const { editor, button, dialog, release, verify } = await openEditor(page, baseURL);
  await button('Correct').first().press('Enter');
  await editor.fill(unsaved);
  const wrong = {
    id: '40000000-0000-4000-8000-000000000001', text: 'Unrelated text',
    kind: 'fact', basis: 'manual', state: 'active', sources: [],
  };
  await page.route('**/functions/v1/memory*', route => route.request().postDataJSON().action === 'correct'
    ? route.fulfill({ json: wrong }) : route.fallback(), { times: 1 });
  await button('Save correction').click();
  const alert = dialog.getByRole('alert');
  await expect(alert).toBeInViewport({ ratio: 1 });
  await expect(alert).toContainText(/could not confirm/i);
  await expect(editor).toHaveValue(unsaved);
  await expect(editor).toBeEditable();
  await expect(dialog).not.toContainText(wrong.text);
  await verify([]);
  release();
  await button('Save correction').click();
  await expect(alert).toHaveCount(0);
  await expect(editor).toHaveValue('');
  await expect(dialog.locator('li p')).toHaveText([unsaved, original[1]!]);
  await verify(['correct', 'status', 'list']);
});

test('an account change clears the editor even while the old save is pending', async ({ page, baseURL }) => {
  const { editor, button, dialog, verify, release, messages } = await openEditor(page, baseURL);
  const user = { ...MOCK_USER, id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', email: 'second@fixture.invalid' };
  await button('Correct').first().press('Enter');
  await editor.fill(unsaved);
  const pending = page.waitForRequest('**/functions/v1/memory*');
  await button('Save correction').press('Enter');
  const request = await pending;
  try {
    await page.route('**/auth/v1/user*', route => route.fulfill({ json: user }));
    const project = new URL(request.url()).hostname.split('.')[0];
    await page.evaluate(({ key, session }) => {
      localStorage.setItem(key, JSON.stringify(session));
      const channel = new BroadcastChannel(key);
      channel.postMessage({ event: 'SIGNED_IN', session });
      channel.close();
    }, {
      key: `sb-${project}-auth-token`,
      session: { ...MOCK_SESSION, access_token: 'mock-second-session', user },
    });
    await expect(dialog).toHaveCount(0);
  } finally {
    release();
  }
  expect((await request.response())?.ok()).toBe(true);
  await page.getByRole('button', { name: 'Account menu' }).click();
  await expect(page.locator('.user-dropdown')).toContainText(user.email);
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(unsaved);
  expect(messages).toEqual([]);
  await verify(['correct'], '');
});

test('a failed refresh after a confirmed save offers a read without repeating the write', async ({ page, baseURL }) => {
  const { editor, button, dialog, release, verify } = await openEditor(page, baseURL);
  await page.route('**/functions/v1/memory*', async route => {
    if (route.request().postDataJSON().action === 'list') {
      return route.fulfill({ status: 503, json: { error: 'private diagnostic' } });
    }
    return route.fallback();
  }, { times: 3 });
  await editor.fill(unsaved);
  release();
  await button('Remember').click();
  const alert = dialog.getByRole('alert');
  await expect(alert).toContainText('Change saved.');
  await expect(alert).toBeInViewport({ ratio: 1 });
  await expect(dialog).not.toContainText('private diagnostic');
  await expect(button('Remember')).toBeDisabled();
  await expect(dialog.locator('li')).toHaveCount(0);
  await verify(['remember', 'status']);
  await button('Show all').click();
  await expect(dialog.locator('li p').first()).toHaveText(unsaved);
  await expect(alert).toHaveCount(0);
  await expect(editor).toHaveValue('');
  await verify(['remember', 'status', 'status', 'list']);
});
