import { expect, test, type Page } from '@playwright/test';
import { MOCK_USER, setupAuthenticatedMock, signInAsMockUser } from './fixtures/mockAuth';

async function promptLibrary(page: Page) {
  await setupAuthenticatedMock(page);
  const seed = {
    id: 'p1', user_id: MOCK_USER.id, title: 'Example', description: 'Original description', category: 'coding',
    template: 'Check {{code}}', variables: ['code'], project_id: null, updated_at: '2026-01-01T00:00:00Z',
    created_at: '2026-01-01T00:00:00Z',
  };
  const rows = [seed];
  const requests: string[] = [];
  const state = { failRead: false, failWrite: false, noDelete: false };
  await page.route('**/rest/v1/prompt_templates*', async route => {
    const request = route.request();
    const query = new URL(request.url()).searchParams;
    const method = request.method();
    const id = query.get('id')?.replace(/^eq\./, '');
    const failure = () => route.fulfill({ status: 503, json: { message: 'private fixture detail' } });
    if (method === 'OPTIONS') return route.fulfill({ status: 204 });
    if (method === 'GET') {
      if (state.failRead) return failure();
      return route.fulfill({ json: id ? rows.find(row => row.id === id) : rows });
    }
    requests.push(method + ' ' + (id ?? 'new'));
    if (state.failWrite) return failure();
    if (method === 'POST') {
      const created = { ...seed, ...request.postDataJSON(), id: 'p' + (rows.length + 1) };
      rows.push(created);
      return route.fulfill({ status: 201, json: created });
    }
    const index = rows.findIndex(row => row.id === id);
    if (index < 0) return failure();
    if (method === 'PATCH') {
      rows[index] = { ...seed, ...request.postDataJSON() };
      return route.fulfill({ json: rows[index] });
    }
    if (method === 'DELETE') {
      if (state.noDelete) return route.fulfill({ status: 204 });
      rows.splice(index, 1);
      return route.fulfill({ json: { id } });
    }
    return failure();
  });
  await signInAsMockUser(page);
  const draft = page.getByRole('textbox', { name: 'Message Prismatix' });
  await draft.fill('Keep this draft');
  const open = async () => {
    const sidebar = page.locator('.conversation-sidebar');
    if (!await sidebar.isVisible()) await page.getByRole('button', { name: 'Toggle conversations sidebar' }).click();
    const prompts = sidebar.getByRole('button', { name: 'Prompts', exact: true });
    if (!await prompts.isVisible()) await sidebar.getByText('More', { exact: true }).click();
    await prompts.click();
  };
  const modal = page.getByRole('dialog', { name: 'Prompt Library' });
  const button = (name: string) => modal.getByRole('button', { name, exact: true });
  return { draft, rows, requests, state, open, modal, button };
}

test('Cancel edit, then New Template creates a separate entry without restoring discarded fields', async ({ page }) => {
  const { draft, rows, requests, open, modal, button } = await promptLibrary(page);
  await open();
  await button('Edit Example').click();
  const title = modal.getByLabel('Template Title');
  await title.fill('Discarded');
  await button('Cancel').click();
  await button('+ New Template').click();
  await expect(modal.getByRole('heading', { name: 'Create Prompt Template' })).toBeVisible();
  await expect(title).toHaveValue('');
  await expect(modal.locator('#template-description')).toHaveValue('');
  await expect(modal.locator('#template-category')).toHaveValue('general');
  const body = modal.locator('#template-text');
  await expect(body).toHaveValue('');
  await title.fill('A different entry');
  await body.fill('Example text');
  await button('Save Template').click();
  await expect(button('Edit A different entry')).toBeVisible();
  await expect(button('Edit Example')).toBeVisible();
  expect(requests).toEqual(['POST new']);
  expect(rows[0]?.template).toBe('Check {{code}}');
  await button('Close prompt library').click();
  await expect(draft).toHaveValue('Keep this draft');
});

test('a list error has a retry, a failed save keeps editable fields, and a retry sends one update', async ({ page }) => {
  const { state, requests, open, modal, button } = await promptLibrary(page);
  state.failRead = true;
  await open();
  await expect(modal.getByRole('alert')).toContainText('load');
  await expect(modal.getByText(/No templates found/)).toHaveCount(0);
  state.failRead = false;
  await button('Retry loading templates').click();
  await button('Edit Example').click();
  const title = modal.getByLabel('Template Title');
  await title.fill('Recovered');
  state.failWrite = true;
  await button('Save Template').click();
  await expect(modal.getByRole('alert')).toContainText('save');
  await expect(modal).not.toContainText('private fixture detail');
  await expect(title).toHaveValue('Recovered');
  await expect(title).toBeEditable();
  state.failWrite = false;
  await button('Save Template').click();
  await expect(button('Edit Recovered')).toBeVisible();
  expect(requests).toEqual(['PATCH p1', 'PATCH p1']);
});

test('template deletion requires confirmation and a returned matching row', async ({ page }) => {
  const { rows, requests, state, open, modal, button } = await promptLibrary(page);
  await open();
  const remove = button('Delete Example');
  await remove.click();
  await button('Keep template').click();
  await expect(remove).toBeFocused();
  expect(requests).toEqual([]);
  state.noDelete = true;
  await remove.click();
  await button('Confirm deletion').click();
  await expect(modal.getByRole('alert')).toContainText('delete');
  await expect(button('Edit Example')).toBeVisible();
  state.noDelete = false;
  await remove.click();
  await button('Confirm deletion').click();
  await expect(modal.getByText(/No templates found/)).toBeVisible();
  expect(requests).toEqual(['DELETE p1', 'DELETE p1']);
  expect(rows).toHaveLength(0);
});
