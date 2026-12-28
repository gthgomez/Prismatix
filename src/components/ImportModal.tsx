// src/components/ImportModal.tsx
// F16: Conversation import modal with preview, schema validation, and safe execution.

import React, { useState } from 'react';
import { WorkspaceDialog } from './WorkspaceDialog';
import { supabase } from '../lib/supabase';
import {
  previewConversationImport,
  executeConversationImport,
  type ImportPreview,
  type ImportResult,
} from '../services/conversationImport';
import '../styles/KnowledgeWorkspace.css';

interface ImportModalProps {
  accountId?: string;
  onClose: () => void;
  onImportComplete: () => void;
}

export const ImportModal: React.FC<ImportModalProps> = ({
  accountId,
  onClose,
  onImportComplete,
}) => {
  const [fileContent, setFileContent] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [skipExisting, setSkipExisting] = useState(true);
  const [isImporting, setIsImporting] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);

  const fileReader = React.useRef<FileReader | null>(null);
  const importController = React.useRef<AbortController | null>(null);
  const [readError, setReadError] = useState(false);
  const done = React.useRef<HTMLButtonElement>(null);
  React.useLayoutEffect(() => () => {
    fileReader.current?.abort();
    importController.current?.abort();
  }, []);
  React.useEffect(() => {
    if (result) done.current?.focus();
  }, [result]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || importController.current) return;
    fileReader.current?.abort();
    setPreview(null);
    setFileContent(null);
    setReadError(false);
    e.target.value = '';

    const reader = new FileReader();
    fileReader.current = reader;
    reader.onerror = () => {
      if (fileReader.current === reader) setReadError(true);
    };
    reader.onload = (evt) => {
      if (fileReader.current !== reader) return;
      const content = evt.target?.result as string;
      setFileContent(content);
      const prev = previewConversationImport(content);
      setPreview(prev);
      setResult(null);
    };
    reader.readAsText(file);
  };

  const handleExecuteImport = async () => {
    if (!fileContent || !preview?.valid || importController.current || !accountId) return;
    const controller = new AbortController();
    importController.current = controller;

    setIsImporting(true);
    try {
      const res = await executeConversationImport(supabase, fileContent, {
        skipExisting,
        accountId,
        signal: controller.signal,
      });
      if (!controller.signal.aborted) setResult(res);
      if (res.importedConversations > 0 && !controller.signal.aborted) onImportComplete();
    } catch {
      if (controller.signal.aborted) return;
      setResult({
        success: false,
        importedConversations: 0,
        importedMessages: 0,
        skippedConversations: 0,
        errors: ['Import could not finish. Check your history before retrying.'],
      });
    } finally {
      if (!controller.signal.aborted) {
        setIsImporting(false);
        importController.current = null;
      }
    }
  };

  return (
    <WorkspaceDialog label='Import Conversations' onClose={onClose} returnTo='history'>
      <div
        className='knowledge-modal-card import-modal'
        style={{ maxWidth: '600px', width: '90%' }}
      >
        <div className='knowledge-modal-header'>
          <h2>Import Conversations</h2>
          <button
            type='button'
            className='knowledge-modal-close'
            onClick={onClose}
            aria-label='Close import dialog'
          >
            ✕
          </button>
        </div>

        <div className='knowledge-modal-body'>
          {!result ? (
            <>
              <p style={{ fontSize: '0.85rem', color: 'var(--color-text-dim, #9ca3af)', marginBottom: '1rem' }}>
                Import conversations from Prismatix JSON, OpenAI / ChatGPT exports, or Claude. Historical costs will be labeled as imported
                and will not affect billing.
              </p>

              <div style={{ marginBottom: '1.25rem' }}>
                <input
                  type='file'
                  accept='.json,application/json'
                  onChange={handleFileChange}
                  id='conversation-import-file'
                  style={{ display: 'none' }}
                />
                <button
                  type='button'
                  onClick={() => document.getElementById('conversation-import-file')?.click()}
                  disabled={isImporting}
                  className='knowledge-btn'
                  style={{
                    display: 'inline-block',
                    padding: '0.6rem 1rem',
                    background: 'var(--color-surface, #2d3748)',
                    border: '1px dashed var(--color-border-strong, #4a5568)',
                    borderRadius: 'var(--radius-md, 6px)',
                    cursor: 'pointer',
                    textAlign: 'center',
                    width: '100%',
                    boxSizing: 'border-box',
                  }}
                >
                  {preview ? 'Choose a different JSON file' : 'Select JSON export file'}
                </button>
              </div>

              {readError && <p role='alert'>This file could not be read. Choose a local JSON export.</p>}
              {preview && !preview.valid && (
                <div
                  className='knowledge-error-banner'
                  role='alert'
                  style={{ color: 'var(--color-content-on-error)', background: 'var(--color-surface-error)', padding: '0.75rem', borderRadius: '4px', marginBottom: '1rem' }}
                >
                  ⚠️ {preview.error}
                </div>
              )}

              {preview && preview.valid && (
                <div style={{ marginBottom: '1.25rem' }}>
                  <div
                    style={{
                      background: 'rgba(255, 255, 255, 0.05)',
                      padding: '0.75rem',
                      borderRadius: '6px',
                      fontSize: '0.85rem',
                      marginBottom: '0.75rem',
                    }}
                  >
                    <strong>Preview:</strong> {preview.totalConversations} conversation{preview.totalConversations !== 1 ? 's' : ''}, {preview.totalMessages} message{preview.totalMessages !== 1 ? 's' : ''}
                    {preview.projects.length > 0 && ` across ${preview.projects.length} project(s)`}
                  </div>

                  {preview.warnings.length > 0 && (
                    <ul role='status' className='import-warnings'>
                      {preview.warnings.map((warning, i) => <li key={i}>{warning}</li>)}
                    </ul>
                  )}
                  <div role='region' aria-label='Conversations in this file' tabIndex={0}
                    style={{ maxHeight: '160px', overflowY: 'auto', border: '1px solid var(--color-border, #374151)', borderRadius: '4px' }}>
                    {preview.conversations.map((c, index) => (
                      <div
                        key={index}
                        style={{
                          padding: '0.4rem 0.6rem',
                          borderBottom: '1px solid var(--color-border, #374151)',
                          fontSize: '0.8rem',
                          display: 'flex',
                          justifyContent: 'space-between',
                        }}
                      >
                        <span style={{ fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '300px' }}>
                          {c.title}
                        </span>
                        <span style={{ color: 'var(--color-text-dim, #9ca3af)', fontSize: '0.75rem' }}>
                          {c.messageCount} msg{c.messageCount !== 1 ? 's' : ''}
                        </span>
                      </div>
                    ))}
                  </div>

                  <div style={{ marginTop: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <input
                      type='checkbox'
                      id='skip-existing-check'
                      checked={skipExisting}
                      disabled={isImporting}
                      onChange={(e) => setSkipExisting(e.target.checked)}
                    />
                    <label htmlFor='skip-existing-check' style={{ fontSize: '0.85rem', cursor: 'pointer' }}>
                      Skip conversations that already exist in your account
                    </label>
                  </div>
                </div>
              )}
            </>
          ) : (
            <div style={{ padding: '1rem 0' }}>
              <div
                style={{
                  padding: '1rem',
                  borderRadius: '6px',
                  background: result.success ? 'var(--color-surface-success)' : 'var(--color-surface-error)',
                  color: result.success ? 'var(--color-content-on-success)' : 'var(--color-content-on-error)',
                  marginBottom: '1rem',
                }}
              >
                <h3>{result.success ? 'Import completed' : 'Import encountered issues'}</h3>
                <p style={{ fontSize: '0.85rem', marginTop: '0.5rem' }}>
                  Imported <strong>{result.importedConversations}</strong> conversation(s) and{' '}
                  <strong>{result.importedMessages}</strong> message(s).
                  {result.skippedConversations > 0 && ` Skipped ${result.skippedConversations} existing conversation(s).`}
                </p>
                {result.errors.length > 0 && (
                  <ul style={{ fontSize: '0.8rem', marginTop: '0.5rem', paddingLeft: '1.25rem' }}>
                    {result.errors.map((err, i) => (
                      <li key={i}>{err}</li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </div>

        <div className='knowledge-modal-actions'>
          {isImporting && <span role='status'>Closing stops the next conversation. The current one may finish.</span>}
          <button ref={done} type='button' className='knowledge-btn-secondary' onClick={onClose}>
            {result ? 'Done' : isImporting ? 'Stop and close' : 'Cancel'}
          </button>
          {!result && preview?.valid && (
            <button
              type='button'
              className='knowledge-btn-primary'
              onClick={handleExecuteImport}
              disabled={isImporting || !accountId}
            >
              {isImporting ? 'Importing…' : 'Start Import'}
            </button>
          )}
        </div>
      </div>
    </WorkspaceDialog>
  );
};
