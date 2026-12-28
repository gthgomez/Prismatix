import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { MOCK_USER, signInAsMockUser } from './fixtures/mockAuth';
import { isolatedChat } from './fixtures/isolatedChat';

const workspace = {
  id: '22222222-045b-4200-8046-c41a65d1b8da', user_id: MOCK_USER.id,
  name: 'Trip notes', description: 'Planning', instructions: 'Translate into Italian',
  archived: false, created_at: '2026-11-17T00:00:00Z', updated_at: '2026-11-18T00:00:00Z',
};

async function openEditor(page: Page, baseURL: string | undefined) {
  const { requests, checkIsolation } = await isolatedChat(page, baseURL);
  let project = { ...workspace };
  const writes: unknown[] = [];
  await page.route('**/rest/v1/projects*', async route => {
    if (route.request().method() !== 'PATCH') return route.fulfill({ json: [project] });
    const url = new URL(route.request().url());
    const fields = route.request().postDataJSON();
    expect(url.searchParams.get('id')).toBe('eq.' + workspace.id);
    expect(url.searchParams.get('user_id')).toBe('eq.' + MOCK_USER.id);
    writes.push(fields);
    if (writes.length === 1) return route.fulfill({ status: 503, json: { message: 'hidden transient details' } });
    if (writes.length === 2) return route.fulfill({ json: { ...project, ...fields, id: 'different' } });
    project = { ...project, ...fields };
    return route.fulfill({ json: project });
  });
  await signInAsMockUser(page);
  const draft = page.getByRole('textbox', { name: 'Message Prismatix' });
  await draft.fill('Keep this draft.');
  await page.getByRole('button', { name: 'Toggle conversations sidebar' }).click();
  await page.getByRole('button', { name: 'Chat display options' }).click();
  const edit = page.getByRole('button', { name: 'Edit selected workspace' });
  await expect(edit).toHaveCount(0);
  await page.getByLabel('Filter by project workspace').selectOption(workspace.id);
  await edit.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Edit Project', exact: true });
  await expect(dialog.getByLabel('Project Name')).toBeFocused();
  return { requests, checkIsolation, dialog, draft, writes, current: () => project };
}

test('edit a saved workspace without changing the target after rejection', async ({ page, baseURL }) => {
  const { requests, checkIsolation, dialog, draft, writes, current } = await openEditor(page, baseURL);
  const instructions = dialog.getByLabel('Scoped System Instructions');
  const name = dialog.getByLabel('Project Name');
  await expect(instructions).toHaveValue(workspace.instructions);
  await name.fill('Revised trip notes');
  await instructions.fill('Use only the revised instructions.');
  const update = dialog.getByRole('button', { name: 'Update Project' });
  for (const rejected of [1, 2]) {
    await update.click();
    await expect.poll(() => writes.length).toBe(rejected);
    await expect(dialog.getByRole('alert')).toContainText(/could not confirm/i);
    await expect(dialog).not.toContainText('hidden transient details');
    await expect(instructions).toHaveValue('Use only the revised instructions.');
    await expect(name).toBeEditable();
    expect(current()).toEqual(workspace);
  }
  await update.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(draft).toHaveValue('Keep this draft.');
  expect(current().id).toBe(workspace.id);
  expect(current().instructions).toBe('Use only the revised instructions.');
  expect(writes).toHaveLength(3);
  expect(requests).toHaveLength(0);
  checkIsolation();
});

