// @vitest-environment node
import { createClient, type Session, type User } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';
import {
  addProjectDocument, chunkDocumentText, deleteProjectDocument,
  downloadProjectDocumentFile, listProjectDocuments,
} from './projectDocumentLibrary';

const userId = '11111111-1111-4111-8111-111111111111';
const projectId = '22222222-2222-4222-8222-222222222222';
const documentId = '33333333-3333-4333-8333-333333333333';
const scope = { userId, projectId, documentId };
const file = [userId, projectId, documentId, 'notes.txt'].join('/');
const row = { id: documentId, user_id: userId, project_id: projectId, file_path: file, name: 'notes.txt',
  file_type: 'text/plain', size_bytes: 5, metadata: {}, created_at: '2026-12-01', updated_at: '2026-12-01' };
const note = { userId, projectId, name: 'Notes', extractedText: 'café' };
const upload = { ...note, name: 'Report β.txt', fileBytes: new Uint8Array([1, 2, 3]), fileType: 'text/plain' };
const bucket = '/storage/v1/object/project-documents';
const post = '/rest/v1/project_documents';
const chunks = '/rest/v1/project_document_chunks';
const json = (value: unknown, status = 200) => Response.json(value, { status });
const denied = () => json({ message: 'internal fixture diagnostic' }, 403);

type Call = { method: string; path: string; params: URLSearchParams; body: unknown; headers: Headers };

// Exercise the installed Supabase clients and wire formats. No real credentials or network.
function fixture(handle?: (call: Call) => Response | undefined) {
  let owner = userId;
  const calls: Call[] = [];
  const client = createClient('https://documents.invalid', 'synthetic-public-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async (input, init) => {
      const { pathname: path, searchParams: params } = new URL(String(input));
      const method = init?.method || 'GET';
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body;
      const call = { method, path, params, body, headers: new Headers(init?.headers) };
      calls.push(call);
      const response = handle?.(call);
      if (response) return response;
      if (path === '/rest/v1/projects' && method === 'GET') return json([{ id: projectId, user_id: userId }]);
      if (path === post && method === 'GET') return json([row]);
      if (path === post && method === 'DELETE') return json([{ id: params.get('id')?.slice(3) }]);
      if ([post, chunks].includes(path) && method === 'POST') return new Response(null, { status: 201 });
      if (path === bucket && method === 'DELETE') return json([{ name: body.prefixes[0] }]);
      if (path === bucket + '/' + file && method === 'GET') return new Response('hello');
      if (path.startsWith(bucket + '/') && method === 'POST') return json({ Key: path.slice('/storage/v1/object/'.length), Id: 'file-id' });
      return denied();
    } },
  });
  vi.spyOn(client.auth, 'getUser').mockImplementation(async () => ({ data: { user: { id: owner } as User }, error: null }));
  vi.spyOn(client.auth, 'getSession').mockImplementation(async () => ({
    data: { session: { user: { id: owner }, access_token: 'synthetic-user' } as Session }, error: null,
  }));
  return { client, calls, switchAccount: () => { owner = 'second-owner'; } };
}

