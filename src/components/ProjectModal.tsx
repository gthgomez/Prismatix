// src/components/ProjectModal.tsx
// F09: Create/edit project workspaces with scoped instructions.

import React, { useState, useEffect, useRef } from 'react';
import { WorkspaceDialog } from './WorkspaceDialog';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  createProject,
  updateProject,
  type Project,
} from '../services/projectService';
import {
  listProjectDocuments,
  addProjectDocument,
  deleteProjectDocument,
  downloadProjectDocumentFile,
  type ProjectDocument,
} from '../services/projectDocumentLibrary';
import { parseDocumentFile } from '../utils/documentParsers';
import '../styles/KnowledgeWorkspace.css';

interface ProjectModalProps {
  client: SupabaseClient;
  userId?: string;
  isOpen: boolean;
  initialProject?: Project | null;
  onClose: () => void;
  onSaved: (project: Project) => void;
}

const MAX_INSTRUCTIONS_LENGTH = 12000;

export function ProjectModal({ isOpen, ...props }: ProjectModalProps) {
  return isOpen ? <ProjectEditor key={props.initialProject?.id ?? 'new'} {...props} /> : null;
}

function ProjectEditor({ client, userId, initialProject, onClose, onSaved }: Omit<ProjectModalProps, 'isOpen'>) {
  const [name, setName] = useState(initialProject?.name ?? '');
  const [description, setDescription] = useState(initialProject?.description ?? '');
  const [instructions, setInstructions] = useState(initialProject?.instructions ?? '');
  const [view, setView] = useState<'settings' | 'documents'>('settings');
  const [documents, setDocuments] = useState<ProjectDocument[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [note, setNote] = useState('');
  const [title, setTitle] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const mounted = useRef(false);
  const locked = useRef(false);
  const feedback = useRef<HTMLDivElement>(null);
  const chooseFile = useRef<HTMLInputElement>(null);
  const busy = Boolean(pending);
  const projectId = initialProject?.id;
  const filesDirty = Boolean(note || title || file);
  const dirty = filesDirty || name !== (initialProject?.name ?? '') ||
    description !== (initialProject?.description ?? '') || instructions !== (initialProject?.instructions ?? '');

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (error) feedback.current?.scrollIntoView?.({ block: 'nearest' });
  }, [error]);
  useEffect(() => {
    if (view !== 'documents' || !projectId || !userId || documents) return;
    let current = true;
    setLoadFailed(false);
    void listProjectDocuments(client, projectId, userId).then(rows => {
      if (current) setDocuments(rows);
    }).catch(() => {
      if (current) setLoadFailed(true);
    });
    return () => { current = false; };
  }, [client, projectId, userId, documents, view, attempt]);

  const dismiss = () => {
    if (!locked.current && (!dirty || window.confirm('Discard your unsaved project changes?'))) onClose();
  };

  const perform = async (progress: string, failure: string, operation: () => Promise<void>) => {
    if (locked.current) return;
    if (!userId) {
      setError('Sign in again to use this workspace.');
      return;
    }
    locked.current = true;
    setPending(progress);
    setError('');
    setNotice('');
    try {
      await operation();
    } catch {
      if (mounted.current) setError(failure);
    } finally {
      locked.current = false;
      if (mounted.current) setPending(null);
    }
  };

  const save = (event: React.FormEvent) => {
    event.preventDefault();
    if (!name.trim() || busy) return;
    if (filesDirty && !window.confirm('Save the workspace and discard your unsaved note or file selection?')) return;
    const fields = { name: name.trim(), description: description.trim(), instructions: instructions.trim() };
    void perform('Saving…', 'Could not confirm the project save. Your edits are still here. Check the project list before trying again.', async () => {
      const saved = projectId
        ? await updateProject(client, projectId, fields, userId)
        : await createProject(client, fields, userId);
      if (!mounted.current) return;
      onSaved(saved);
      onClose();
    });
  };

  const selectFile = (event: React.ChangeEvent<HTMLInputElement>) => {
    const next = event.target.files?.[0];
    event.target.value = '';
    if (!next || busy) return;
    setNotice('');
    setError('');
    if (next.size > 20 * 1024 * 1024 || !next.size) {
      setError('Choose a nonempty file up to 20 MB.');
      return;
    }
    if (!/\.(txt|md|pdf|docx|xlsx)$/i.test(next.name)) {
      setError('Choose a TXT, Markdown, PDF, DOCX or XLSX file.');
      return;
    }
    setFile(next);
  };

  const add = (kind: 'file' | 'note') => {
    if (!projectId || !userId || !documents || busy) return;
    const original = kind === 'file' ? file : null;
    const docName = original?.name ?? title.trim();
    if (!docName || (kind === 'file' ? !original : !note.trim())) return;
    void perform('Saving to this workspace…', 'Could not confirm the new document. Your selection is still here. Refresh the list before trying again.', async () => {
      let text = note.trim();
      let metadata: Record<string, unknown> = {};
      if (original) {
        if (/\.(pdf|docx|xlsx)$/i.test(original.name)) {
          const parsed = await parseDocumentFile(original);
          text = parsed.text;
          metadata = parsed.metadata ?? {};
        } else {
          text = await original.text();
        }
      }
      if (!text.trim()) {
        setError('No readable text found. Try a different document.');
        return;
      }
      const fileBytes = await original?.arrayBuffer();
      if (!mounted.current) return;
      const result = await addProjectDocument(client, {
        userId, projectId, name: docName, extractedText: text, metadata, fileBytes,
        fileType: original?.type || (original ? 'application/octet-stream' : 'text/plain'),
        sizeBytes: original?.size ?? new Blob([text]).size,
      });
      const doc = result.document;
      if (!result.success || !doc || doc.userId !== userId || doc.projectId !== projectId) {
        throw new Error('missing_document');
      }
      if (!mounted.current) return;
      setDocuments(previous => [doc, ...(previous ?? [])]);
      if (original) setFile(null);
      else { setTitle(''); setNote(''); }
      setNotice('Saved to this workspace.');
    });
  };

  const download = (doc: ProjectDocument) => {
    const path = doc.filePath;
    if (!path || !userId || !projectId) return;
    void perform('Preparing download…', 'Could not download the original. Refresh the list and try again.', async () => {
      const { data, error } = await downloadProjectDocumentFile(client, path, { userId, projectId, documentId: doc.id });
      if (!mounted.current) return;
      if (error || !data) throw new Error('missing_original');
      const url = URL.createObjectURL(data);
      const a = document.createElement('a');
      a.href = url;
      a.download = doc.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice('Download started.');
    });
  };

  const remove = (doc: ProjectDocument) => {
    if (busy || !userId || !projectId ||
        !window.confirm(`Delete “${doc.name}” and its stored content from this workspace?`)) return;
    void perform('Deleting…', 'Could not confirm deletion. Refresh the list and check the original before retrying.', async () => {
      if (!await deleteProjectDocument(client, doc.id, { userId, projectId })) throw new Error('delete_failed');
      if (!mounted.current) return;
      setDocuments(previous => previous?.filter(item => item.id !== doc.id) ?? null);
      setNotice('Document removed.');
    });
  };

  const refresh = () => {
    if (busy) return;
    setError('');
    setNotice('');
    setDocuments(null);
    setAttempt(value => value + 1);
  };
  const changeView = (next: typeof view) => {
    if (busy || next === view) return;
    setView(next);
    setError('');
    setNotice('');
  };

  return (
    <WorkspaceDialog label={initialProject ? 'Edit Project' : 'New Project'} onClose={dismiss} returnTo='history'>
      <div className='knowledge-modal-card project-editor'>
        <div className='knowledge-modal-header'>
          <h2>{initialProject ? 'Edit Project Workspace' : 'New Project Workspace'}</h2>
          <button
            type='button'
            className='btn-secondary'
            aria-label='Close project dialog'
            onClick={dismiss}
            disabled={busy}
          >×</button>
        </div>

        {initialProject && (
          <div className='project-views' role='group' aria-label='Workspace views'>
            <button type='button' disabled={busy} aria-pressed={view === 'settings'}
              onClick={() => changeView('settings')}>Workspace Settings</button>
            <button type='button' disabled={busy} aria-pressed={view === 'documents'}
              onClick={() => changeView('documents')}>Knowledge Files</button>
          </div>
        )}
        <div ref={feedback} className='project-feedback'>
          {error && <div className='project-error' role='alert'>{error}</div>}
          <span role='status'>{pending ?? notice}</span>
        </div>
        {view === 'settings' ? (
          <form onSubmit={save} aria-busy={busy}>
            <div className='knowledge-modal-body'>
              <div className='form-group'>
                <label htmlFor='project-name'>Project Name *</label>
                <input
                  id='project-name'
                  type='text'
                  placeholder='e.g. Mobile App Refactor'
                  value={name}
                  readOnly={busy}
                  onChange={event => setName(event.target.value)}
                  maxLength={100}
                  data-initial-focus
                  required
                />
              </div>
              <div className='form-group'>
                <label htmlFor='project-desc'>Description (optional)</label>
                <input
                  id='project-desc'
                  type='text'
                  placeholder='Brief description of this workspace'
                  value={description}
                  readOnly={busy}
                  onChange={event => setDescription(event.target.value)}
                  maxLength={250}
                />
              </div>
              <div className='form-group'>
                <label htmlFor='project-instructions'>Scoped System Instructions</label>
                <textarea
                  id='project-instructions'
                  rows={5}
                  placeholder='e.g. Use TypeScript with strict typing.'
                  value={instructions}
                  readOnly={busy}
                  maxLength={MAX_INSTRUCTIONS_LENGTH}
                  aria-describedby='workspace-instructions-help'
                  onChange={event => setInstructions(event.target.value)}
                />
                <small id='workspace-instructions-help'>These instructions go to the selected provider with every prompt in this workspace.</small>
                <div className='instructions-counter'>{instructions.length} / {MAX_INSTRUCTIONS_LENGTH} characters</div>
              </div>
            </div>
            <div className='knowledge-modal-footer'>
              <button type='button' className='btn-secondary' onClick={dismiss} disabled={busy}>Cancel</button>
              <button type='submit' className='btn-primary' disabled={busy || !name.trim()}>
                {busy ? 'Saving…' : initialProject ? 'Update Project' : 'Create Project'}
              </button>
            </div>
          </form>
        ) : (
          <section className='knowledge-modal-body project-documents' aria-label='Workspace documents'>
            <h3>{initialProject?.name}</h3>
            <p>Files and notes are stored in this workspace. Matching excerpts can go to the selected provider and increase the cost of a reply.</p>
            <div className='project-file-actions'>
              <input type='file' accept='.pdf,.docx,.xlsx,.txt,.md' ref={chooseFile} hidden
                aria-label='Workspace file' onChange={selectFile} />
              <button type='button' className='btn-secondary' disabled={busy || !documents}
                onClick={() => chooseFile.current?.click()}>Choose file</button>
              <small>PDF, DOCX, XLSX, TXT or Markdown up to 20 MB</small>
            </div>
            {file && (
              <div className='project-file-actions'>
                <span>{file.name}</span>
                <button type='button' className='btn-primary' disabled={busy || !documents} onClick={() => add('file')}>Upload file</button>
                <button type='button' className='btn-secondary' disabled={busy} onClick={() => setFile(null)}>Clear selection</button>
              </div>
            )}
            <details open={Boolean(note || title) || undefined}>
              <summary>Add a text note</summary>
              <form onSubmit={event => { event.preventDefault(); add('note'); }}>
                <div className='form-group'>
                  <label htmlFor='knowledge-note-title'>Note title</label>
                  <input id='knowledge-note-title' required value={title} maxLength={200}
                    readOnly={busy} onChange={event => setTitle(event.target.value)} />
                  <label htmlFor='knowledge-note-content'>Note content</label>
                  <textarea id='knowledge-note-content' rows={4} required value={note}
                    readOnly={busy} onChange={event => setNote(event.target.value)} />
                  <button type='submit' className='btn-primary'
                    disabled={!documents || busy || !title.trim() || !note.trim()}>Save note</button>
                </div>
              </form>
            </details>
            <div className='project-file-actions'>
              <h3>Saved documents</h3>
              <button type='button' className='btn-secondary' disabled={busy || (!documents && !loadFailed)}
                onClick={refresh}>{loadFailed ? 'Retry loading documents' : 'Refresh list'}</button>
            </div>
            {loadFailed ? (
              <p className='project-error' role='alert'>Could not load this workspace’s documents.</p>
            ) : !documents ? (
              <p role='status'>Loading documents…</p>
            ) : documents.length === 0 ? (
              <p>No saved documents in this workspace.</p>
            ) : (
              <ul>
                {documents.map(doc => (
                  <li key={doc.id}>
                    <strong>{doc.name}</strong>
                    <div className='project-file-actions'>
                      {doc.filePath && (
                        <button type='button' disabled={busy} className='btn-secondary' aria-label={`Download ${doc.name}`}
                          onClick={() => download(doc)}>Download</button>
                      )}
                      <button type='button' disabled={busy} className='btn-secondary' aria-label={`Delete ${doc.name}`}
                        onClick={() => remove(doc)}>Delete</button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
    </WorkspaceDialog>
  );
}
