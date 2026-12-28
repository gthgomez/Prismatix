// src/components/PromptLibraryModal.tsx
// F19: Reusable prompt template library modal with variable substitution.

import React, { useEffect, useRef, useState } from 'react';
import { WorkspaceDialog } from './WorkspaceDialog';
import { supabase } from '../lib/supabase';
import {
  listPromptTemplates,
  createPromptTemplate,
  updatePromptTemplate,
  deletePromptTemplate,
  duplicatePromptTemplate,
  substituteVariables,
  type PromptTemplate,
} from '../services/promptTemplateService';
import '../styles/KnowledgeWorkspace.css';

interface PromptLibraryModalProps {
  isOpen: boolean;
  ownerId?: string;
  onClose: () => void;
  onSelectPrompt: (promptText: string) => void;
  activeProjectId?: string | null;
}

export const PromptLibraryModal: React.FC<PromptLibraryModalProps> = props => {
  const { ownerId, isOpen } = props;
  if (!isOpen || !ownerId) return null;
  // Each dialog owns its fields and requests. A closed dialog or a previous
  // project/account must never update a newly opened form.
  return <PromptLibrarySession {...props} key={ownerId + '/' + (props.activeProjectId ?? '')} ownerId={ownerId} />;
};

type Editor = { id?: string; title: string; description: string; category: string; text: string };
const fresh: Editor = { title: '', description: '', category: 'general', text: '' };

