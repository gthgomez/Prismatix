// AttachmentPreview.tsx - Draft attachment list shown above the input box

import React from 'react';
import '../styles/AttachmentPreview.css';
import type { FileUploadPayload } from '../types';

interface AttachmentPreviewProps {
  attachments: FileUploadPayload[];
  disabled?: boolean;
  onRemove: (index: number) => void;
  onClearAll: () => void;
}

function getFileIcon(name: string, kind?: string): string {
  if (kind === 'video') return '🎬';
  const lower = name.toLowerCase();
  if (lower.endsWith('.pdf')) return '📕';
  if (lower.endsWith('.docx') || lower.endsWith('.doc')) return '📘';
  if (lower.endsWith('.xlsx') || lower.endsWith('.xls') || lower.endsWith('.csv')) return '📊';
  return '📄';
}

export const AttachmentPreview: React.FC<AttachmentPreviewProps> = ({
  attachments,
  disabled = false,
  onRemove,
  onClearAll,
}) => {
  if (attachments.length === 0) return null;
  const counts = new Map<string, number>();
  for (const file of attachments) counts.set(file.name, (counts.get(file.name) ?? 0) + 1);

  return (
    <div className='draft-preview-container'>
      <div className='draft-preview-header'>
        <span>
          {attachments.length} file{attachments.length > 1 ? 's' : ''} attached
        </span>
        <button
          type='button'
          disabled={disabled}
          onClick={onClearAll}
          className='clear-all-btn'
          title='Remove all attachments'
        >
          Clear all
        </button>
      </div>
      <div className='draft-files-list'>
        {attachments.map((file, index) => {
          const duplicate = (counts.get(file.name) ?? 0) > 1;
          const detail = duplicate ? `File ${index + 1}${file.size != null ? ` · ${file.size.toLocaleString()} B` : ''}` : '';
          const removeLabel = `Remove ${file.name}${detail ? `, ${detail}` : ''}`;
          return (
            <div key={file.clientId || `${file.name}-${index}`} className='draft-file-item'>
              {file.isImage && file.imageData
                ? (
                  <img
                    src={`data:${file.mediaType};base64,${file.imageData}`}
                    alt={file.name}
                    className='draft-thumbnail'
                  />
                )
                : <div className='draft-file-icon'>{getFileIcon(file.name, file.kind)}</div>}
              <span className='draft-file-label'>
                <span className='draft-filename' title={file.name}>{file.name}</span>
                {detail && <small>{detail}</small>}
              </span>
              {file.pageCount && file.pageCount > 0 && (
                <span className='draft-doc-badge' title={`${file.pageCount} pages`}>
                  {file.pageCount}p
                </span>
              )}
              {file.sheetCount && file.sheetCount > 0 && (
                <span className='draft-doc-badge' title={`${file.sheetCount} sheets`}>
                  {file.sheetCount} sheets
                </span>
              )}
              {file.kind === 'video' && (
                <span className='draft-video-status'>
                  {file.status === 'ready'
                    ? 'ready'
                    : file.status === 'failed'
                    ? file.errorCode || 'failed'
                    : `${file.uploadProgress || 0}%`}
                </span>
              )}
              <button
                type='button'
                disabled={disabled}
                onClick={() => onRemove(index)}
                className='draft-remove-btn'
                aria-label={removeLabel}
                title={removeLabel}
              >
                <svg
                  width='14'
                  height='14'
                  viewBox='0 0 24 24'
                  fill='none'
                  stroke='currentColor'
                  strokeWidth='2'
                >
                  <line x1='18' y1='6' x2='6' y2='18' />
                  <line x1='6' y1='6' x2='18' y2='18' />
                </svg>
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
};
