import React, { useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import '../styles/KnowledgeWorkspace.css';

type Props = React.PropsWithChildren<{
  label: string;
  onClose: () => void;
  returnTo: 'history' | 'tools' | 'message';
}>;

const opener = {
  history: 'button[aria-label="Toggle conversations sidebar"]',
  tools: 'button.add-tools',
  message: '.message-more[open] > summary',
};

function canFocus(element: Element | null): element is HTMLElement {
  return element instanceof HTMLElement && element !== document.body && element.isConnected &&
    !element.matches(':disabled') && !element.closest('[inert],[hidden]') && element.getClientRects().length > 0;
}

function dialogControls(dialog: HTMLDialogElement) {
  return Array.from(dialog.querySelectorAll<HTMLElement>(
    'button, input, select, textarea, a[href], summary, iframe, [tabindex]',
  )).filter(node => node.tabIndex >= 0 && canFocus(node));
}

/** Mount only while open. A native modal makes the rest of the workspace inert.
 * A floating sidebar may unmount the opener before the dialog closes. */
export function WorkspaceDialog({ children, label, onClose, returnTo }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const previous = document.activeElement;
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    // A native dialog can focus the scrollable card at narrow widths.
    // Put keyboard users on the same control that starts the Tab cycle.
    const initial = dialog.querySelector<HTMLElement>('[data-initial-focus]') ?? dialogControls(dialog)[0];
    initial?.focus();
    return () => {
      dialog.close?.();
      const target = canFocus(previous) && !dialog.contains(previous) ? previous : document.querySelector(opener[returnTo]);
      if (canFocus(target)) target.focus();
      else document.querySelector<HTMLElement>('.chat-input')?.focus();
    };
  }, [returnTo]);

  const frame = (
    <dialog
      ref={ref}
      className='knowledge-modal-backdrop'
      aria-label={label}
      aria-modal='true'
      onCancel={event => { event.preventDefault(); onClose(); }}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}
      onFocusCapture={event => {
        // Browsers can stop once the first line of an editor is exposed.
        // Reveal its whole border when the dialog has room.
        if (event.target instanceof HTMLTextAreaElement) {
          event.target.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
        }
      }}
      onKeyDown={event => {
        if (event.key !== 'Tab' || event.defaultPrevented) return;
        const controls = dialogControls(event.currentTarget);
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (!first || !last) return;
        if (document.activeElement === (event.shiftKey ? first : last)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }}
    >
      {children}
    </dialog>
  );
  return typeof document === 'undefined' ? frame : createPortal(frame, document.body);
}
