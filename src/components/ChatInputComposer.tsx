import React from 'react';
import '../styles/CompactComposer.css';
import { AttachmentPreview } from './AttachmentPreview';
import { FileUpload } from './FileUpload';
import { ComposerModelPicker } from './ComposerModelPicker';
import type { FileUploadPayload, GeminiFlashThinkingLevel, RouterModel } from '../types';
import type { ComposerSendValidationView } from '../sendValidationPresentation';
import type { DebateSelection } from '../debateMode';
import type { ProviderId } from '../providerRegistry';
import type { PromptStarter, SendBlockedReason, StreamOutcomeState } from './chatTypes';
import type { ModelPickerPreferencesHook } from '../hooks/useModelPickerPreferences';
import type { ServingRoute } from '../../supabase/functions/_shared/serving_routes.ts';
import { formatUsd } from '../utils/costFormat';
export type { PromptStarter };

function outcomeSummary(turn: StreamOutcomeState | null): string {
  if (!turn) return '';
  if (turn.status === 'cancelled' || turn.receiptStatus === 'cancelled') return 'Response stopped';
  if (turn.status === 'interrupted') return turn.error || 'Response interrupted';
  if (turn.status === 'error' || turn.receiptStatus === 'failed') return turn.error || 'Execution failed';
  if (turn.receiptStatus === 'indeterminate') return 'Execution indeterminate';
  if (turn.status === 'comparison') {
    const cost = turn.settledUsd === undefined ? 'Check each receipt for charges.' : `Combined total ${formatUsd(turn.settledUsd)}.`;
    return `Comparison ended. ${turn.completedResponses} of 2 responses complete. ${cost}`;
  }
  if (turn.settlementState === 'settled') {
    return turn.settledUsd === undefined ? 'Usage recorded' : `Usage recorded at ${formatUsd(turn.settledUsd)}`;
  }
  return turn.settlementState === 'released' ? 'Reservation released' : 'Usage recording pending';
}

export interface ChatInputComposerProps {
  input: string;
  inputRef: React.RefObject<HTMLTextAreaElement>;
  onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  onSend: () => void;
  onStop: () => void;
  isStreaming: boolean;
  isSendPending?: boolean;
  isWaitingFirstToken: boolean;
  sendBlockedReason: SendBlockedReason;
  sendBlockedTitles: Record<string, string>;
  hasPendingVideoUploads: boolean;
  draftAttachments: FileUploadPayload[];
  onRemoveAttachment: (index: number) => void;
  onClearAllAttachments: () => void;
  onFileSelect: (payload: FileUploadPayload) => void;
  onMultipleFiles: (payloads: FileUploadPayload[]) => void;
  onFilePickerReady?: (openPicker: () => void) => void;
  fileScopeKey?: string;
  onFileProcessingChange?: (reading: boolean) => void;
  onFileNotice?: (message: string) => void;
  currentModel: RouterModel;
  manualModelOverride: string | null;
  debateSelection: DebateSelection;
  comparisonMode?: boolean;
  workflowCostNotice?: string;
  enabledProviders: ReadonlySet<ProviderId>;
  routes: ServingRoute[];
  preferences: ModelPickerPreferencesHook;
  geminiFlashThinkingLevel?: GeminiFlashThinkingLevel;
  onModelSelect: (model: string) => void;
  onClearOverride: () => void;
  onGeminiThinkingChange?: (level: GeminiFlashThinkingLevel) => void;
  onOpenProviderSettings: () => void;
  openRoutingDebateMenu: () => void;
  showPromptStarters: boolean;
  promptStarters: PromptStarter[];
  onSelectPromptStarter: (prompt: string) => void;
  streamOutcome: StreamOutcomeState | null;
  contextExcludedCount: number;
  duplicateNotice: string | null;
  composerValidationView: ComposerSendValidationView | null;
  onRetryWorkspace?: () => void;
  providerSetupBlocked?: boolean;
  providerSetupChecking?: boolean;
  providerSetupIssue?: string;
  providerSetupNeedsEnable?: boolean;
  providerSetupVerifyAvailable?: boolean;
  onVerifyProviderKeys?: () => void;
  onOpenPromptLibrary?: () => void;
  onOpenUrlIngestion?: () => void;
  onOpenDocComparison?: () => void;
  onOpenImageGen?: () => void;
  webSearchEnabled?: boolean;
  onToggleWebSearch?: () => void;
  researchMode?: boolean;
  onToggleResearch?: () => void;
  isRecordingVoice?: boolean;
  onToggleVoiceDictation?: () => void;
}

