// src/services/projectDocumentLibrary.ts
// F21: Persistent project file library.
// Provides durable workspace document storage, text extraction, and lifecycle management.

import type { SupabaseClient } from '@supabase/supabase-js';

export interface ProjectDocument {
  id: string;
  projectId: string;
  userId: string;
  name: string;
  filePath?: string | null;
  fileType: string;
  sizeBytes: number;
  extractedText?: string | null;
  metadata: {
    pageCount?: number;
    sheetCount?: number;
    chunkCount?: number;
    [key: string]: unknown;
  };
  createdAt: string;
  updatedAt: string;
}

export interface DocumentChunk {
  id?: string;
  documentId: string;
  projectId: string;
  userId: string;
  chunkIndex: number;
  content: string;
  tokenCount: number;
  metadata?: Record<string, unknown>;
}

function generateUuid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

const BUCKET = 'project-documents';
const MAX_FILE_BYTES = 20 * 1024 * 1024;
type ProjectScope = { userId: string; projectId: string };
type FileScope = ProjectScope & { documentId: string };

function sanitizeFileName(name: string): string {
  const safe = name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 100);
  return !safe || safe === '.' || safe === '..' ? 'document.txt' : safe;
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]+$/.test(value);
}

// Storage RLS checks the first folder. Also bind each original to its project and record.
function matchesFile(path: unknown, { userId, projectId, documentId }: FileScope): path is string {
  if (typeof path !== 'string' || !validId(projectId) || !validId(documentId)) return false;
  const parts = path.split('/');
  return parts.length === 4 && parts[0] === userId && parts[1] === projectId &&
    parts[2] === documentId && parts[3] === sanitizeFileName(parts[3]!);
}

async function owner(client: SupabaseClient, expected?: string): Promise<string> {
  const { data, error } = await client.auth.getUser();
  const id = data?.user?.id;
  if (error || !validId(id) || (expected !== undefined && id !== expected)) {
    throw new Error('Project account unavailable.');
  }
  return id;
}

// The action starts with a verified user. Between requests only check whether the
// active session changed. Each remote read and write remains subject to RLS.
async function requireSameSession(client: SupabaseClient, userId: string) {
  const { data, error } = await client.auth.getSession();
  if (error || data.session?.user.id !== userId) throw new Error('Project account changed.');
}

async function readDocument(client: SupabaseClient, documentId: string, userId: string, projectId?: string) {
  if (!validId(documentId) || (projectId !== undefined && !validId(projectId))) {
    throw new Error('Invalid document.');
  }
  let query = client.from('project_documents')
    .select('id, project_id, user_id, file_path, size_bytes, file_type')
    .eq('id', documentId).eq('user_id', userId);
  if (projectId !== undefined) query = query.eq('project_id', projectId);
  const { data, error } = await query;
  await requireSameSession(client, userId);
  const row = data?.[0];
  if (error || !Array.isArray(data) || data.length !== 1 || row?.id !== documentId ||
      row.user_id !== userId || !validId(row.project_id) ||
      (projectId !== undefined && row.project_id !== projectId) ||
      (row.file_path !== null && !matchesFile(row.file_path, { userId, projectId: row.project_id, documentId }))) {
    throw new Error('Document unavailable.');
  }
  return {
    projectId: row.project_id as string,
    path: row.file_path as string | null,
    size: Number(row.size_bytes),
    type: String(row.file_type || 'application/octet-stream'),
  };
}

/** Bounded, overlapping search windows. Avoid cutting a Unicode pair at either edge. */
export function chunkDocumentText(
  text: string,
  options: { chunkSize?: number; overlap?: number } = {},
): string[] {
  const width = options.chunkSize ?? 1500;
  const overlap = options.overlap ?? Math.min(200, Math.floor(width / 5));
  if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(overlap) || overlap < 0 || overlap >= width) {
    throw new RangeError('Chunk size must exceed the non-negative overlap.');
  }

  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + width, text.length);
    if (end < text.length) {
      const part = text.slice(start, end);
      const lastBreak = Math.max(part.lastIndexOf('\n'), part.lastIndexOf(' '));
      if (lastBreak > width * 0.6 && lastBreak >= overlap) end = start + lastBreak + 1;
      if (/[\uDC00-\uDFFF]/.test(text.charAt(end))) end += end === start + 1 ? 1 : -1;
    }
    const content = text.slice(start, end).trim();
    if (content) chunks.push(content);
    if (end >= text.length) break;
    start = Math.max(start + 1, end - overlap);
    if (/[\uDC00-\uDFFF]/.test(text.charAt(start))) start++;
  }
  return chunks;
}

