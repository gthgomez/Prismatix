import { expect, test, type Page } from '@playwright/test';
import { MOCK_USER, selectMockCompareRoutes, setupAuthenticatedMock, signInAsMockUser } from './fixtures/mockAuth';
import { isolatedChat } from './fixtures/isolatedChat';

const project = {
  id: '62000000-0000-4000-8000-000000000001', name: 'Workspace B',
  description: '', instructions: 'Use the private workspace guideline',
  archived: false, created_at: '2026-11-01T00:00:00.000Z',
};

async function chooseProject(page: Page) {
  await page.getByRole('button', { name: 'Toggle conversations sidebar' }).click();
  await page.getByRole('button', { name: 'Chat display options' }).click();
  await page.getByLabel('Filter by project workspace').selectOption(project.id);
  await page.getByRole('button', { name: 'Close sidebar' }).click();
}

for (const mode of ['chat', 'compare']) {
  test(`unconfirmed ${mode} project save retries only the assignment`, async ({ page }) => {
    await setupAuthenticatedMock(page, { conversations: [], messages: [], projects: [project] });
    const requests: { conversationId: string; query: string }[] = [];
    const saves: { id: string | null; projectId: string; select: string | null }[] = [];
    await page.route('**/rest/v1/conversations*', async route => {
      if (route.request().method() !== 'PATCH') return route.fallback();
      const params = new URL(route.request().url()).searchParams;
      saves.push({ id: params.get('id'), projectId: route.request().postDataJSON().project_id, select: params.get('select') });
      if (saves.length === 1) return route.fulfill({ status: 503, json: { message: 'private failure' } });
      if (saves.length === 2) return route.fulfill({ status: 204 });
      const id = requests[0]!.conversationId;
      return route.fulfill({ json: { id, project_id: saves.length === 3 ? 'other-project' : project.id } });
    });
    await page.route('**/functions/v1/router*', async route => {
      requests.push(route.request().postDataJSON());
      return route.fallback();
    });
    await signInAsMockUser(page);
    await chooseProject(page);
    if (mode === 'compare') {
      await page.getByRole('button', { name: 'Compare', exact: true }).click();
      await selectMockCompareRoutes(page);
    }
    const draft = page.getByRole('textbox', { name: 'Message Prismatix' });
    await draft.fill('Use these instructions');
    await draft.press('Enter');
    await expect.poll(() => saves.length).toBe(1);
    expect(requests[0]!.query).toContain(project.instructions);
    const retry = page.getByRole('button', { name: 'Retry project save' });
    await expect(retry).toBeVisible();
    await expect(page.getByText(/private failure/)).toHaveCount(0);
    await draft.fill('Keep this second draft');
    for (const n of [2, 3, 4]) {
      await retry.click();
      await expect.poll(() => saves.length).toBe(n);
      if (n < 4) await expect(retry).toBeEnabled();
    }
    await expect(retry).toHaveCount(0);
    await expect(draft).toHaveValue('Keep this second draft');
    expect(requests).toHaveLength(mode === 'compare' ? 2 : 1);
    expect(new Set(requests.map(r => r.conversationId)).size).toBe(1);
    for (const save of saves) expect(save).toEqual({
      id: 'eq.' + requests[0]!.conversationId, projectId: project.id, select: 'id,project_id',
    });
  });
}

test('filtering history never injects another project into a selected conversation', async ({ page }) => {
  await setupAuthenticatedMock(page, { projects: [project] });
  const requests: { query: string; conversationId: string }[] = [];
  await page.route('**/functions/v1/router*', async route => {
    requests.push(route.request().postDataJSON());
    return route.fallback();
  });
  await signInAsMockUser(page);
  await page.getByRole('button', { name: 'Toggle conversations sidebar' }).click();
  await page.getByRole('button', { name: /^Architectural Discussion/ }).click();
  await expect(page.getByText('Explain the difference between Paxos and Raft.')).toBeVisible();
  if (await page.getByRole('button', { name: 'Close sidebar' }).isVisible()) {
    await page.getByRole('button', { name: 'Close sidebar' }).click();
  }
  await chooseProject(page);
  const draft = page.getByRole('textbox', { name: 'Message Prismatix' });
  await draft.fill('Follow up on this conversation');
  await draft.press('Enter');
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0]!.conversationId).toBe('c1111111-1111-4111-8111-111111111111');
  expect(requests[0]!.query).toBe('Follow up on this conversation');
});