describe('project document indexing', () => {
  it('stops after the last chunk and respects a zero overlap', () => {
    expect(chunkDocumentText('abcdefghij', { chunkSize: 4, overlap: 0 })).toEqual(['abcd', 'efgh', 'ij']);
    expect(chunkDocumentText('a'.repeat(1600)).map(text => text.length)).toEqual([1500, 300]);
  });

  it('keeps UTF-16 pairs whole at both edges of overlapping chunks', () => {
    const result = chunkDocumentText('abc🌲de🌲f', { chunkSize: 4, overlap: 1 });
    expect(result.join('')).toContain('🌲');
    for (const text of result) expect(new TextDecoder().decode(new TextEncoder().encode(text))).toBe(text);
  });

  it('stores UTF-8 note sizes and owned chunks without any Storage request', async () => {
    const { client, calls } = fixture();
    const result = await addProjectDocument(client, note);
    expect(result.document).toMatchObject({ userId, projectId, filePath: null, sizeBytes: 5 });
    expect(calls.map(c => c.path)).toEqual([post, chunks]);
    expect(calls[0]?.body).toMatchObject({ size_bytes: 5, file_path: null });
    expect(calls[1]?.body).toMatchObject([{ user_id: userId, project_id: projectId, document_id: result.document?.id, content: 'café' }]);
  });

  it('verifies project ownership before uploading original bytes without overwrite', async () => {
    const { client, calls } = fixture();
    const result = await addProjectDocument(client, upload);
    expect(result.success).toBe(true);
    expect(calls.map(c => c.path)).toEqual(['/rest/v1/projects', bucket + '/' + result.document?.filePath, post, chunks]);
    expect(calls[1]?.headers.get('x-upsert')).toBe('false');
    expect(calls[1]?.body).toEqual(upload.fileBytes);
    expect(result.document?.filePath).toBe([userId, projectId, result.document?.id, 'Report__.txt'].join('/'));
    expect(result.document?.sizeBytes).toBe(3);
  });

  it('refuses stale projects, oversized files and invalid notes before writing', async () => {
    const { client, calls } = fixture(() => json([]));
    for (const options of [upload, { ...upload, sizeBytes: 20 * 1024 * 1024 + 1 }, { ...note, name: '  ' },
      { ...note, extractedText: '  ' }, { ...note, extractedText: 'bad\u0000data' }]) {
      expect((await addProjectDocument(client, options)).success).toBe(false);
    }
    expect(calls.map(c => c.method)).toEqual(['GET']);
  });

  it.each([post, chunks])('compensates a denied %s write once, without exposing server text', async path => {
    const { client, calls } = fixture(c => c.path === path && c.method === 'POST' ? denied() : undefined);
    const result = await addProjectDocument(client, upload);
    expect(result.success).toBe(false);
    expect(result.error).not.toContain('internal fixture diagnostic');
    const original = calls.find(c => c.path.startsWith(bucket + '/'))!;
    expect(calls.filter(c => c.method === 'DELETE').map(c => c.path)).toEqual(path === post ? [bucket] : [post, bucket]);
    expect(calls.find(c => c.path === bucket)?.body).toEqual({ prefixes: [original.path.slice(bucket.length + 1)] });
  });

  it('reports incomplete cleanup and never duplicates writes after a failed index', async () => {
    const { client, calls } = fixture(c => c.path === chunks || c.path === bucket ? denied() : undefined);
    const result = await addProjectDocument(client, upload);
    expect(result).toMatchObject({ success: false, error: expect.stringMatching(/partial|clean.?up|review/i) });
    expect(calls.filter(c => c.path === chunks)).toHaveLength(1);
    expect(calls.filter(c => c.path === bucket)).toHaveLength(1);
  });

  it('preserves the original if the new row could not be removed after indexing failed', async () => {
    const { client, calls } = fixture(c => c.path === chunks || c.method === 'DELETE' ? denied() : undefined);
    expect((await addProjectDocument(client, upload)).error).toMatch(/cleanup/i);
    expect(calls.filter(c => c.method === 'DELETE').map(c => c.path)).toEqual([post]);
  });

  it('requires a single matching rollback receipt before removing the uploaded file', async () => {
    for (const receipt of [null, [], [{ id: 'another' }], [{ id: 'one' }, { id: 'two' }]]) {
      const { client, calls } = fixture(c => {
        if (c.path === chunks) return denied();
        if (c.path === post && c.method === 'DELETE') return receipt ? json(receipt) : new Response(null, { status: 204 });
        return undefined;
      });
      const result = await addProjectDocument(client, upload);
      expect(result).toMatchObject({ success: false, error: expect.stringMatching(/cleanup/i) });
      const deletes = calls.filter(c => c.method === 'DELETE');
      expect(deletes.map(c => c.path)).toEqual([post]);
      expect(deletes[0]?.params.get('select')).toBe('id');
    }
  });

  it('does not retry or erase an original after a lost metadata response', async () => {
    const { client, calls } = fixture(c => {
      if (c.path === post && c.method === 'POST') throw new TypeError('lost response');
      return undefined;
    });
    const result = await addProjectDocument(client, upload);
    expect(result).toMatchObject({ success: false, error: expect.stringMatching(/review/i) });
    expect(calls.map(c => c.method)).toEqual(['GET', 'POST', 'POST']);
  });

  it.each([408, 500, 503, 504])('preserves the original on ambiguous metadata response %i', async status => {
    const { client, calls } = fixture(c => c.path === post && c.method === 'POST'
      ? json({ message: 'internal fixture diagnostic' }, status) : undefined);
    const result = await addProjectDocument(client, upload);
    expect(result.success).toBe(false);
    expect(calls.map(c => c.method)).toEqual(['GET', 'POST', 'POST']);
    expect(result.error).toMatch(/review/i);
  });

  it('requires the acknowledged Storage key to match the newly uploaded object', async () => {
    const { client, calls } = fixture(c => c.path.startsWith(bucket) ? json({ Key: 'unrelated', Id: 'other' }) : undefined);
    expect((await addProjectDocument(client, upload)).success).toBe(false);
    expect(calls.map(c => c.method)).toEqual(['GET', 'POST']);
  });
});