test('compact workspace keeps note drafts through a failed index and never assumes a failed list is empty', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const { requests, checkIsolation, dialog, draft } = await openEditor(page, baseURL);
  let reads = 0;
  const docs: Record<string, unknown>[] = [];
  let indexes = 0;
  let removes = 0;
  await page.route('**/rest/v1/project_documents*', async route => {
    const req = route.request();
    const params = new URL(req.url()).searchParams;
    const id = params.get('id')?.slice(3);
    if (req.method() === 'POST') {
      const body = req.postDataJSON();
      expect(body).toMatchObject({ user_id: MOCK_USER.id, project_id: workspace.id, name: 'A note', file_path: null });
      docs.push(body);
      return route.fulfill({ status: 201, body: '' });
    }
    expect(params.get('user_id')).toBe('eq.' + MOCK_USER.id);
    expect(params.get('project_id')).toBe('eq.' + workspace.id);
    if (req.method() === 'DELETE') {
      removes++;
      expect(docs[0]?.id).toBe(id);
      expect(params.get('select')).toBe('id');
      docs.splice(0, 1);
      return route.fulfill({ json: [{ id }] });
    }
    if (reads++ === 0) return route.fulfill({ status: 503, json: { message: 'hidden details' } });
    const result = docs.filter(doc => !id || doc.id === id);
    return route.fulfill({ json: result, headers: { 'content-range': result.length ? '0-0/1' : '*/0' } });
  });
  await page.route('**/rest/v1/project_document_chunks*', async route => {
    indexes++;
    const rows = route.request().postDataJSON();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ project_id: workspace.id, document_id: docs[0]?.id, content: 'Use synthetic content.' });
    if (indexes === 1) return route.fulfill({ status: 503, json: { message: 'hidden details' } });
    return route.fulfill({ status: 201, body: '' });
  });
  await dialog.getByRole('button', { name: 'Knowledge Files' }).press('Enter');
  await expect(dialog.getByRole('alert')).toContainText('Could not load');
  await expect(dialog).not.toContainText('No saved documents');
  await dialog.getByRole('button', { name: 'Retry loading documents' }).click();
  await expect(dialog).toContainText('No saved documents');
  await dialog.getByText('Add a text note').click();
  const text = dialog.getByLabel('Note content');
  await dialog.getByLabel('Note title').fill('A note');
  await text.fill('Use synthetic content.');
  await dialog.getByRole('button', { name: 'Save note' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Could not confirm');
  await expect(dialog).not.toContainText('hidden details');
  await expect(text).toHaveValue('Use synthetic content.');
  expect(removes).toBe(1);
  await dialog.getByRole('button', { name: 'Save note' }).press('Enter');
  const del = dialog.getByRole('button', { name: 'Delete A note' });
  await expect(del).toHaveCount(1);
  await dialog.getByRole('button', { name: 'Refresh list' }).click();
  await expect(del).toHaveCount(1);
  page.once('dialog', prompt => prompt.dismiss());
  await del.click();
  expect(removes).toBe(1);
  page.once('dialog', prompt => prompt.accept());
  await del.click();
  await expect(dialog).toContainText('No saved documents');
  expect(removes).toBe(2);
  expect(indexes).toBe(2);
  expect(docs).toHaveLength(0);
  expect(await dialog.locator('.project-editor').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(draft).toHaveValue('Keep this draft.');
  expect(requests).toHaveLength(0);
  checkIsolation();
});

test('workspace files round-trip exact bytes and recover after rejected metadata deletion', async ({ page, baseURL }) => {
  const { requests, checkIsolation, dialog, draft } = await openEditor(page, baseURL);
  const bytes = Buffer.from('Aperitivi • 09:30\r\nCaffè a Roma\n');
  const file = { name: 'my trip.md', buffer: bytes, mimeType: 'text/markdown' };
  const rows: Record<string, unknown>[] = [];
  let path = '';
  let recorded: Buffer | undefined;
  let attempted = 0;
  let removals = 0;
  let uploads = 0;
  let downloads = 0;
  let chunks = 0;
  await page.route('**/rest/v1/project_documents*', async route => {
    const req = route.request();
    const params = new URL(req.url()).searchParams;
    if (req.method() === 'POST') {
      const row = req.postDataJSON();
      expect(row).toMatchObject({
        user_id: MOCK_USER.id, project_id: workspace.id, file_path: path, size_bytes: bytes.length,
        name: file.name, file_type: file.mimeType, extracted_text: bytes.toString(),
      });
      expect(row.id).toBe(path.split('/')[2]);
      rows.push(row);
      return route.fulfill({ status: 201, body: '' });
    }
    expect(params.get('project_id')).toBe('eq.' + workspace.id);
    expect(params.get('user_id')).toBe('eq.' + MOCK_USER.id);
    if (params.has('id')) expect(params.get('id')).toBe('eq.' + rows[0]?.id);
    if (req.method() === 'DELETE') {
      expect(params.get('select')).toBe('id');
      expect(recorded).toBeUndefined();
      attempted++;
      if (attempted === 1) return route.fulfill({ status: 403, json: { message: 'private failure' } });
      const id = rows.shift()?.id;
      return route.fulfill({ json: [{ id }] });
    }
    return route.fulfill({ json: rows, headers: { 'content-range': rows.length ? '0-0/1' : '*/0' } });
  });
  await page.route('**/rest/v1/project_document_chunks*', async route => {
    chunks++;
    const data = route.request().postDataJSON();
    expect(data).toHaveLength(1);
    expect(data[0]).toMatchObject({ document_id: rows[0]?.id, content: bytes.toString().trim() });
    return route.fulfill({ status: 201, body: '' });
  });
  await page.route(url => url.pathname.startsWith('/storage/v1/object/project-documents'), async route => {
    const req = route.request();
    const prefix = '/storage/v1/object/project-documents';
    const url = new URL(req.url());
    if (req.method() === 'DELETE') {
      expect(url.pathname).toBe(prefix);
      expect(req.postDataJSON().prefixes).toEqual([path]);
      expect(recorded?.equals(bytes)).toBe(true);
      recorded = undefined;
      removals++;
      return route.fulfill({ json: [{ name: path }] });
    }
    if (req.method() === 'POST') {
      expect(recorded).toBeUndefined();
      expect(req.headers()['x-upsert']).toBe('false');
      const data = req.postDataBuffer()!;
      if (uploads === 0) {
        path = url.pathname.slice(prefix.length + 1);
        expect(path.split('/')).toEqual([MOCK_USER.id, workspace.id, expect.stringMatching(/^[a-f0-9-]{36}$/), 'my_trip.md']);
        expect(data.equals(bytes)).toBe(true);
      } else {
        // Storage JS encodes a backup Blob as multipart data. Check the restored payload.
        const form = await new Response(new Uint8Array(data), {
          headers: { 'content-type': req.headers()['content-type']! },
        }).formData();
        const backup = form.get('') as Blob;
        expect(Buffer.from(await backup.arrayBuffer()).equals(bytes)).toBe(true);
      }
      expect(url.pathname).toBe(prefix + '/' + path);
      recorded = Buffer.from(bytes);
      uploads++;
      return route.fulfill({ json: { Key: 'project-documents/' + path, Id: path.split('/')[2] } });
    }
    expect(req.method()).toBe('GET');
    expect(url.pathname).toBe(prefix + '/' + path);
    expect(recorded?.equals(bytes)).toBe(true);
    downloads++;
    if (downloads === 1) return route.fulfill({ status: 404, json: { message: 'private failure' } });
    return route.fulfill({ body: recorded, contentType: file.mimeType });
  });
  await dialog.getByRole('button', { name: 'Knowledge Files' }).press('Enter');
  await expect(dialog).toContainText('No saved documents');
  const chooser = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: 'Choose file' }).press('Enter');
  await (await chooser).setFiles(file);
  await dialog.getByRole('button', { name: 'Upload file' }).click();
  const download = dialog.getByRole('button', { name: 'Download ' + file.name });
  await download.press('Enter');
  await expect(dialog.getByRole('alert')).toContainText('Could not download');
  await expect(dialog).not.toContainText('private failure');
  const checkOriginal = async () => {
    const event = page.waitForEvent('download');
    await download.click();
    const output = await event;
    expect(output.suggestedFilename()).toBe(file.name);
    expect((await readFile(await output.path())).equals(bytes)).toBe(true);
  };
  await checkOriginal();
  const del = dialog.getByRole('button', { name: 'Delete ' + file.name });
  page.once('dialog', prompt => prompt.accept());
  await del.press('Enter');
  await expect(dialog.getByRole('alert')).toContainText('Could not confirm deletion');
  await expect(dialog).not.toContainText('private failure');
  expect(rows).toHaveLength(1);
  expect(uploads).toBe(2);
  await dialog.getByRole('button', { name: 'Refresh list' }).click();
  await checkOriginal();
  page.once('dialog', prompt => prompt.accept());
  await del.click();
  await expect(dialog).toContainText('No saved documents');
  expect(rows).toHaveLength(0);
  expect(recorded).toBeUndefined();
  expect({ attempted, removals, uploads, downloads, chunks }).toEqual({
    attempted: 2, removals: 2, uploads: 2, downloads: 5, chunks: 1,
  });
  await page.keyboard.press('Escape');
  await expect(draft).toHaveValue('Keep this draft.');
  expect(requests).toHaveLength(0);
  checkIsolation();
});
