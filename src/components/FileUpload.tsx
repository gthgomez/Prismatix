// src/components/FileUpload.tsx
// Multi-file upload component with L3 Safety Gates
// Supports multiple simultaneous file uploads with progress tracking

import React, { useEffect, useLayoutEffect, useRef, useState, useCallback } from 'react';
import { CONFIG } from '../config';
import type { FileUploadPayload } from '../types';
import { parseDocumentFile } from '../utils/documentParsers';

interface FileUploadProps {
  onFileContent: (file: FileUploadPayload) => void;
  onMultipleFiles?: (files: FileUploadPayload[]) => void; // New: batch callback
  disabled?: boolean;
  maxFiles?: number; // Default: 5
  maxTotalSize?: number; // Default: 50MB total
  scopeKey?: string | null;
  onProcessingChange?: (reading: boolean) => void;
  onNotice?: (message: string) => void;
  onPickerReady?: (openPicker: () => void) => void;
}

interface ProcessingState {
  total: number;
  completed: number;
}

// Supported file types with their categories
const ACCEPTED_TYPES = {
  images: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'],
  documents: ['text/plain', 'text/markdown', 'application/json', 'text/csv'],
  code: [
    'text/javascript', 'application/javascript',
    'text/typescript', 'application/typescript',
    'text/x-python', 'application/x-python'
  ]
};

const ACCEPT_STRING = [
  'image/*',
  'video/*',
  '.txt', '.md', '.json', '.csv',
  '.pdf', '.docx', '.xlsx',
  '.py', '.ts', '.tsx', '.js', '.jsx',
  '.html', '.css', '.sql', '.yaml', '.yml',
  '.mp4', '.mov', '.avi', '.mkv', '.webm', '.m4v'
].join(',');

const ACCEPTED_TEXT_EXTENSIONS = new Set([
  '.txt', '.md', '.json', '.csv',
  '.py', '.ts', '.tsx', '.js', '.jsx',
  '.html', '.css', '.sql', '.yaml', '.yml'
]);

const ACCEPTED_DOCUMENT_EXTENSIONS = new Set([
  '.pdf', '.docx', '.xlsx'
]);

const ACCEPTED_DOCUMENT_MIMES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);

const ACCEPTED_IMAGE_EXTENSIONS = new Set([
  '.jpg', '.jpeg', '.png', '.gif', '.webp'
]);

const VIDEO_EXTENSIONS = new Set([
  '.mp4', '.mov', '.avi', '.mkv', '.webm', '.m4v'
]);
const VIDEO_MIME_TYPES = new Set([
  'video/mp4',
  'video/quicktime',
  'video/x-msvideo',
  'video/x-matroska',
  'video/webm',
  'video/x-m4v',
  'application/mp4',
]);

const ACCEPTED_TEXT_MIME_TYPES = new Set([
  ...ACCEPTED_TYPES.documents,
  ...ACCEPTED_TYPES.code,
  'text/html',
  'text/css',
  'application/sql',
  'text/x-sql',
  'application/yaml',
  'application/x-yaml',
  'text/yaml',
]);

const MAX_SINGLE_FILE_BYTES = 50 * 1024 * 1024;
const MAX_DOCUMENT_FILE_BYTES = 15 * 1024 * 1024; // 15MB for PDF/DOCX/XLSX
const MAX_TEXT_FILE_BYTES = 300 * 1024;
const MAX_TEXT_FILE_CHARS = 45000;

function getExtension(fileName: string): string {
  const idx = fileName.lastIndexOf('.');
  if (idx < 0) return '';
  return fileName.slice(idx).toLowerCase();
}

function detectFileKind(file: File): 'image' | 'text' | 'document' | 'video' | 'unsupported' {
  const mimeType = String(file.type || '').toLowerCase();
  const extension = getExtension(file.name);

  const isImage = ACCEPTED_TYPES.images.includes(mimeType) || ACCEPTED_IMAGE_EXTENSIONS.has(extension);
  if (isImage) return 'image';

  const isDoc = ACCEPTED_DOCUMENT_MIMES.has(mimeType) || ACCEPTED_DOCUMENT_EXTENSIONS.has(extension);
  if (isDoc) return 'document';

  const isVideo =
    mimeType.startsWith('video/') ||
    VIDEO_MIME_TYPES.has(mimeType) ||
    VIDEO_EXTENSIONS.has(extension);
  if (isVideo) return 'video';

  const isText =
    mimeType.startsWith('text/') ||
    ACCEPTED_TEXT_MIME_TYPES.has(mimeType) ||
    ACCEPTED_TEXT_EXTENSIONS.has(extension);
  if (isText) return 'text';

  return 'unsupported';
}