describe('project document membership', () => {
  it('keeps an empty library distinct from a denied or mismatched response', async () => {
    const empty = fixture(() => json([]));
    await expect(listProjectDocuments(empty.client, projectId, userId)).resolves.toEqual([]);
    for (const response of [denied(), json([{ ...row, user_id: 'other' }]), json([{ ...row, project_id: 'other' }])]) {
      await expect(listProjectDocuments(fixture(() => response).client, projectId, userId)).rejects.toThrow();
    }
    const { calls, client } = fixture();
    expect(await listProjectDocuments(client, projectId, userId)).toMatchObject([{ userId, projectId, filePath: file }]);
    expect(calls[0]?.params.get('user_id')).toBe('eq.' + userId);
    expect(calls[0]?.params.get('project_id')).toBe('eq.' + projectId);
  });

  it('loads all owned rows when PostgREST caps the first response', async () => {
    const { client, calls } = fixture(c => {
      const next = c.params.get('offset') === '1';
      return Response.json(next ? [{ ...row, id: 'second', file_path: null }] : [row], {
        status: 206, headers: { 'Content-Range': next ? '1-1/2' : '0-0/2' },
      });
    });
    const docs = await listProjectDocuments(client, projectId, userId);
    expect(docs.map(d => d.id)).toEqual([documentId, 'second']);
    expect(calls.map(c => c.params.get('user_id'))).toEqual(['eq.' + userId, 'eq.' + userId]);
  });

  it('blocks all work under a stale account and ignores late list or file responses', async () => {
    const stale = fixture();
    stale.switchAccount();
    expect((await addProjectDocument(stale.client, upload)).success).toBe(false);
    expect(await deleteProjectDocument(stale.client, documentId, scope)).toBe(false);
    expect((await downloadProjectDocumentFile(stale.client, file, scope)).data).toBeNull();
    await expect(listProjectDocuments(stale.client, projectId, userId)).rejects.toThrow();
    expect(stale.calls).toEqual([]);
    const late = fixture(c => { if (c.path.startsWith(bucket)) late.switchAccount(); return undefined; });
    expect((await downloadProjectDocumentFile(late.client, file, scope)).data).toBeNull();
    const listed = fixture(() => { listed.switchAccount(); return undefined; });
    await expect(listProjectDocuments(listed.client, projectId, userId)).rejects.toThrow();
  });

  it('does not transfer file bytes after an account change during a membership check', async () => {
    for (const action of ['upload', 'download', 'delete']) {
      const f = fixture(() => { f.switchAccount(); return undefined; });
      if (action === 'upload') expect((await addProjectDocument(f.client, upload)).success).toBe(false);
      if (action === 'download') expect((await downloadProjectDocumentFile(f.client, file, scope)).data).toBeNull();
      if (action === 'delete') expect(await deleteProjectDocument(f.client, documentId, scope)).toBe(false);
      expect(f.calls.map(c => c.method)).toEqual(['GET']);
    }
  });

  it('does not discard the original if the in-memory backup is incomplete', async () => {
    const { client, calls } = fixture(c => c.path.startsWith(bucket + '/') ? new Response('he') : undefined);
    expect(await deleteProjectDocument(client, documentId, scope)).toBe(false);
    expect(calls.map(c => c.method)).toEqual(['GET', 'GET']);
  });

  it.each(['', 'he', 'extra bytes'])('rejects an incomplete or wrong-sized 200 download (%j)', async body => {
    const { client, calls } = fixture(c => c.path.startsWith(bucket + '/') ? new Response(body) : undefined);
    const result = await downloadProjectDocumentFile(client, file, scope);
    expect(result.data).toBeNull();
    expect(result.error).toMatch(/download/i);
    expect(calls.map(c => c.method)).toEqual(['GET', 'GET']);
  });

  it.each(['other/project/doc/file', file.replace(documentId, 'other'), file.replace(projectId, 'other'),
    file.replace('notes.txt', '..'), file.replace('notes.txt', 'a/b')])('rejects an unrelated file path %s', async path => {
    const { client, calls } = fixture(() => json([{ ...row, file_path: path }]));
    expect((await downloadProjectDocumentFile(client, path, scope)).data).toBeNull();
    expect(await deleteProjectDocument(client, documentId, scope)).toBe(false);
    expect(calls.every(c => c.method === 'GET' && c.path === post)).toBe(true);
  });

  it('downloads only an exact match to a stored original', async () => {
    const { client, calls } = fixture();
    const result = await downloadProjectDocumentFile(client, file, scope);
    expect(await result.data?.text()).toBe('hello');
    expect(calls.map(c => c.path)).toEqual([post, bucket + '/' + file]);
    const other = fixture();
    expect((await downloadProjectDocumentFile(other.client, file.replace('notes', 'wrong'), scope)).data).toBeNull();
    expect(other.calls.map(c => c.path)).toEqual([post]);
  });

  it('aborts before mutation on lookup errors, non-membership or unavailable originals', async () => {
    for (const response of [denied(), json([]), json([{ ...row, id: 'another' }]), json([{ ...row, user_id: 'another' }])]) {
      const { client, calls } = fixture(() => response);
      expect(await deleteProjectDocument(client, documentId, scope)).toBe(false);
      expect(calls.map(c => c.method)).toEqual(['GET']);
    }
    const { client, calls } = fixture(c => c.path.startsWith(bucket) ? denied() : undefined);
    expect(await deleteProjectDocument(client, documentId, scope)).toBe(false);
    expect(calls.every(c => c.method === 'GET')).toBe(true);
  });

  it('requires an acknowledged row deletion and a matching storage removal', async () => {
    const { client, calls } = fixture();
    expect(await deleteProjectDocument(client, documentId, scope)).toBe(true);
    expect(calls.map(c => c.method)).toEqual(['GET', 'GET', 'DELETE', 'DELETE']);
    expect(calls[2]?.body).toEqual({ prefixes: [file] });
    expect(calls[3]?.params.get('id')).toBe('eq.' + documentId);
    expect(calls[3]?.params.get('user_id')).toBe('eq.' + userId);
    expect(calls[3]?.params.get('project_id')).toBe('eq.' + projectId);
    const missing = fixture(c => c.method === 'GET' ? json([{ ...row, file_path: null }]) : json([]));
    expect(await deleteProjectDocument(missing.client, documentId, scope)).toBe(false);
  });

  it('keeps the database row when Storage reports no removal or a different file', async () => {
    for (const receipt of [[], [{ name: 'different' }]]) {
      const { client, calls } = fixture(c => c.path === bucket ? json(receipt) : undefined);
      expect(await deleteProjectDocument(client, documentId, scope)).toBe(false);
      expect(calls.filter(c => c.method === 'DELETE').map(c => c.path)).toEqual([bucket]);
    }
  });

  it('restores the original without overwrite if the owned row survives a failed deletion', async () => {
    const { client, calls } = fixture(c => c.path === post && c.method === 'DELETE' ? denied() : undefined);
    expect(await deleteProjectDocument(client, documentId, scope)).toBe(false);
    expect(calls.map(c => c.method)).toEqual(['GET', 'GET', 'DELETE', 'DELETE', 'GET', 'POST']);
    expect(calls[5]?.path).toBe(bucket + '/' + file);
    expect(calls[5]?.headers.get('x-upsert')).toBe('false');
    expect(await ((calls[5]?.body as FormData).get('') as Blob).text()).toBe('hello');
  });

  it('does not resurrect a file when a lost delete response is followed by a missing row', async () => {
    let removed = false;
    const { client, calls } = fixture(c => {
      if (c.path === post && c.method === 'DELETE') {
        removed = true;
        throw new TypeError('lost response');
      }
      if (c.path === post && removed) return json([]);
      return undefined;
    });
    expect(await deleteProjectDocument(client, documentId, scope)).toBe(false);
    expect(calls.map(c => c.method)).toEqual(['GET', 'GET', 'DELETE', 'DELETE', 'GET']);
  });
});