function PromptLibrarySession({
  onClose, onSelectPrompt, activeProjectId, ownerId,
}: PromptLibraryModalProps & { ownerId: string }) {
  const [templates, setTemplates] = useState<PromptTemplate[] | null>(null);
  const [selectedTemplate, setSelectedTemplate] = useState<PromptTemplate | null>(null);
  const [variableValues, setVariableValues] = useState<Record<string, string>>({});
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [editor, setEditor] = useState<Editor | null>(null);
  const [initial, setInitial] = useState<Editor>(fresh);
  const [pending, setPending] = useState<'save' | 'delete' | 'duplicate' | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [deleting, setDeleting] = useState<string | null>(null);
  const deleteTrigger = useRef<HTMLButtonElement | null>(null);
  const keepButton = useRef<HTMLButtonElement | null>(null);
  const errorBox = useRef<HTMLDivElement | null>(null);
  const firstField = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let current = true;
    setLoadFailed(false);
    setTemplates(null);
    void listPromptTemplates(supabase, { ownerId, projectId: activeProjectId, search })
      .then(list => { if (current) setTemplates(list); })
      .catch(() => { if (current) setLoadFailed(true); });
    return () => { current = false; };
  }, [ownerId, activeProjectId, search, reload]);

  useEffect(() => {
    if (deleting) keepButton.current?.focus();
  }, [deleting]);

  useEffect(() => {
    if (error) errorBox.current?.focus();
  }, [error]);

  const editing = editor !== null;
  useEffect(() => {
    if (editing) firstField.current?.focus();
  }, [editing]);

  const keep = () => {
    setDeleting(null);
    deleteTrigger.current?.focus();
  };

  const requestClose = () => {
    if (deleting && !pending) return keep();
    const dirty = editor && (editor.title !== initial.title || editor.text !== initial.text ||
      editor.description !== initial.description || editor.category !== initial.category);
    if (pending && !window.confirm('A template change is still in progress. Close and check the library before trying again?')) return;
    if (!pending && dirty && !window.confirm('Discard unsaved changes to this template?')) return;
    onClose();
  };

  const clearFeedback = () => {
    setNotice('');
    setError('');
    setDeleting(null);
  };

  const refresh = (message: string) => {
    setTemplates(null);
    setNotice(message);
    setSearch('');
    setCategoryFilter('all');
    setReload(value => value + 1);
  };

  const handleSelectTemplateToUse = (tpl: PromptTemplate) => {
    clearFeedback();
    setSelectedTemplate(tpl);
    setVariableValues(Object.fromEntries(tpl.variables.map(name => [name, ''])));
  };

  const handleApplyToComposer = () => {
    if (!selectedTemplate) return;
    onSelectPrompt(substituteVariables(selectedTemplate.template, variableValues));
    onClose();
  };

  const beginEdit = (tpl?: PromptTemplate) => {
    const fields = tpl ? {
      id: tpl.id, title: tpl.title, description: tpl.description, category: tpl.category, text: tpl.template,
    } : fresh;
    clearFeedback();
    setInitial(fields);
    setEditor(fields);
  };

  const closeEditor = () => {
    setEditor(null);
    setInitial(fresh);
    clearFeedback();
  };

  const handleSaveForm = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pending || !editor) return;
    if (!editor.title.trim() || !editor.text.trim()) {
      setError('Enter a title and prompt text before saving.');
      return;
    }
    const fields = {
      title: editor.title, description: editor.description, category: editor.category, template: editor.text,
    };
    setError('');
    setPending('save');
    const saved = editor.id
      ? await updatePromptTemplate(supabase, editor.id, fields, ownerId)
      : await createPromptTemplate(supabase, { ...fields, projectId: activeProjectId }, ownerId);
    setPending(null);
    if (!saved.success || !saved.template) {
      setError('Could not confirm the save. Your changes are still here. Check your connection and try again.');
      return;
    }
    closeEditor();
    refresh('Template saved.');
  };

  const changeTemplate = async (action: 'delete' | 'duplicate', id: string) => {
    if (pending || (action === 'delete' && id !== deleting)) return;
    setError('');
    setNotice('');
    setPending(action);
    const result = action === 'delete'
      ? await deletePromptTemplate(supabase, id, ownerId)
      : await duplicatePromptTemplate(supabase, id, ownerId);
    setPending(null);
    setDeleting(null);
    if (!result.success) {
      setError(`Could not ${action} the template. Check your connection and try again.`);
      return;
    }
    refresh(action === 'delete' ? 'Template deleted.' : 'Template duplicated.');
  };

  const filtered = templates?.filter(t => categoryFilter === 'all' || t.category === categoryFilter) ?? [];
  const feedback = error && <div ref={errorBox} tabIndex={-1} role='alert'>{error}</div>;

  const previewResolved = selectedTemplate
    ? substituteVariables(selectedTemplate.template, variableValues)
    : '';

  return (
    <WorkspaceDialog label='Prompt Library' onClose={requestClose} returnTo='tools'>
      <div
        className='knowledge-modal-card prompt-library-modal'
        style={{ maxWidth: '750px', width: '92%' }}
      >
        <div className='knowledge-modal-header'>
          <h2>Prompt Library</h2>
          <button
            type='button'
            className='knowledge-modal-close'
            onClick={requestClose}
            aria-label='Close prompt library'
          >
            ✕
          </button>
        </div>

        <div className='knowledge-modal-body'>
          {editor ? (
            <form onSubmit={handleSaveForm} style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              <h3>{editor.id ? 'Edit Prompt Template' : 'Create Prompt Template'}</h3>
              <div>
                <label htmlFor='template-title' style={{ fontSize: '0.8rem', display: 'block', marginBottom: '0.25rem' }}>Template Title</label>
                <input
                  id='template-title'
                  ref={firstField}
                  type='text'
                  value={editor.title}
                  disabled={!!pending}
                  onChange={(e) => setEditor({ ...editor, title: e.target.value })}
                  placeholder='e.g., Code Reviewer, API Spec Generator'
                  required
                  style={{
                    width: '100%',
                    padding: '0.5rem',
                    background: 'var(--color-surface, #1f2937)',
                    border: '1px solid var(--color-border, #374151)',
                    borderRadius: '4px',
                    color: 'inherit',
                  }}
                />
              </div>

              <div>
                <label htmlFor='template-description' style={{ fontSize: '0.8rem', display: 'block', marginBottom: '0.25rem' }}>Description</label>
                <input
                  id='template-description'
                  type='text'
                  value={editor.description}
                  disabled={!!pending}
                  onChange={(e) => setEditor({ ...editor, description: e.target.value })}
                  placeholder='Brief explanation of what this prompt does'
                  style={{
                    width: '100%',
                    padding: '0.5rem',
                    background: 'var(--color-surface, #1f2937)',
                    border: '1px solid var(--color-border, #374151)',
                    borderRadius: '4px',
                    color: 'inherit',
                  }}
                />
              </div>

              <div>
                <label htmlFor='template-category' style={{ fontSize: '0.8rem', display: 'block', marginBottom: '0.25rem' }}>Category</label>
                <select
                  id='template-category'
                  value={editor.category}
                  disabled={!!pending}
                  onChange={(e) => setEditor({ ...editor, category: e.target.value })}
                  style={{
                    width: '100%',
                    padding: '0.5rem',
                    background: 'var(--color-surface, #1f2937)',
                    border: '1px solid var(--color-border, #374151)',
                    borderRadius: '4px',
                    color: 'inherit',
                  }}
                >
                  <option value='general'>General</option>
                  <option value='coding'>Coding</option>
                  <option value='writing'>Writing</option>
                  <option value='analysis'>Analysis</option>
                </select>
              </div>

              <div>
                <label htmlFor='template-text' style={{ fontSize: '0.8rem', display: 'block', marginBottom: '0.25rem' }}>
                  Prompt Template Text (use <code>{'{{variable}}'}</code> for placeholder fields)
                </label>
                <textarea
                  id='template-text'
                  value={editor.text}
                  disabled={!!pending}
                  onChange={(e) => setEditor({ ...editor, text: e.target.value })}
                  rows={5}
                  placeholder='Review this {{language}} code snippet for performance and security flaws:&#10;&#10;{{code}}'
                  required
                  style={{
                    width: '100%',
                    padding: '0.5rem',
                    background: 'var(--color-surface, #1f2937)',
                    border: '1px solid var(--color-border, #374151)',
                    borderRadius: '4px',
                    color: 'inherit',
                    fontFamily: 'monospace',
                    fontSize: '0.85rem',
                  }}
                />
              </div>

              {feedback}
              {pending && <div role='status'>Saving template…</div>}
              <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.5rem' }}>
                <button
                  type='button'
                  className='knowledge-btn-secondary'
                  onClick={closeEditor}
                  disabled={!!pending}
                >
                  Cancel
                </button>
                <button
                  type='submit'
                  className='knowledge-btn-primary'
                  disabled={!!pending}
                >
                  {pending ? 'Saving…' : 'Save Template'}
                </button>
              </div>
            </form>
          ) : selectedTemplate ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <div>
                <button
                  type='button'
                  onClick={() => setSelectedTemplate(null)}
                  style={{ background: 'none', border: 'none', color: 'var(--color-primary, #4ecdc4)', cursor: 'pointer', fontSize: '0.85rem', padding: 0, marginBottom: '0.5rem' }}
                >
                  ← Back to template list
                </button>
                <h3>{selectedTemplate.title}</h3>
                {selectedTemplate.description && (
                  <p style={{ fontSize: '0.85rem', color: 'var(--color-text-dim, #9ca3af)' }}>{selectedTemplate.description}</p>
                )}
              </div>

              {selectedTemplate.variables.length > 0 && (
                <div style={{ background: 'rgba(255, 255, 255, 0.04)', padding: '0.75rem', borderRadius: '6px' }}>
                  <h4 style={{ marginBottom: '0.5rem' }}>Fill Template Variables:</h4>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                    {selectedTemplate.variables.map((varName) => (
                      <div key={varName}>
                        <label htmlFor={`template-variable-${varName}`} style={{ fontSize: '0.75rem', color: 'var(--color-primary)', fontWeight: 600 }}>{`{{${varName}}}`}</label>
                        <input
                          id={`template-variable-${varName}`}
                          type='text'
                          value={variableValues[varName] || ''}
                          onChange={(e) =>
                            setVariableValues((prev) => ({ ...prev, [varName]: e.target.value }))
                          }
                          placeholder={`Enter value for ${varName}`}
                          style={{
                            width: '100%',
                            padding: '0.4rem',
                            marginTop: '0.2rem',
                            background: 'var(--color-surface, #1f2937)',
                            border: '1px solid var(--color-border, #374151)',
                            borderRadius: '4px',
                            color: 'inherit',
                          }}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <h4 style={{ marginBottom: '0.35rem' }}>Resolved Prompt Preview:</h4>
                <pre
                  style={{
                    background: 'var(--color-bg)',
                    padding: '0.75rem',
                    borderRadius: '6px',
                    fontSize: '0.8rem',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                    maxHeight: '150px',
                    overflowY: 'auto',
                    border: '1px solid var(--color-border, #374151)',
                  }}
                >
                  {previewResolved}
                </pre>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
                <button
                  type='button'
                  className='knowledge-btn-secondary'
                  onClick={() => setSelectedTemplate(null)}
                >
                  Cancel
                </button>
                <button
                  type='button'
                  className='knowledge-btn-primary'
                  onClick={handleApplyToComposer}
                >
                  Insert into Composer
                </button>
              </div>
            </div>
          ) : (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', gap: '0.5rem', flexWrap: 'wrap' }}>
                <input
                  type='text'
                  aria-label='Search templates'
                  value={search}
                  disabled={!!pending}
                  onChange={(e) => {
                    clearFeedback();
                    setSearch(e.target.value);
                    setTemplates(null);
                  }}
                  placeholder='Search templates…'
                  style={{
                    padding: '0.45rem 0.75rem',
                    background: 'var(--color-surface, #1f2937)',
                    border: '1px solid var(--color-border, #374151)',
                    borderRadius: '4px',
                    color: 'inherit',
                    flex: '1 1 200px',
                  }}
                />

                <div className='template-filter-actions'>
                  <select
                    aria-label='Filter by template category'
                    value={categoryFilter}
                    disabled={!!pending}
                    onChange={(e) => { clearFeedback(); setCategoryFilter(e.target.value); }}
                    style={{
                      padding: '0.45rem',
                      background: 'var(--color-surface, #1f2937)',
                      border: '1px solid var(--color-border, #374151)',
                      borderRadius: '4px',
                      color: 'inherit',
                    }}
                  >
                    <option value='all'>All Categories</option>
                    <option value='general'>General</option>
                    <option value='coding'>Coding</option>
                    <option value='writing'>Writing</option>
                    <option value='analysis'>Analysis</option>
                  </select>

                  <button
                    type='button'
                    className='knowledge-btn-primary'
                    onClick={() => beginEdit()}
                    disabled={!!pending}
                  >
                    + New Template
                  </button>
                </div>
              </div>

              {feedback}
              {loadFailed ? (
                <div role='alert'>
                  Could not load templates. Check your connection.
                  <button className='knowledge-btn-secondary' type='button' onClick={() => setReload(value => value + 1)}>
                    Retry loading templates
                  </button>
                </div>
              ) : (
                <div role='status'>
                  {pending === 'duplicate' ? 'Duplicating template…' : pending === 'delete' ? 'Deleting template…'
                    : templates === null ? 'Loading templates…' : notice}
                </div>
              )}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 280px), 1fr))', gap: '0.75rem' }}>
                {filtered.map((tpl) => (
                  <div
                    key={tpl.id}
                    style={{
                      background: 'rgba(255, 255, 255, 0.03)',
                      border: '1px solid var(--color-border, #374151)',
                      borderRadius: '6px',
                      padding: '0.75rem',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between',
                    }}
                  >
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                        <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 600 }}>{tpl.title}</h3>
                        <span
                          style={{
                            fontSize: '0.7rem',
                            padding: '0.15rem 0.4rem',
                            borderRadius: '4px',
                            background: 'rgba(78, 205, 196, 0.15)',
                            color: 'var(--color-primary)',
                            textTransform: 'capitalize',
                          }}
                        >
                          {tpl.category}
                        </span>
                      </div>
                      <p
                        style={{
                          fontSize: '0.75rem',
                          color: 'var(--color-text-dim, #9ca3af)',
                          margin: '0.4rem 0',
                          overflow: 'hidden',
                          display: '-webkit-box',
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: 'vertical',
                        }}
                      >
                        {tpl.description || tpl.template}
                      </p>
                      {tpl.variables.length > 0 && (
                        <div style={{ display: 'flex', gap: '0.25rem', flexWrap: 'wrap', marginTop: '0.25rem' }}>
                          {tpl.variables.map((v) => (
                            <span
                              key={v}
                              style={{
                                fontSize: '0.75rem',
                                background: 'rgba(255, 255, 255, 0.08)',
                                padding: '0.1rem 0.35rem',
                                borderRadius: '3px',
                              }}
                            >
                              {`{{${v}}}`}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', justifyContent: 'space-between', alignItems: 'center', marginTop: '0.75rem', paddingTop: '0.5rem', borderTop: '1px solid rgba(255,255,255,0.05)' }}>
                      <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                        <button
                          type='button'
                          onClick={() => beginEdit(tpl)}
                          disabled={!!pending}
                          title='Edit template'
                          aria-label={`Edit ${tpl.title}`}
                          className='workspace-icon-action'
                        >
                          <svg aria-hidden='true' viewBox='0 0 24 24'><path d='M4 15 16 3l5 5L9 20l-6 1zM13 6l5 5' /></svg>
                        </button>
                        <button
                          type='button'
                          onClick={() => changeTemplate('duplicate', tpl.id)}
                          disabled={!!pending}
                          title='Duplicate template'
                          aria-label={`Duplicate ${tpl.title}`}
                          className='workspace-icon-action'
                        >
                          <svg aria-hidden='true' viewBox='0 0 24 24'><rect x='8' y='8' width='13' height='13' rx='2' /><path d='M15 5V3H3v12h2' /></svg>
                        </button>
                        <button
                          type='button'
                          onClick={event => {
                            clearFeedback();
                            deleteTrigger.current = event.currentTarget;
                            setDeleting(tpl.id);
                          }}
                          disabled={!!pending}
                          aria-expanded={deleting === tpl.id}
                          title='Delete template'
                          aria-label={`Delete ${tpl.title}`}
                          className='workspace-icon-action destructive'
                        >
                          <svg width='20' height='20' aria-hidden='true' viewBox='0 0 24 24' fill='none' stroke='currentColor' strokeWidth='2' strokeLinecap='round' strokeLinejoin='round'><path d='M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7' /></svg>
                        </button>
                      </div>
                      <button
                        type='button'
                        className='knowledge-btn'
                        onClick={() => handleSelectTemplateToUse(tpl)}
                        disabled={!!pending}
                        style={{
                          fontSize: '0.75rem',
                          padding: '0.25rem 0.6rem',
                          background: 'var(--color-primary, #4ecdc4)',
                          color: 'var(--color-content-on-primary)',
                          fontWeight: 600,
                          borderRadius: '4px',
                        }}
                      >
                        Use Template
                      </button>
                    </div>
                    {deleting === tpl.id && (
                      <div role='group' aria-label={`Confirm deletion of ${tpl.title}`}>
                        <p>Delete “{tpl.title}”? This cannot be undone.</p>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                          <button
                            type='button' className='knowledge-btn-secondary'
                            ref={keepButton} disabled={!!pending} onClick={keep}
                          >
                            Keep template
                          </button>
                          <button
                            type='button' className='knowledge-btn'
                            disabled={!!pending} onClick={() => changeTemplate('delete', tpl.id)}
                          >
                            Confirm deletion
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>

              {templates && filtered.length === 0 && (
                <div style={{ textAlign: 'center', padding: '2rem 1rem', color: 'var(--color-text-dim, #9ca3af)' }}>
                  No templates found. Click <strong>+ New Template</strong> to create one.
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </WorkspaceDialog>
  );
}