export async function listProjectDocuments(
  client: SupabaseClient,
  projectId: string,
  expectedUserId?: string,
): Promise<ProjectDocument[]> {
  const userId = await owner(client, expectedUserId);
  if (!validId(projectId)) throw new Error('Project unavailable.');
  const documents = new Map<string, ProjectDocument>();
  // PostgREST may cap the result even without a client-side limit.
  for (;;) {
    let query = client.from('project_documents')
      .select('id, project_id, user_id, name, file_path, file_type, size_bytes, metadata, created_at, updated_at', { count: 'exact' })
      .eq('project_id', projectId).eq('user_id', userId)
      .order('created_at', { ascending: false }).order('id');
    if (documents.size) query = query.range(documents.size, documents.size + 999);
    const { data, error, count } = await query;
    await requireSameSession(client, userId);
    if (error || !Array.isArray(data)) throw new Error('Could not load project documents.');
    for (const row of data) {
      if (row?.user_id !== userId || row.project_id !== projectId || !validId(row.id) || documents.has(row.id) ||
          (row.file_path != null && !matchesFile(row.file_path, { userId, projectId, documentId: row.id }))) {
        throw new Error('Could not verify project documents.');
      }
      documents.set(row.id, {
        id: row.id, projectId, userId, name: String(row.name),
        filePath: row.file_path ?? null,
        fileType: String(row.file_type || 'text/plain'),
        sizeBytes: Number(row.size_bytes || 0),
        metadata: row.metadata || {},
        createdAt: String(row.created_at),
        updatedAt: String(row.updated_at),
      });
    }
    if (count == null || documents.size === count) return [...documents.values()];
    if (!data.length || documents.size > count) throw new Error('Project document list changed.');
  }
}

async function removeOriginal(client: SupabaseClient, path: string): Promise<boolean> {
  const { data, error } = await client.storage.from(BUCKET).remove([path]);
  return !error && Array.isArray(data) && data.length === 1 && data[0]?.name === path;
}

async function removeRow(client: SupabaseClient, { userId, projectId, documentId }: FileScope) {
  const { data, error } = await client.from('project_documents').delete()
    .eq('id', documentId).eq('user_id', userId).eq('project_id', projectId).select('id');
  return !error && Array.isArray(data) && data.length === 1 && data[0]?.id === documentId;
}

async function uploadOriginal(
  client: SupabaseClient, path: string, bytes: Blob | Uint8Array | ArrayBuffer | string, contentType: string,
): Promise<boolean> {
  const { data, error } = await client.storage.from(BUCKET).upload(path, bytes, { contentType, upsert: false });
  return !error && data?.path === path && data.fullPath === `${BUCKET}/${path}`;
}

// Only compensate the fresh ID created here. Keep its original if the row may still exist.
async function undoAdd(client: SupabaseClient, scope: FileScope, created: boolean, path: string | null) {
  try {
    await requireSameSession(client, scope.userId);
    if (created && !await removeRow(client, scope)) return false;
    if (!path) return true;
    await requireSameSession(client, scope.userId);
    return await removeOriginal(client, path);
  } catch {
    return false;
  }
}

