// src/components/ExportModal.tsx
// F10: Conversation export and portability modal with progress, provenance, and partial-failure reporting.

import React, { useRef, useState } from 'react';
import { WorkspaceDialog } from './WorkspaceDialog';
import {
  downloadFile,
  formatConversationJson,
  formatConversationMarkdown,
  formatBulkExportJson,
  sanitizeFilename,
  type ExportableConversation,
  type ExportProgress,
  type ExportResult,
} from '../services/conversationExport';
import '../styles/KnowledgeWorkspace.css';

interface ExportModalProps {
  hasEarlierMessages: boolean;
  onClose: () => void;
  currentConversation: ExportableConversation | null;
  onFetchAllConversations?: (
    onProgress?: (progress: ExportProgress) => void,
    signal?: AbortSignal,
  ) => Promise<ExportResult | ExportableConversation[]>;
}

export const ExportModal: React.FC<ExportModalProps> = ({
  hasEarlierMessages,
  onClose,
  currentConversation,
  onFetchAllConversations,
}) => {
  const [isExportingAll, setIsExportingAll] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [progressInfo, setProgressInfo] = useState<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  React.useLayoutEffect(() => () => abortControllerRef.current?.abort(), []);

  const handleExportCurrentMd = () => {
    if (!currentConversation) return;
    const md = formatConversationMarkdown(currentConversation);
    const filename = sanitizeFilename(currentConversation.title, 'md');
    downloadFile(md, filename, 'text/markdown;charset=utf-8');
    setStatusMessage('Exported chat as Markdown.');
    setErrorMessage(null);
  };

  const handleExportCurrentJson = () => {
    if (!currentConversation) return;
    const json = formatConversationJson(currentConversation);
    const filename = sanitizeFilename(currentConversation.title, 'json');
    downloadFile(json, filename, 'application/json;charset=utf-8');
    setStatusMessage('Exported chat as JSON.');
    setErrorMessage(null);
  };

  const handleCancelExport = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
      setIsExportingAll(false);
      setProgressInfo(null);
      setStatusMessage('Export cancelled.');
    }
  };

  const handleExportBulk = async () => {
    if (!onFetchAllConversations || abortControllerRef.current) return;
    setIsExportingAll(true);
    setStatusMessage(null);
    setErrorMessage(null);
    setProgressInfo('Discovering all conversations…');

    const abortController = new AbortController();
    abortControllerRef.current = abortController;

    try {
      const res = await onFetchAllConversations((progress) => {
        if (abortController.signal.aborted) return;
        if (progress.stage === 'listing') {
          setProgressInfo(`Found ${progress.conversationsLoaded} conversations…`);
        } else if (progress.stage === 'messages') {
          const totalStr = progress.totalConversations ? ` of ${progress.totalConversations}` : '';
          setProgressInfo(`Exporting messages: conversation ${progress.conversationsLoaded}${totalStr}…`);
        }
      }, abortController.signal);

      if (abortController.signal.aborted) return;
      if (!Array.isArray(res) && (!res.isComplete || res.partialErrors.length)) {
        setErrorMessage('Some conversations could not be loaded. No archive was downloaded. Retry the export.');
        return;
      }

      const allChats: ExportableConversation[] = Array.isArray(res) ? res : res.conversations;

      if (allChats.length === 0) {
        setStatusMessage('No conversations available to export.');
        return;
      }

      const json = formatBulkExportJson(allChats);
      const filename = sanitizeFilename('prismatix_all_chats', 'json');
      downloadFile(json, filename, 'application/json;charset=utf-8');

      setStatusMessage(`Started a download of ${allChats.length} saved conversations.`);
    } catch {
      if (!abortController.signal.aborted) setErrorMessage('Could not export your conversations. Retry the export.');
    } finally {
      if (abortControllerRef.current === abortController && !abortController.signal.aborted) {
        abortControllerRef.current = null;
        setIsExportingAll(false);
        setProgressInfo(null);
      }
    }
  };

  return (
    <WorkspaceDialog label='Export Chat' onClose={onClose} returnTo='history'>
      <div
        className='knowledge-modal-card'
      >
        <div className='knowledge-modal-header'>
          <h2>Export & Portability</h2>
          <button
            type='button'
            className='btn-secondary'
            style={{ border: 'none', padding: '0.2rem 0.5rem', fontSize: '1.2rem' }}
            aria-label='Close export dialog'
            onClick={onClose}
          >
            ×
          </button>
        </div>

        <div className='knowledge-modal-body'>
          {statusMessage && (
            <div role='status'
              style={{
                background: 'var(--color-surface-success)',
                border: '1px solid rgba(78, 205, 196, 0.3)',
                color: 'var(--color-content-on-success)',
                padding: '0.5rem 0.75rem',
                borderRadius: '6px',
                fontSize: '0.85rem',
                marginBottom: '1rem',
              }}
            >
              ✓ {statusMessage}
            </div>
          )}

          {errorMessage && (
            <div role='alert'
              style={{
                background: 'var(--color-surface-error)',
                border: '1px solid rgba(239, 68, 68, 0.3)',
                color: 'var(--color-content-on-error)',
                padding: '0.5rem 0.75rem',
                borderRadius: '6px',
                fontSize: '0.85rem',
                marginBottom: '1rem',
              }}
            >
              ⚠️ {errorMessage}
            </div>
          )}

          {progressInfo && (
            <div
              style={{
                background: 'rgba(255, 255, 255, 0.05)',
                border: '1px solid rgba(255, 255, 255, 0.1)',
                color: 'var(--color-text-dim, #9ca3af)',
                padding: '0.5rem 0.75rem',
                borderRadius: '6px',
                fontSize: '0.85rem',
                marginBottom: '1rem',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
            >
              <span>⏳ {progressInfo}</span>
              {isExportingAll && (
                <button
                  type='button'
                  onClick={handleCancelExport}
                  style={{
                    background: 'transparent',
                    border: '1px solid rgba(239, 68, 68, 0.4)',
                    color: 'var(--color-content-on-error)',
                    borderRadius: '4px',
                    padding: '0.2rem 0.5rem',
                    fontSize: '0.75rem',
                    cursor: 'pointer',
                  }}
                >
                  Cancel
                </button>
              )}
            </div>
          )}

          <div className='export-section'>
            <h3>Active Conversation</h3>
            <p className='export-desc'>
              {currentConversation
                ? 'Download the messages currently loaded, with available model and cost details. Attachment files are excluded.'
                : 'Open a conversation to download its messages.'}
              {currentConversation && hasEarlierMessages && <strong> Earlier messages are outside this download. Load them first or use the account archive.</strong>}
            </p>
            <div className='export-buttons-row'>
              <button
                type='button'
                className='btn-primary'
                onClick={handleExportCurrentMd}
                disabled={!currentConversation || isExportingAll}
              >
                Download Markdown (.md)
              </button>
              <button
                type='button'
                className='btn-secondary'
                onClick={handleExportCurrentJson}
                disabled={!currentConversation || isExportingAll}
              >
                Download JSON (.json)
              </button>
            </div>
          </div>

          <div className='export-section' style={{ marginTop: '1.5rem', borderTop: '1px solid var(--color-border, rgba(255, 255, 255, 0.1))', paddingTop: '1rem' }}>
            <h3>All Conversations Archive</h3>
            <p className='export-desc'>
              Download your saved messages across projects, including attachment names. Files and unsaved replies are excluded.
            </p>
            <button
              type='button'
              className='btn-secondary'
              onClick={handleExportBulk}
              disabled={isExportingAll}
              style={{ width: '100%' }}
            >
              {isExportingAll ? 'Exporting Archive…' : 'Export Full Account Archive (.json)'}
            </button>
          </div>
        </div>
      </div>
    </WorkspaceDialog>
  );
};