export const ChatInputComposer: React.FC<ChatInputComposerProps> = ({
  input,
  inputRef,
  onChange,
  onKeyDown,
  onSend,
  onStop,
  isStreaming,
  isSendPending = false,
  isWaitingFirstToken,
  sendBlockedReason,
  sendBlockedTitles,
  hasPendingVideoUploads,
  draftAttachments,
  onRemoveAttachment,
  onClearAllAttachments,
  onFileSelect,
  onMultipleFiles,
  onFilePickerReady,
  fileScopeKey,
  onFileProcessingChange,
  onFileNotice,
  currentModel,
  manualModelOverride,
  debateSelection,
  comparisonMode = false,
  workflowCostNotice,
  enabledProviders,
  routes,
  preferences,
  geminiFlashThinkingLevel,
  onModelSelect,
  onClearOverride,
  onGeminiThinkingChange,
  onOpenProviderSettings,
  openRoutingDebateMenu,
  showPromptStarters,
  promptStarters,
  onSelectPromptStarter,
  streamOutcome,
  contextExcludedCount,
  duplicateNotice,
  composerValidationView,
  onRetryWorkspace,
  providerSetupBlocked = false,
  providerSetupChecking = false,
  providerSetupIssue,
  providerSetupNeedsEnable = false,
  providerSetupVerifyAvailable = false,
  onVerifyProviderKeys,
  onOpenPromptLibrary,
  onOpenUrlIngestion,
  onOpenDocComparison,
  onOpenImageGen,
  webSearchEnabled = false,
  onToggleWebSearch,
  researchMode = false,
  onToggleResearch,
  isRecordingVoice = false,
  onToggleVoiceDictation,
}) => {
  const tools = React.useRef<HTMLDialogElement>(null);
  React.useLayoutEffect(() => {
    const input = inputRef.current;
    const row = input?.closest<HTMLElement>('.input-row');
    const viewport = row?.closest<HTMLElement>('.chat-container');
    if (!input || !row || !viewport || typeof ResizeObserver === 'undefined') return;
    // The keyboard, zoom or a new recovery banner can move a focused draft
    // outside the visible column without a focus or window resize event.
    const reveal = () => {
      if (document.activeElement !== input) return;
      const bounds = viewport.getBoundingClientRect();
      const content = row.getBoundingClientRect();
      if (content.top < bounds.top || content.bottom > bounds.bottom) {
        (content.height <= bounds.height ? row : input).scrollIntoView({ block: 'nearest', behavior: 'instant' });
      }
    };
    const observer = new ResizeObserver(reveal);
    observer.observe(viewport);
    observer.observe(row);
    const messages = viewport.querySelector('.chat-messages');
    if (messages) observer.observe(messages);
    const notices = new MutationObserver(reveal);
    notices.observe(viewport, { childList: true });
    input.addEventListener('focus', reveal);
    input.addEventListener('input', reveal);
    return () => {
      observer.disconnect();
      notices.disconnect();
      input.removeEventListener('focus', reveal);
      input.removeEventListener('input', reveal);
    };
  }, [inputRef]);
  const busy = isStreaming || isSendPending;
  const [announceBudgetCheck, setAnnounceBudgetCheck] = React.useState(false);
  React.useEffect(() => {
    if (!isSendPending || isStreaming) {
      setAnnounceBudgetCheck(false);
      return;
    }
    // A fast preflight should not compete with the actual stream start.
    const timer = window.setTimeout(() => setAnnounceBudgetCheck(true), 800);
    return () => window.clearTimeout(timer);
  }, [isSendPending, isStreaming]);
  const outcome = outcomeSummary(streamOutcome);
  const completed = streamOutcome?.status === 'receipt' &&
    (streamOutcome.receiptStatus === undefined || streamOutcome.receiptStatus === 'completed');
  const announcement = completed ? `Response complete. ${outcome}.` : outcome;
  const unsaved = streamOutcome?.saveUnconfirmed
    ? ' Save unconfirmed. Copy the response before leaving.' : '';
  const switches = [
    { name: 'Search web', title: 'Web search with your provider key', enabled: webSearchEnabled, toggle: onToggleWebSearch },
    { name: 'Research', title: 'Multi-source research workflow', enabled: researchMode, toggle: onToggleResearch },
  ];
  const actions = [
    { name: 'Prompt templates library', className: 'prompt-library-btn', run: onOpenPromptLibrary },
    { name: 'Read web page URL', className: 'url-ingest-btn', run: onOpenUrlIngestion },
    { name: 'Compare two documents', className: 'doc-compare-btn', run: onOpenDocComparison },
    { name: 'Generate image (BYOK)', className: 'image-gen-btn', run: onOpenImageGen },
  ];

  return (
    <div className='chat-input-container compact-composer'>
      <div className='input-wrapper'>
        {workflowCostNotice && !busy && <div className='workflow-cost-notice' id='workflow-cost'>{workflowCostNotice}</div>}
        {isSendPending && <div className='send-preflight-status'>Checking your daily budget before sending. Your draft is held in this tab.</div>}
        {sendBlockedReason === 'files' && <div className='send-preflight-status' role='status'>Reading your attachments. Wait until the file names appear before sending.</div>}
        {providerSetupBlocked && (
          <div id='provider-setup-reason' className='provider-setup-composer-status' role='status'>
            <span>{providerSetupChecking
              ? 'Checking provider setup — sending will be available in a moment. Your draft stays here.'
              : providerSetupIssue
                ? `Sending is paused. ${providerSetupIssue} Your draft stays here.`
              : providerSetupNeedsEnable
                ? 'Sending is paused. Enable a provider in Provider Settings to send. Your draft stays here.'
                : providerSetupVerifyAvailable
                  ? 'Sending is paused. Verify your saved provider key to continue; your draft stays here.'
                  : 'Sending is paused. Your draft stays here until a provider is connected.'}</span>
            {providerSetupChecking ? null : providerSetupIssue || providerSetupNeedsEnable ? (
              <button type='button' onClick={onOpenProviderSettings}>Provider Settings</button>
            ) : providerSetupVerifyAvailable && onVerifyProviderKeys ? (
              <button type='button' onClick={onVerifyProviderKeys}>Verify provider keys</button>
            ) : (
              <button type='button' onClick={onOpenProviderSettings}>Connect a provider</button>
            )}
            {!providerSetupChecking && !providerSetupIssue && providerSetupVerifyAvailable && <button type='button' className='provider-setup-settings-button' onClick={onOpenProviderSettings}>Provider Settings</button>}
          </div>
        )}
        <AttachmentPreview
          disabled={isSendPending}
          attachments={draftAttachments}
          onRemove={onRemoveAttachment}
          onClearAll={onClearAllAttachments}
        />

        {/* Input Row */}
        <div className='input-row glass-surface' data-glass-variant='floating' data-glass-mode='glass'>
          <div className='composer-primary-row'>
            <textarea
              ref={inputRef}
              value={input}
              onChange={onChange}
              onKeyDown={onKeyDown}
              placeholder={
                draftAttachments.length > 0
                  ? hasPendingVideoUploads
                    ? 'Video is processing... sending is disabled until ready.'
                    : 'Add a message (optional)...'
                  : 'Ask anything…'
              }
              aria-label='Message Prismatix'
              className='chat-input'
              readOnly={isSendPending}
              aria-describedby={isStreaming ? 'composer-stream-status' : undefined}
              rows={1}
            />
          </div>
          <div className='composer-tool-row'>
            <button
              type='button'
              className='composer-tool-btn add-tools'
              aria-label='Add files and tools'
              title='Add files and tools'
              aria-haspopup='dialog'
              disabled={busy}
              onClick={(event) => { event.currentTarget.focus(); tools.current?.showModal(); }}
            >
              <svg width='20' height='20' viewBox='0 0 20 20' aria-hidden='true'>
                <path d='M3 10h14M10 3v14' fill='none' stroke='currentColor' strokeWidth='1.8' strokeLinecap='round' />
              </svg>
            </button>
            {/* Keep the native input mounted for direct attachment shortcuts. */}
            <dialog
              className='composer-tools-dialog'
              ref={tools}
              aria-label='Add files and tools'
              onClick={(event) => {
                if (event.target === event.currentTarget) tools.current?.close();
              }}
            >
              <div role='group' aria-label='Composer tools' className='composer-tools-list'>
                <header>
                  <strong>Files and tools</strong>
                  <button type='button' aria-label='Close tools' onClick={() => tools.current?.close()}>×</button>
                </header>
                <div className='composer-file-action' onClick={(event) => {
                  if ((event.target as Element).closest('button')) tools.current?.close();
                }}>
                  <FileUpload
                    scopeKey={fileScopeKey}
                    onProcessingChange={onFileProcessingChange}
                    onNotice={onFileNotice}
                    onFileContent={onFileSelect}
                    onMultipleFiles={onMultipleFiles}
                    onPickerReady={onFilePickerReady}
                    disabled={busy}
                    maxFiles={10}
                  />
                </div>
                {switches.map(({ name, title, enabled, toggle }) => toggle && (
                  <button key={name} type='button' disabled={busy} title={title} aria-pressed={enabled}
                    onClick={() => { tools.current?.close(); toggle(); }}>
                    {name}<span aria-hidden='true'>{enabled ? 'On' : 'Off'}</span>
                  </button>
                ))}
                {actions.map(({ name, className, run }) => run && (
                  <button key={name} type='button' className={className} disabled={busy}
                    onClick={() => { tools.current?.close(); run(); }}>
                    {name}
                  </button>
                ))}
              </div>
            </dialog>
          </div>
          {switches.some(({ enabled, toggle }) => enabled && toggle) && (
            <div className='composer-active-tools'>
              {switches.map(({ name, enabled, toggle }) => enabled && toggle && (
                <button key={name} type='button' disabled={busy} aria-label={`Turn off ${name}`} onClick={toggle}>
                  {name} <span aria-hidden='true'>×</span>
                </button>
              ))}
            </div>
          )}
          <div className='composer-model-bar'>
            {comparisonMode ? (
              <button type="button" className="composer-mode-switch" disabled={busy}
                onClick={openRoutingDebateMenu} aria-controls="arctic-routing-panel">
                Compare · 2 models
              </button>
            ) : <ComposerModelPicker
              currentModel={currentModel}
              manualModelOverride={manualModelOverride}
              enabledProviders={enabledProviders}
              routes={routes}
              preferences={preferences}
              inputRef={inputRef}
              geminiFlashThinkingLevel={geminiFlashThinkingLevel}
              debateSelection={debateSelection}
              onModelSelect={onModelSelect}
              onClearOverride={onClearOverride}
              onGeminiThinkingChange={onGeminiThinkingChange}
              onOpenProviderSettings={onOpenProviderSettings}
              disabled={busy}
            />}
          </div>
          {onToggleVoiceDictation && (
            <button
              type='button'
              className={`composer-tool-btn voice-dictation-btn ${isRecordingVoice ? 'is-recording' : ''}`}
              onClick={onToggleVoiceDictation}
              disabled={busy}
              aria-label={isRecordingVoice ? 'Stop voice recording' : 'Voice dictation'}
              title={isRecordingVoice ? 'Stop voice recording' : 'Voice dictation (speech to text)'}
              aria-pressed={isRecordingVoice}
            >
              <svg width='18' height='18' viewBox='0 0 24 24' fill='none' stroke='currentColor' strokeWidth='2' strokeLinecap='round' strokeLinejoin='round' aria-hidden='true'>
                <path d='M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z' />
                <path d='M19 10v2a7 7 0 0 1-14 0v-2' />
                <line x1='12' y1='19' x2='12' y2='23' />
                <line x1='8' y1='23' x2='16' y2='23' />
              </svg>
            </button>
          )}
          <button
            type='button'
            onClick={onSend}
            disabled={sendBlockedReason !== null}
            className='send-button'
            data-state={sendBlockedReason ?? 'ready'}
            aria-describedby={providerSetupBlocked ? 'provider-setup-reason' : workflowCostNotice && !busy ? 'workflow-cost' : undefined}
            aria-label={sendBlockedTitles[sendBlockedReason ?? 'ready']}
            title={sendBlockedTitles[sendBlockedReason ?? 'ready']}
          >
            {isWaitingFirstToken ? (
              <div className='loading-spinner' />
            ) : (
              <svg
                width='20'
                height='20'
                viewBox='0 0 24 24'
                fill='none'
                stroke='currentColor'
                strokeWidth='2'
              >
                <line x1='22' y1='2' x2='11' y2='13' />
                <polygon points='22 2 15 22 11 13 2 9 22 2' />
              </svg>
            )}
          </button>
          {isStreaming && (
            <button
              type='button'
              onClick={() => {
                inputRef.current?.focus();
                onStop();
              }}
              className='stop-button'
              title='Stop generating'
              aria-label='Stop generating'
            >
              <svg
                width='18'
                height='18'
                viewBox='0 0 24 24'
                fill='currentColor'
                stroke='currentColor'
                strokeWidth='2'
              >
                <rect x='6' y='6' width='12' height='12' rx='2' />
              </svg>
            </button>
          )}
        </div>

        {showPromptStarters && (
          <div className='prompt-starters-section' aria-label='Suggested starting points'>
            <div className='prompt-starters-grid'>
              {promptStarters.map((starter) => (
                <button
                  key={starter.title}
                  type='button'
                  className='prompt-starter-chip'
                  onClick={() => onSelectPromptStarter(starter.prompt)}
                >
                  <span className='starter-chip-title'>{starter.title}</span>
                  <span aria-hidden='true'>↗</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Keep one region mounted. An explicit live section avoids Orca's
            status-bar event throttling when the first reply also adds controls. */}
        <div id='composer-stream-status' className='composer-stream-status' aria-live='polite' aria-atomic='true'>
          {isStreaming ? 'Receiving a response. You can draft your next message.'
            : isSendPending && announceBudgetCheck ? 'Checking your daily budget. Your draft is held in this tab.'
            : announcement + unsaved}
        </div>
        {streamOutcome && streamOutcome.status !== 'comparison' && (
          <div className='stream-outcome'>
            <span>{outcome}</span>
            <details className='receipt-details'>
              <summary>Receipt details</summary>
              <div>
                Settlement: {streamOutcome.settlementState ?? 'pending'}
                {streamOutcome.receiptStatus && <span> · Status: {streamOutcome.receiptStatus}</span>}
                {streamOutcome.terminalOutcome && <span> · Outcome: {streamOutcome.terminalOutcome}</span>}
                {streamOutcome.executionId && <span> · Execution: {streamOutcome.executionId}</span>}
              </div>
            </details>
          </div>
        )}

        {/* PX07: bounded-context indicator — older messages are excluded */}
        {contextExcludedCount > 0 && (
          <div className='context-out-of-window-indicator' role='status'>
            {contextExcludedCount} older message
            {contextExcludedCount === 1 ? ' is' : 's are'} outside the current context.
          </div>
        )}

        {/* PX07: duplicate_request — the turn already exists; no re-dispatch */}
        {duplicateNotice && (
          <div className='duplicate-request-notice' role='status' aria-live='polite'>
            {duplicateNotice}
          </div>
        )}

        {composerValidationView && (
          <div className='send-validation-error' role='alert' aria-live='polite'>
            <p className='send-validation-summary'>{composerValidationView.summary}</p>
            {onRetryWorkspace && (
              <button type='button' className='send-validation-routing-cta' onClick={onRetryWorkspace}>
                Retry workspace
              </button>
            )}
            {composerValidationView.detail && (
              <p className='send-validation-detail'>{composerValidationView.detail}</p>
            )}
            {composerValidationView.showRoutingCta && (
              <button
                type='button'
                className='send-validation-routing-cta'
                onClick={openRoutingDebateMenu}
              >
                Open routing & debate
              </button>
            )}
            {composerValidationView.showProviderCta && (
              <button
                type='button'
                className='send-validation-routing-cta send-validation-provider-cta'
                onClick={onOpenProviderSettings}
              >
                Open Provider Settings
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