/** Save the original, document and indexed chunks once, in that order. */
export async function addProjectDocument(
  client: SupabaseClient,
  options: {
    projectId: string;
    userId?: string;
    name: string;
    fileType?: string;
    sizeBytes?: number;
    extractedText: string;
    fileBytes?: Blob | Uint8Array | ArrayBuffer | string;
    metadata?: Record<string, unknown>;
  },
): Promise<{ success: boolean; document?: ProjectDocument; error?: string }> {
  const { projectId, fileBytes, extractedText } = options;
  const name = options.name.trim();
  const fileType = options.fileType || 'text/plain';
  const uncertain = 'Could not confirm the document save. Review the project files before trying again.';
  if (!validId(projectId) || !name || !extractedText.trim() || name.includes('\0') || extractedText.includes('\0')) {
    return { success: false, error: 'A name and readable document text are required.' };
  }
  const source = fileBytes ?? extractedText;
  const sizeBytes = typeof source === 'string' ? new TextEncoder().encode(source).byteLength :
    source instanceof Blob ? source.size : source.byteLength;
  if (fileBytes !== undefined && (sizeBytes > MAX_FILE_BYTES || (options.sizeBytes ?? 0) > MAX_FILE_BYTES)) {
    return { success: false, error: 'File exceeds the 20 MiB project limit.' };
  }

  try {
    const userId = await owner(client, options.userId);
    const id = generateUuid();
    const scope = { userId, projectId, documentId: id };
    const chunks = chunkDocumentText(extractedText);
    const metadata = { ...options.metadata, chunkCount: chunks.length, charCount: extractedText.length, status: 'ready' };
    let filePath: string | null = null;

    if (fileBytes !== undefined) {
      // The bucket checks the user folder only. Verify project membership before sending any bytes.
      const { data, error } = await client.from('projects').select('id, user_id')
        .eq('id', projectId).eq('user_id', userId);
      if (error || data?.length !== 1 || data[0]?.id !== projectId || data[0]?.user_id !== userId) {
        return { success: false, error: 'Project unavailable.' };
      }
      await requireSameSession(client, userId);
      filePath = `${userId}/${projectId}/${id}/${sanitizeFileName(name)}`;
      if (!await uploadOriginal(client, filePath, fileBytes, fileType)) {
        return { success: false, error: uncertain };
      }
      await requireSameSession(client, userId);
    }

    const record = await client.from('project_documents').insert({
      id, project_id: projectId, user_id: userId, name, file_path: filePath,
      file_type: fileType, size_bytes: sizeBytes, extracted_text: extractedText, metadata,
    });
    if (record.error) {
      // A timeout or gateway failure may follow a committed insert. Only clean
      // up on a definite rejection, never on an ambiguous server response.
      const rejected = record.status >= 400 && record.status < 500 && ![408, 499].includes(record.status);
      if (!rejected) return { success: false, error: uncertain };
      const cleared = !filePath || await undoAdd(client, scope, false, filePath);
      return { success: false, error: cleared ? 'Could not save the document.' : uncertain };
    }

    try {
      await requireSameSession(client, userId);
      const rows = chunks.map((content, idx) => ({
        id: generateUuid(),
        document_id: id,
        project_id: projectId,
        user_id: userId,
        chunk_index: idx,
        content,
        token_count: Math.ceil(content.length / 4),
        metadata: {
          docName: name, chunkIndex: idx, totalChunks: chunks.length,
          ...(options.metadata?.pageNumber ? { pageNumber: options.metadata.pageNumber } : {}),
        },
      }));
      const { error } = await client.from('project_document_chunks').insert(rows);
      if (error) throw new Error('Index unavailable.');
    } catch {
      const cleared = await undoAdd(client, scope, true, filePath);
      return {
        success: false,
        error: cleared ? 'Document chunk indexing failed.' :
          'Document chunk indexing failed. Cleanup could not be confirmed. Review the project files.',
      };
    }

    await requireSameSession(client, userId);
    const now = new Date().toISOString();
    return {
      success: true,
      document: {
        id, projectId, userId, name, filePath, fileType, sizeBytes, extractedText, metadata, createdAt: now, updatedAt: now,
      },
    };
  } catch {
    return { success: false, error: uncertain };
  }
}

async function original(client: SupabaseClient, path: string, size: number, userId: string): Promise<Blob> {
  if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_FILE_BYTES) throw new Error('Invalid document size.');
  const { data, error } = await client.storage.from(BUCKET).download(path, {}, { cache: 'no-store' });
  if (error || !data || data.size !== size) throw new Error('Original unavailable.');
  await requireSameSession(client, userId);
  return data;
}

export async function downloadProjectDocumentFile(
  client: SupabaseClient,
  filePath: string,
  scope?: FileScope,
): Promise<{ data: Blob | null; error?: string }> {
  try {
    const userId = await owner(client, scope?.userId);
    const [, projectId, documentId] = filePath.split('/');
    if (projectId && documentId && matchesFile(filePath, scope ?? { userId, projectId, documentId })) {
      const doc = await readDocument(client, documentId, userId, projectId);
      if (doc.path === filePath) return { data: await original(client, filePath, doc.size, userId) };
    }
  } catch {
    // Keep server details out of the caller's error message.
  }
  return { data: null, error: 'Could not download the original document.' };
}

/** Chunks cascade from the row. Storage and PostgREST do not share a transaction. */
export async function deleteProjectDocument(
  client: SupabaseClient,
  documentId: string,
  scope?: ProjectScope,
): Promise<boolean> {
  try {
    const userId = await owner(client, scope?.userId);
    const doc = await readDocument(client, documentId, userId, scope?.projectId);
    // Keep the bounded backup only in memory, until the metadata deletion is confirmed.
    const backup = doc.path ? await original(client, doc.path, doc.size, userId) : null;
    if (doc.path && !await removeOriginal(client, doc.path)) return false;
    try {
      await requireSameSession(client, userId);
      if (await removeRow(client, { userId, projectId: doc.projectId, documentId })) return true;
    } catch {
      // A transport error leaves the row's status unknown. Never repeat the delete.
    }
    if (doc.path && backup) {
      await requireSameSession(client, userId);
      const current = await readDocument(client, documentId, userId, doc.projectId);
      if (current.path === doc.path) await uploadOriginal(client, doc.path, backup, doc.type);
    }
  } catch {
    // Failure at any stage must leave the document visible for review.
  }
  return false;
}
