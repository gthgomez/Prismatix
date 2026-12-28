import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileUpload } from './FileUpload';
import { AttachmentPreview } from './AttachmentPreview';
import type { FileUploadPayload } from '../types';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let reads: Array<(text: string) => void>;

beforeEach(() => {
  reads = [];
  vi.stubGlobal('FileReader', class {
    onload!: (event: { target: { result: string } }) => void;
    readAsText() {
      reads.push(result => this.onload({ target: { result } }));
    }
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function select(...files: File[]) {
  const input = container.querySelector<HTMLInputElement>('input[type=file]')!;
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
}

const text = (content: string) => new File([content], 'notes.txt', { type: 'text/plain' });

describe('Draft attachments', () => {
  it('keeps picker order and identifies equally sized files even if a later read finishes first', async () => {
    const onMultipleFiles = vi.fn<(files: FileUploadPayload[]) => void>();
    const onFileContent = vi.fn();
    const busy = vi.fn();
    act(() => root.render(<FileUpload onMultipleFiles={onMultipleFiles} onFileContent={onFileContent} onProcessingChange={busy} />));
    await select(text('alpha'), text('bravo'));
    await act(async () => reads[1]!('bravo'));
    expect(onMultipleFiles).not.toHaveBeenCalled();
    expect(busy.mock.calls).toEqual([[true]]);
    await act(async () => reads[0]!('alpha'));
    expect(busy.mock.calls).toEqual([[true], [false]]);
    expect(onMultipleFiles).toHaveBeenCalledTimes(1);
    expect(onFileContent).not.toHaveBeenCalled();
    const files = onMultipleFiles.mock.calls[0]![0];
    expect(files.map(file => file.content)).toEqual(['alpha', 'bravo']);
    const onRemove = vi.fn();
    const onClearAll = vi.fn();
    const preview = (disabled: boolean) => act(() => root.render(
      <AttachmentPreview attachments={files} onRemove={onRemove} onClearAll={onClearAll} disabled={disabled} />,
    ));
    preview(true);
    expect(container.querySelectorAll('button:disabled')).toHaveLength(3);
    preview(false);
    const remove = Array.from(container.querySelectorAll<HTMLButtonElement>('.draft-remove-btn'));
    expect(remove.map(button => button.getAttribute('aria-label'))).toEqual([
      'Remove notes.txt, File 1 · 5 B', 'Remove notes.txt, File 2 · 5 B',
    ]);
    act(() => remove[1]!.click());
    expect(onRemove).toHaveBeenCalledWith(1);
    expect(onClearAll).not.toHaveBeenCalled();
  });

  it('ignores a late read after switching away and back, preserving the next active selection', async () => {
    const onFileContent = vi.fn();
    const busy = vi.fn();
    const notice = vi.fn();
    const show = (scopeKey: string) => act(() => root.render(
      <FileUpload scopeKey={scopeKey} onFileContent={onFileContent} onProcessingChange={busy} onNotice={notice} />,
    ));
    show('first');
    await select(text('obsolete'));
    show('second');
    show('first');
    expect(notice).toHaveBeenCalledWith(expect.stringContaining('Chat changed'));
    await select(text('current'));
    await act(async () => reads[0]!('obsolete'));
    expect(onFileContent).not.toHaveBeenCalled();
    expect(busy.mock.calls).toEqual([[true], [false], [true]]);
    await act(async () => reads[1]!('current'));
    expect(onFileContent).toHaveBeenCalledTimes(1);
    expect(onFileContent).toHaveBeenCalledWith(expect.objectContaining({ content: 'current' }));
    expect(busy).toHaveBeenLastCalledWith(false);
  });

  it('keeps valid files and reports a mixed batch once after the picker closes', async () => {
    const onFileContent = vi.fn();
    const notice = vi.fn();
    act(() => root.render(<FileUpload onFileContent={onFileContent} onNotice={notice} />));
    await select(new File(['x'], 'bad.bin'), text('ok'), text('x'.repeat(301 * 1024)));
    expect(reads).toHaveLength(1);
    await act(async () => reads[0]!('ok'));
    expect(onFileContent).toHaveBeenCalledWith(expect.objectContaining({ content: 'ok' }));
    expect(notice).toHaveBeenCalledTimes(1);
    expect(notice).toHaveBeenCalledWith(expect.stringMatching(/unsupported file type.*bad\.bin.*1 more/i));
  });
});