test('project edits survive declined dismissal, late saves and rejected writes', async ({ page }) => {
  await setupAuthenticatedMock(page, { conversations: [], messages: [] });
  let writes = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/rest/v1/projects*', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    writes++;
    if (writes === 1) {
      await gate;
      return route.fulfill({ status: 503, json: { message: 'private failure' } });
    }
    const saved = { ...project, ...route.request().postDataJSON() };
    if (writes === 2) delete saved.id;
    return route.fulfill({ status: 201, json: saved });
  });
  await signInAsMockUser(page);
  const draft = page.getByRole('textbox', { name: 'Message Prismatix' });
  await draft.fill('Keep me');
  await page.getByRole('button', { name: 'Toggle conversations sidebar' }).click();
  await page.getByRole('button', { name: 'Chat display options' }).click();
  await page.getByRole('button', { name: 'Create project workspace' }).click();
  const dialog = page.getByRole('dialog', { name: 'New Project' });
  const name = dialog.getByLabel('Project Name');
  const instructions = dialog.getByLabel('Scoped System Instructions');
  const save = dialog.getByRole('button', { name: 'Create Project', exact: true });
  await name.fill(project.name);
  await instructions.fill(project.instructions);
  let prompts = 0;
  page.on('dialog', async prompt => { prompts++; await prompt.dismiss(); });
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await expect(instructions).toHaveValue(project.instructions);
  expect(prompts).toBe(1);
  try {
    await save.click();
    await expect.poll(() => writes).toBe(1);
    await expect(name).not.toBeEditable();
    await expect(instructions).not.toBeEditable();
    await expect(dialog.getByRole('button', { name: 'Close project dialog' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeVisible();
  } finally {
    release();
  }
  for (const rejected of [1, 2]) {
    await expect.poll(() => writes).toBe(rejected);
    await expect(dialog.getByRole('alert')).toContainText(/could not confirm/i);
    await expect(dialog).not.toContainText('private failure');
    await expect(name).toBeEditable();
    await expect(instructions).toHaveValue(project.instructions);
    await save.click();
  }
  await expect(dialog).toHaveCount(0);
  await expect(draft).toHaveValue('Keep me');
  expect(writes).toBe(3);
  expect(prompts).toBe(1);
});

test('project documents alone can push a prompt over the agreed cap before dispatch', async ({ page }) => {
  await setupAuthenticatedMock(page, { conversations: [], messages: [], projects: [project] });
  let searches = 0;
  let dispatches = 0;
  await page.route('**/rest/v1/user_preferences*', route => route.fulfill({
    json: { preferences: { maxSpendCap: 0.01 }, updated_at: '2026-11-18T00:00:00Z' },
  }));
  await page.route('**/rest/v1/rpc/px22_search_project_knowledge*', route => {
    expect(route.request().postDataJSON().p_project_id).toBe(project.id);
    searches++;
    return route.fulfill({ json: [0, 1].map(i => ({
      chunk_id: 'fragment-' + i, document_id: 'file', document_name: 'Reference',
      chunk_index: i, content: 'Notes. '.repeat(550), score: 8, token_count: 963,
    })) });
  });
  await page.route('**/functions/v1/router*', async route => {
    dispatches++;
    return route.fallback();
  });
  await signInAsMockUser(page);
  await chooseProject(page);
  const draft = page.getByRole('textbox', { name: 'Message Prismatix' });
  await draft.fill('Summarize notes');
  await draft.press('Enter');
  await expect.poll(() => searches).toBe(1);
  await expect.poll(() => dispatches || page.locator('.draft-recovery-bar').count()).toBeGreaterThan(0);
  expect(dispatches).toBe(0);
  await expect(page.getByText(/added context changes your cost or budget/i).first()).toBeVisible();
  await expect(draft).toHaveValue('Summarize notes');
});

test('missing workspace instructions pause the send and leave the draft available', async ({ page }) => {
  await setupAuthenticatedMock(page, { conversations: [], messages: [], projects: [project] });
  let online = false;
  let sends = 0;
  await page.route('**/rest/v1/projects*', route => online ? route.fallback() :
    route.fulfill({ status: 503, json: { message: 'DO NOT SURFACE' } }));
  await page.route('**/rest/v1/user_preferences*', route => route.fulfill({
    json: { preferences: { defaultProjectId: project.id }, updated_at: '2026-11-18T00:00:00Z' },
  }));
  await page.route('**/functions/v1/router*', async route => {
    sends++;
    expect(route.request().postDataJSON().query).toContain(project.instructions);
    return route.fallback();
  });
  await signInAsMockUser(page);
  const draft = page.getByRole('textbox', { name: 'Message Prismatix' });
  await draft.fill('Workspace draft');
  await expect(page.locator('.send-validation-error')).toContainText(/workspace/i);
  await draft.press('Enter');
  expect(sends).toBe(0);
  await expect(draft).toHaveValue('Workspace draft');
  online = true;
  await page.getByRole('button', { name: 'Retry workspace', exact: true }).click();
  await expect(page.locator('.send-validation-error')).toHaveCount(0);
  await draft.press('Enter');
  await expect.poll(() => sends).toBe(1);
});

test('an unavailable restored chat pauses sending until the original conversation returns', async ({ page }) => {
  const conversations: { id: string; title: string; project_id: null; last_activity_at: string }[] = [];
  await setupAuthenticatedMock(page, { conversations, messages: [] });
  const sent: { conversationId: string; query: string }[] = [];
  await page.route('**/functions/v1/router*', async route => {
    sent.push(route.request().postDataJSON());
    return route.fallback();
  });
  await signInAsMockUser(page);
  const composer = page.getByRole('textbox', { name: 'Message Prismatix' });
  await composer.fill('Create a conversation');
  await composer.press('Enter');
  await expect.poll(() => sent.length).toBe(1);
  await expect(page.locator('.stream-outcome')).toBeVisible();
  const id = sent[0]!.conversationId;
  expect(id).toEqual(expect.any(String));
  // The router created an ID, but the account can no longer read its row.
  conversations.splice(0);
  await page.reload();
  await signInAsMockUser(page);
  const failure = page.getByRole('alert').filter({ hasText: 'Could not open this chat' });
  await expect(failure).toBeVisible();
  await composer.fill('Do not send until this chat returns');
  await composer.press('Enter');
  await expect(page.locator('.send-button')).toBeDisabled();
  await expect(composer).toHaveValue('Do not send until this chat returns');
  expect(sent).toHaveLength(1);
  conversations.push({ id, title: 'Restored', project_id: null, last_activity_at: '2026-11-17T13:31:00Z' });
  await failure.getByRole('button', { name: 'Retry' }).click();
  await expect(page.locator('.send-button')).toBeEnabled();
  await expect(failure).toHaveCount(0);
  await expect(composer).toHaveValue('Do not send until this chat returns');
  expect(sent).toHaveLength(1);
  await composer.press('Enter');
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[1]).toMatchObject({ conversationId: id, query: 'Do not send until this chat returns' });
});

test('the account fixture isolates a late workspace preference write from the next account', async ({ page, baseURL }) => {
  const { requests, checkIsolation } = await isolatedChat(page, baseURL);
  await page.goto('/about');
  const authors = [MOCK_USER.id, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'];
  const result = await page.evaluate(async ([first, second]) => {
    const endpoint = '/rest/v1/user_preferences';
    const read = async (user: string) => (await fetch(endpoint + '?user_id=eq.' + user)).json();
    const write = (user: string, projectId: string) => fetch(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: user, preferences: { defaultProjectId: projectId } }),
    });
    const empty = await read(second!);
    await write(second!, 'second-owner');
    await write(first!, 'delayed-first-owner');
    return { empty, first: await read(first!), second: await read(second!) };
  }, authors);
  expect(result).toEqual({
    empty: [],
    first: [{ user_id: authors[0], preferences: { defaultProjectId: 'delayed-first-owner' } }],
    second: [{ user_id: authors[1], preferences: { defaultProjectId: 'second-owner' } }],
  });
  expect(requests).toHaveLength(0);
  checkIsolation();
});