function createClientId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export const FileUpload: React.FC<FileUploadProps> = ({ 
  onFileContent, 
  onMultipleFiles,
  disabled,
  onPickerReady,
  scopeKey,
  onProcessingChange,
  onNotice = window.alert.bind(window),
  maxFiles = 5,
  maxTotalSize = 50 * 1024 * 1024 // 50MB
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [processing, setProcessing] = useState<ProcessingState | null>(null);

  const activeBatch = useRef<symbol | null>(null);
  const previousScope = useRef(scopeKey);

  useLayoutEffect(() => {
    if (previousScope.current === scopeKey) return;
    previousScope.current = scopeKey;
    if (!activeBatch.current) return;
    activeBatch.current = null;
    setProcessing(null);
    onProcessingChange?.(false);
    onNotice('Chat changed before the files were ready. Return to the original chat to attach them again.');
  }, [scopeKey, onProcessingChange, onNotice]);
  useLayoutEffect(() => () => { activeBatch.current = null; }, []);

  const handleClick = useCallback(() => {
    if (!disabled && !activeBatch.current && fileInputRef.current) {
      fileInputRef.current.click();
    }
  }, [disabled]);

  useEffect(() => {
    onPickerReady?.(handleClick);
  }, [handleClick, onPickerReady]);

  /**
   * Return the file or a validation message for the batch summary.
   */
  const processFile = useCallback(async (file: File): Promise<FileUploadPayload | string> => {
    // L3 SAFETY GATE 1: Validate individual file size (50MB per file)
    if (file.size > MAX_SINGLE_FILE_BYTES) {
      return `"${file.name}" exceeds the 50MB upload limit.`;
    }

    // L3 SAFETY GATE 1B: Enforce supported file categories.
    const fileKind = detectFileKind(file);
    if (fileKind === 'video') {
      if (!CONFIG.ENABLE_VIDEO_PIPELINE) {
        return 'Video uploads are disabled for this environment.';
      }
      return {
        clientId: createClientId(),
        name: file.name,
        kind: 'video',
        isImage: false,
        file,
        mediaType: file.type || 'video/mp4',
        size: file.size,
        status: 'pending_upload',
        uploadProgress: 0,
      };
    }

    if (fileKind === 'document') {
      if (file.size > MAX_DOCUMENT_FILE_BYTES) {
        return `"${file.name}" exceeds the 15MB document upload limit.`;
      }

      try {
        const parsed = await parseDocumentFile(file);
        return {
          clientId: createClientId(),
          name: file.name,
          kind: 'text',
          isImage: false,
          file,
          mediaType: file.type || 'application/octet-stream',
          size: file.size,
          content: parsed.text,
          fileText: parsed.text,
          extractedText: parsed.text,
          previewText: parsed.preview,
          pageCount: parsed.metadata.pageCount,
          sheetCount: parsed.metadata.sheetCount,
        };
      } catch {
        return `Could not read "${file.name}". Check the file format and try again.`;
      }
    }

    if (fileKind === 'unsupported') {
      return `Unsupported file type for "${file.name}". Please upload images, documents (.pdf, .docx, .xlsx), or text/code files.`;
    }

    const isImage = fileKind === 'image';
    if (!isImage && file.size > MAX_TEXT_FILE_BYTES) {
      return `"${file.name}" is too large for text analysis. Please keep text files under 300KB.`;
    }

    return new Promise((resolve) => {
      const reader = new FileReader();
      const readError = `Could not read "${file.name}". Check that it contains data and try again.`;

      reader.onload = (event) => {
        const result = event.target?.result;

        // L3 SAFETY GATE 2: Validate read result
        if (!result) {
          resolve(readError);
          return;
        }

        if (isImage) {
          // L3 SAFETY GATE 3: Validate base64 format for images
          if (typeof result !== 'string') {
            resolve(readError);
            return;
          }

          const base64String = result.split(',')[1];
          if (!base64String) {
            resolve(readError);
            return;
          }

          resolve({
            clientId: createClientId(),
            name: file.name,
            kind: 'image',
            isImage: true,
            imageData: base64String,
            mediaType: file.type,
            size: file.size,
            file,
          });
        } else {
          // L3 SAFETY GATE 4: Validate text content
          if (typeof result !== 'string') {
            resolve(readError);
            return;
          }

          if (result.length > MAX_TEXT_FILE_CHARS) {
            resolve(`"${file.name}" is too large. Reduce it to 45,000 characters or fewer.`);
            return;
          }

          resolve({
            clientId: createClientId(),
            name: file.name,
            kind: 'text',
            isImage: false,
            content: result,
            size: file.size,
            file,
            mediaType: file.type || 'text/plain',
          });
        }
      };

      reader.onerror = reader.onabort = () => resolve(readError);

      // Read based on file type
      if (isImage) {
        reader.readAsDataURL(file);
      } else {
        reader.readAsText(file);
      }
    });
  }, []);

  /**
   * Handle multiple file selection
   */
  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.currentTarget.files ?? []);
    e.currentTarget.value = '';
    if (disabled || activeBatch.current || !files.length) return;
    if (files.length > maxFiles) {
      onNotice(`Too many files. Maximum is ${maxFiles} files at once.`);
      return;
    }
    const totalSize = files.reduce((sum, file) => sum + file.size, 0);
    if (totalSize > maxTotalSize) {
      onNotice(`Total file size exceeds ${Math.round(maxTotalSize / (1024 * 1024))}MB limit.`);
      return;
    }

    // An account or conversation switch invalidates this batch, even after a
    // quick switch back. Never append late reads to a different draft.
    const batch = Symbol();
    activeBatch.current = batch;
    setProcessing({ total: files.length, completed: 0 });
    onProcessingChange?.(true);
    try {
      // Promise.all keeps picker order even when small files finish first.
      const results = await Promise.all(files.map(async (file) => {
        const result = await processFile(file).catch(() => `Could not read "${file.name}".`);
        if (activeBatch.current === batch) {
          setProcessing(prev => prev && ({
            ...prev,
            completed: prev.completed + 1,
          }));
        }
        return result;
      }));
      if (activeBatch.current !== batch) return;
      const accepted = results.filter((result): result is FileUploadPayload => typeof result !== 'string');
      const errors = results.filter((result): result is string => typeof result === 'string');
      if (onMultipleFiles && accepted.length > 1) onMultipleFiles(accepted);
      else accepted.forEach(file => onFileContent(file));
      if (errors.length) {
        const remaining = errors.length > 1 ? ` ${errors.length - 1} more files could not be added.` : '';
        onNotice(errors[0] + remaining);
      }
    } finally {
      if (activeBatch.current === batch) {
        activeBatch.current = null;
        setProcessing(null);
        onProcessingChange?.(false);
      }
    }
  };

  const isProcessing = processing !== null;
  const progressPercent = processing 
    ? Math.round((processing.completed / processing.total) * 100)
    : 0;

  return (
    <>
      {/* Hidden native file input - now with multiple attribute */}
      <input
        ref={fileInputRef}
        type="file"
        accept={ACCEPT_STRING}
        onChange={handleFileSelect}
        disabled={disabled || isProcessing}
        multiple // ✅ Enable multi-file selection
        className="file-input-hidden"
        aria-hidden="true"
        tabIndex={-1}
      />
      
      {/* Custom styled button with progress indicator */}
      <button
        type="button"
        onClick={handleClick}
        disabled={disabled || isProcessing}
        className={`file-upload-button ${isProcessing ? 'processing' : ''}`}
        title={isProcessing 
          ? `Processing ${processing?.completed}/${processing?.total} files...`
          : `Attach files (max ${maxFiles}, images, text${CONFIG.ENABLE_VIDEO_PIPELINE ? ', video' : ''})`
        }
        aria-label="Attach files"
      >
        {isProcessing ? (
          <div className="progress-indicator">
            <svg className="spinner" viewBox="0 0 24 24">
              <circle cx="12" cy="12" r="10" fill="none" strokeWidth="2" />
            </svg>
            <span className="progress-text">{progressPercent}%</span>
          </div>
        ) : (
          <svg 
            width="20" 
            height="20" 
            viewBox="0 0 24 24" 
            fill="none" 
            stroke="currentColor" 
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
          </svg>
        )}
      </button>

      <style>{`
        .file-input-hidden {
          position: absolute;
          width: 1px;
          height: 1px;
          padding: 0;
          margin: -1px;
          overflow: hidden;
          clip: rect(0, 0, 0, 0);
          white-space: nowrap;
          border: 0;
        }

        .file-upload-button {
          display: flex;
          align-items: center;
          justify-content: center;
          width: 44px;
          height: 44px;
          padding: 0;
          background: transparent;
          border: none;
          border-radius: 999px;
          color: rgba(255, 255, 255, 0.6);
          cursor: pointer;
          transition: all 0.2s ease;
          flex-shrink: 0;
          position: relative;
        }

        .file-upload-button:hover:not(:disabled) {
          background: rgba(78, 205, 196, 0.1);
          border-color: rgba(78, 205, 196, 0.3);
          color: #4ECDC4;
        }

        .file-upload-button:focus-visible {
          outline: 2px solid var(--color-focus, #65e8ff);
          outline-offset: 2px;
          box-shadow: 0 0 0 3px rgba(78, 205, 196, 0.2);
        }

        .file-upload-button:disabled {
          opacity: 0.4;
          cursor: not-allowed;
        }

        .file-upload-button.processing {
          background: rgba(78, 205, 196, 0.15);
          border-color: rgba(78, 205, 196, 0.4);
        }

        .file-upload-button svg:not(.spinner) {
          transition: transform 0.2s ease;
        }

        .file-upload-button:hover:not(:disabled) svg:not(.spinner) {
          transform: rotate(-10deg);
        }

        .progress-indicator {
          display: flex;
          align-items: center;
          justify-content: center;
          position: relative;
          width: 24px;
          height: 24px;
        }

        .spinner {
          width: 24px;
          height: 24px;
          animation: spin 1s linear infinite;
        }

        .spinner circle {
          stroke: #4ECDC4;
          stroke-dasharray: 50;
          stroke-dashoffset: 15;
          stroke-linecap: round;
        }

        .progress-text {
          position: absolute;
          font-size: 8px;
          font-weight: bold;
          color: #4ECDC4;
        }

        @keyframes spin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
      `}</style>
    </>
  );
};
