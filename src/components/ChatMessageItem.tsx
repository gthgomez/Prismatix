import '../styles/Transcript.css';
import React, { useEffect, useState } from 'react';
import type { Message } from '../types';
import { formatUsd } from '../utils/costFormat';
import { assistantModelPillDisplay, buildRouteExplanationRows } from '../modelDisplay';
import { RouteExplanationList } from './RouteExplanationList';
import { shouldShowDebateBadges } from '../debateMode';
import { CostBadge } from './CostBadge';
import { ThinkingProcess } from './ThinkingProcess';
import { FormattedMessage } from './FormattedMessage';
import { DebateView } from './DebateView';
import { PrismatixPulse } from './PrismatixPulse';
import { getCatalogEntry } from '../modelCatalog';
import { MessageActionToolbar, type MessageActionToolbarProps } from './MessageActionToolbar';
import { extractTextContent } from '../utils';
import { chatMessageItemRenderLog } from './chatMessageItemRenderLog';

export interface ChatMessageItemProps {
  message: Message;
  reportedName?: string;
  index: number;
  isStreaming: boolean;
  isWaitingFirstToken: boolean;
  defaultModelColor: string;
  isMetadataExpanded: boolean;
  onToggleMetadata: (index: number) => void;
  registerRef?: (index: number, el: HTMLDivElement | null) => void;
  onCopy?: (index: number) => void;
  onRegenerate?: (index: number, modelOverride?: string) => void;
  regenerateModels?: MessageActionToolbarProps['regenerateModels'];
  onEditPrompt?: (index: number, newContent: string) => Promise<void> | void;
  onFeedback?: (index: number, type: 'up' | 'down') => void;
  onBranch?: (index: number) => void;
  onSelectComparisonPreference?: (index: number, preferred: 'A' | 'B') => void;
  onOpenArtifact?: (index: number, content: string) => void;
}

export const ChatMessageItem: React.FC<ChatMessageItemProps> = React.memo(({
  message,
  reportedName,
  index,
  isStreaming,
  isWaitingFirstToken,
  defaultModelColor,
  isMetadataExpanded,
  onToggleMetadata,
  registerRef,
  onCopy,
  onRegenerate,
  regenerateModels,
  onEditPrompt,
  onFeedback,
  onBranch,
  onSelectComparisonPreference,
  onOpenArtifact,
}) => {
  if (import.meta.env.MODE === 'test') chatMessageItemRenderLog.push(index);
  const modelPillMeta = assistantModelPillDisplay(message, reportedName);
  const isStreamingAssistant = isStreaming && message.role === 'assistant';
  const textContent = extractTextContent(message.content);

  const allVersions = React.useMemo(() => {
    const storedVersions = (Array.isArray(message.metadata?.versions) ? message.metadata.versions : []) as Array<{
      version: number;
      content: string;
      model?: string;
      model_used?: string;
      created_at?: string;
      timestamp?: number;
    }>;
    if (storedVersions.length === 0) return [];
    const last = storedVersions[storedVersions.length - 1];
    if (last && last.content !== textContent) {
      return [...storedVersions, { version: storedVersions.length + 1, content: textContent, model_used: message.model, model: message.model }];
    }
    return storedVersions;
  }, [message.metadata?.versions, textContent, message.model]);

  const [selectedVersionIdx, setSelectedVersionIdx] = useState<number>(() =>
    allVersions.length > 0 ? allVersions.length - 1 : 0
  );

  useEffect(() => {
    if (allVersions.length > 0) {
      setSelectedVersionIdx(allVersions.length - 1);
    }
  }, [allVersions.length]);

  const activeContent = allVersions.length > 0 && allVersions[selectedVersionIdx]
    ? allVersions[selectedVersionIdx].content
    : textContent;

  const [isEditing, setIsEditing] = useState(false);
  const [checkingEdit, setCheckingEdit] = useState(false);
  const [editText, setEditText] = useState(activeContent);
  const [viewedSide, setViewedSide] = useState<'A' | 'B'>();
  const activeSide = viewedSide ?? message.comparisonResults?.preferred ?? 'A';
  const [copiedSide, setCopiedSide] = useState<'A' | 'B'>();
  useEffect(() => {
    if (!copiedSide) return;
    const timeout = window.setTimeout(() => setCopiedSide(undefined), 2000);
    return () => window.clearTimeout(timeout);
  }, [copiedSide]);
  const [copyFallback, setCopyFallback] = useState<string | null>(null);
  const copyRecoveryText = async (text: string, side: 'A' | 'B') => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(text);
      setCopiedSide(side);
      setCopyFallback(null);
    } catch {
      setCopiedSide(undefined);
      setCopyFallback(text);
    }
  };

  useEffect(() => {
    if (!isEditing) {
      setEditText(activeContent);
    }
  }, [activeContent, isEditing]);

  const handleSaveEdit = () => {
    const trimmed = editText.trim();
    if (!trimmed || checkingEdit) return;
    const pending = onEditPrompt?.(index, trimmed);
    if (pending) {
      // The parent replaces this row only after admission. A spending or
      // file check that blocks the send leaves the revision editable.
      setCheckingEdit(true);
      void pending.finally(() => setCheckingEdit(false));
    } else {
      setIsEditing(false);
    }
  };

  const handleCancelEdit = () => {
    setIsEditing(false);
    setEditText(activeContent);
  };

  return (
    <div
      className={`message message-${message.role}`}
      ref={(el) => registerRef?.(index, el)}
    >
      <div className='message-avatar'>
        <svg width='20' height='20' viewBox='0 0 24 24' fill='none' stroke='currentColor' strokeWidth='1.8' aria-hidden='true'>
          {message.role === 'user' ? (
            <>
              <circle cx='12' cy='8' r='4' />
              <path d='M4 21v-2a8 8 0 0 1 16 0v2' />
            </>
          ) : (
            <>
              <rect x='4' y='7' width='16' height='13' rx='3' />
              <path d='M12 3v4m-4 6h1m6 0h1m-7 4h6' />
            </>
          )}
        </svg>
      </div>

      <div className='message-content'>
        <div className='message-header'>
          <span className='message-role'>
            {message.role === 'user' ? 'You' : 'Assistant'}
          </span>
          {modelPillMeta.label && (
            <div className='message-metadata-container'>
              <button
                type='button'
                className={`message-model-pill ${isMetadataExpanded ? 'expanded' : ''}`}
                aria-expanded={isMetadataExpanded}
                onClick={() => onToggleMetadata(index)}
                title={modelPillMeta.title}
              >
                <span className='pill-text'>{modelPillMeta.label}</span>
                <span className='info-icon'>
                  <svg width='10' height='10' viewBox='0 0 24 24' fill='none' stroke='currentColor' strokeWidth='3'>
                    <circle cx='12' cy='12' r='10' />
                    <line x1='12' y1='16' x2='12' y2='12' />
                    <line x1='12' y1='8' x2='12.01' y2='8' />
                  </svg>
                </span>
              </button>

              {isMetadataExpanded && (
                <div className='metadata-popover'>
                  {message.provider && (
                    <div className='metadata-item'>
                      <span className='item-label'>Provider</span>
                      <span className='item-value'>{message.provider}</span>
                    </div>
                  )}
                  {message.provider && (message.modelId || message.reportedModel) && (
                    <div className='metadata-item'>
                      <span className='item-label'>Serving route ID</span>
                      <span className='item-value metadata-value-break'>{message.provider}:{message.modelId ?? message.reportedModel}</span>
                    </div>
                  )}
                  {message.modelId && (
                    <div className='metadata-item'>
                      <span className='item-label'>API ID</span>
                      <span className='item-value metadata-value-break'>{message.modelId}</span>
                    </div>
                  )}
                  {message.reportedModel && (
                    <div className='metadata-item'>
                      <span className='item-label'>Server model ID</span>
                      <span className='item-value metadata-value-break'>{message.reportedModel}</span>
                    </div>
                  )}
                  {message.routeRationale && (
                    <div className='metadata-item'>
                      <span className='item-label'>Router rationale</span>
                      <span className='item-value'>{message.routeRationale}</span>
                    </div>
                  )}
                  {message.modelOverride && message.modelOverride !== 'auto' && (
                    <div className='metadata-item'>
                      <span className='item-label'>Override</span>
                      <span className='item-value'>Manual</span>
                    </div>
                  )}
                  {message.geminiFlashThinkingLevel && (
                    <div className='metadata-item'>
                      <span className='item-label'>Thinking</span>
                      <span className='item-value'>{message.geminiFlashThinkingLevel}</span>
                    </div>
                  )}
                  {message.role === 'assistant' && (
                    <RouteExplanationList {...buildRouteExplanationRows(message)} />
                  )}
                  {message.role === 'assistant' && shouldShowDebateBadges(message) && (
                    <div className='metadata-debate-details'>
                      <div className='metadata-divider' />
                      {message.debateDegraded && (
                        <div className='metadata-item'>
                          <span className='item-label'>Review status</span>
                          <span className='item-value' style={{ color: 'var(--color-warning, #f59e0b)' }}>
                            {message.debateDegradedReason === 'debate_draft_only' ? 'Unreviewed draft' : 'Debate unavailable'}
                          </span>
                        </div>
                      )}
                      {message.debateProfile && (
                        <div className='metadata-item'>
                          <span className='item-label'>Debate</span>
                          <span className='item-value'>{message.debateProfile}</span>
                        </div>
                      )}
                      {message.debateExecutionMode && (
                        <div className='metadata-item'>
                          <span className='item-label'>Mode</span>
                          <span className='item-value'>
                            {message.debateExecutionMode === 'manual' ? 'Manual pairing' : 'Automatic pairing'}
                          </span>
                        </div>
                      )}
                      {message.debateTrigger && (
                        <div className='metadata-item'>
                          <span className='item-label'>Trigger</span>
                          <span className='item-value'>
                            {message.debateTrigger === 'auto' ? 'Auto (Complexity)' : message.debateTrigger}
                          </span>
                        </div>
                      )}
                      {message.debateModel && (
                        <div className='metadata-item'>
                          <span className='item-label'>Synth</span>
                          <span className='item-value'>{message.debateModel}</span>
                        </div>
                      )}
                      {message.debateCostNote && (
                        <div className='metadata-item'>
                          <span className='item-label'>Cost Note</span>
                          <span className='item-value'>{message.debateCostNote}</span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
          <CostBadge
            cost={message.cost}
            model={message.model}
            durationMs={message.thinkingDurationMs}
            content={typeof message.content === 'string' ? message.content : undefined}
            promptTokens={message.cost?.promptTokens}
            completionTokens={message.cost?.completionTokens}
          />
          {allVersions.length > 1 && (
            <div className='message-version-nav' role='navigation' aria-label='Response versions'>
              <button
                type='button'
                className='version-btn prev-version'
                disabled={selectedVersionIdx === 0}
                onClick={() => setSelectedVersionIdx((i) => Math.max(0, i - 1))}
                aria-label='Previous version'
                title='Previous version'
              >
                ‹
              </button>
              <span className='version-counter'>
                {selectedVersionIdx + 1} / {allVersions.length}
              </span>
              <button
                type='button'
                className='version-btn next-version'
                disabled={selectedVersionIdx === allVersions.length - 1}
                onClick={() => setSelectedVersionIdx((i) => Math.min(allVersions.length - 1, i + 1))}
                aria-label='Next version'
                title='Next version'
              >
                ›
              </button>
            </div>
          )}
          <span className='message-time'>
            {new Date(message.timestamp).toLocaleTimeString()}
          </span>
        </div>

        {/* Render images if present */}
        {message.imageData && (
          <div className='message-image-container'>
            <img
              src={`data:${message.mediaType || 'image/png'};base64,${message.imageData}`}
              alt='Uploaded content'
              className='message-image'
            />
          </div>
        )}

        {/* Restored image attachments from signed URLs / files / videos */}
        {!message.imageData && message.attachments && (
          <div className='message-attachments-row'>
            {message.attachments.map((attachment, attachmentIndex) => {
              if (attachment.isImage && attachment.storageUrl) {
                return (
                  <div className='message-image-container' key={attachmentIndex}>
                    <img
                      src={attachment.storageUrl}
                      alt={attachment.name || 'Uploaded content'}
                      className='message-image'
                    />
                  </div>
                );
              }
              if (attachment.isImage) {
                return (
                  <div className='message-image-placeholder' key={attachmentIndex}>
                    🖼 image unavailable
                  </div>
                );
              }
              if (attachment.kind === 'video') {
                return (
                  <div className='message-video-placeholder' key={attachmentIndex}>
                    🎞 video attachment
                  </div>
                );
              }
              if (attachment.kind === 'text') {
                const size = attachment.size ?? attachment.sizeBytes;
                return (
                  <div className='message-file-chip' key={attachmentIndex}>
                    📄 {attachment.name}
                    {typeof size === 'number'
                      ? ` · ${size < 1024 ? `${size} B` : `${Math.round(size / 1024)} KB`}`
                      : ''}
                  </div>
                );
              }
              return null;
            })}
          </div>
        )}

        {/* Show attachment count if multiple */}
        {message.attachments && message.attachments.length > 1 && (
          <div className='message-attachments-badge'>
            📎 {message.attachments.length} files attached
          </div>
        )}

        {message.role === 'assistant' && Boolean(message.thinkingLog?.length) && (
          <ThinkingProcess
            thoughts={message.thinkingLog}
            elapsedMs={message.thinkingDurationMs}
            isStreaming={isStreamingAssistant}
          />
        )}

        {message.role === 'user' && isEditing ? (
          <div className='message-inline-edit'>
            <textarea
              className='message-inline-edit-textarea'
              value={editText}
              readOnly={checkingEdit}
              onChange={(e) => setEditText(e.target.value)}
              onKeyDown={(e) => {
                if (checkingEdit) return;
                if (e.key === 'Escape') {
                  e.preventDefault();
                  handleCancelEdit();
                } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  handleSaveEdit();
                }
              }}
              rows={Math.min(8, Math.max(2, editText.split('\n').length))}
              aria-label='Edit prompt'
              autoFocus
            />
            <small>Submitting may incur a new charge and replace later messages in this view.</small>
            <div className='message-inline-edit-actions'>
              <button
                type='button'
                className='message-inline-edit-cancel'
                disabled={checkingEdit}
                onClick={handleCancelEdit}
              >
                Cancel
              </button>
              <button
                type='button'
                className='message-inline-edit-save'
                onClick={handleSaveEdit}
                disabled={checkingEdit || !editText.trim()}
              >
                Save &amp; Submit
              </button>
            </div>
          </div>
        ) : (
          <>
            {message.role === 'assistant' && !message.debateDegraded && Boolean(message.debateParticipants?.length) && (
              <strong className='debate-synthesis'>
                {isStreamingAssistant ? 'Synthesizing responses…' : 'Debate synthesis'}
                {message.debateModel && <span> · {message.debateModel}</span>}
              </strong>
            )}
            <div className='message-text'>
              <FormattedMessage
                content={activeContent}
                isStreaming={isStreamingAssistant}
                showCursor={isStreamingAssistant}
              />
            </div>

            {(() => {
              const imageGen = message.metadata?.imageGeneration as
                | { imageUrl?: string; prompt?: string; modelId?: string; costUsd?: number; costStatus?: string; isMock?: boolean }
                | undefined;
              if (!imageGen?.imageUrl) return null;
              const isPreview = imageGen.isMock === true
                || (imageGen.isMock == null && imageGen.imageUrl.startsWith('data:image/svg+xml'));
              const imagePrice = imageGen.costStatus === 'settled' ? formatUsd(imageGen.costUsd) : '—';
              return (
                <div
                  className='generated-image-card'
                  style={{
                    margin: '0.75rem 0',
                    borderRadius: '8px',
                    overflow: 'hidden',
                    border: '1px solid rgba(255, 255, 255, 0.1)',
                    background: '#141416',
                  }}
                >
                  <img
                    src={imageGen.imageUrl}
                    alt={isPreview ? `Preview placeholder for: ${imageGen.prompt || 'your prompt'}` : imageGen.prompt || 'Generated image'}
                    style={{
                      maxWidth: '100%',
                      maxHeight: '400px',
                      objectFit: 'contain',
                      display: 'block',
                      background: '#09090b',
                      margin: '0 auto',
                    }}
                  />
                  <div
                    style={{
                      padding: '0.5rem 0.75rem',
                      background: 'rgba(0, 0, 0, 0.35)',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      borderTop: '1px solid rgba(255, 255, 255, 0.06)',
                    }}
                  >
                    <span style={{ fontSize: '0.75rem', color: '#9ca3af' }}>
                      {isPreview ? 'Preview placeholder • Free' : `🎨 ${imageGen.modelId} • ${imagePrice === '—' ? 'Cost unknown' : imagePrice}`}
                    </span>
                    <a
                      href={imageGen.imageUrl}
                      download={isPreview ? 'prismatix-preview.svg' : 'prismatix-generated-image.png'}
                      target='_blank'
                      rel='noopener noreferrer'
                      style={{ fontSize: '0.75rem', color: '#4ECDC4', textDecoration: 'none', fontWeight: 500 }}
                    >
                      Download
                    </a>
                  </div>
                </div>
              );
            })()}

            {message.role === 'assistant' && message.debateDegraded && (
              <div
                className='debate-degraded-banner'
                role='status'
                aria-live='polite'
                style={{
                  margin: '0.5rem 0',
                  padding: '0.35rem 0.6rem',
                  borderRadius: '4px',
                  background: 'rgba(245, 158, 11, 0.1)',
                  border: '1px solid rgba(245, 158, 11, 0.3)',
                  color: 'var(--color-text)',
                  fontSize: '0.8rem',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.4rem',
                }}
              >
                <span aria-hidden='true'>⚠️</span>
                <span>
                  {message.debateDegradedReason === 'debate_draft_only'
                    ? 'The reviewers could not finish. This is the unreviewed first draft. Earlier requests may still be charged.'
                    : 'Debate could not finish. This response has no completed review.'}
                </span>
              </div>
            )}

            {message.role === 'assistant' && !message.debateDegraded && message.debateParticipants && message.debateParticipants.length > 0 && (
              <DebateView
                participants={message.debateParticipants}
                executionMode={message.debateExecutionMode}
                profile={message.debateProfile}
              />
            )}

            {message.citations && message.citations.length > 0 && (
              <div className='message-citations-container'>
                <div className='message-citations-header'>
                  <span>🔍 Sources ({message.citations.length})</span>
                </div>
                <div className='message-citations-list'>
                  {message.citations.map((c) => {
                    const label = (
                      <>
                        <span className='citation-num'>[{c.id}]</span>
                        <span className='citation-domain'>{c.domain}</span>
                        <span className='citation-title'>
                          {c.title}
                        </span>
                      </>
                    );
                    return c.url && /^https?:\/\//i.test(c.url) ? (
                      <a key={c.id} href={c.url} target='_blank' rel='noopener noreferrer'
                        className='citation-pill' title={c.snippet}>{label}</a>
                    ) : (
                      <details key={c.id}>
                        <summary className='citation-pill'>{label}</summary>
                        <strong>{c.title}</strong>
                        <p>{c.snippet}</p>
                      </details>
                    );
                  })}
                </div>
              </div>
            )}

            {message.comparisonResults && (
              <div className='comparison-results-container'>
                <div className='comparison-switch' role='group' aria-label='View comparison response'>
                  {(['A', 'B'] as const).map((side) => {
                    const result = side === 'A' ? message.comparisonResults!.modelA : message.comparisonResults!.modelB;
                    return (
                      <button type='button' className='comparison-action' key={side}
                        aria-label={`Show model ${side}`} aria-pressed={activeSide === side}
                        onClick={() => setViewedSide(side)}>
                        {side} · {result.model}
                        {result.status && result.status !== 'completed' && <span> · {result.status}</span>}
                      </button>
                    );
                  })}
                </div>
                {(['A', 'B'] as const).map((side) => {
                  const comparison = message.comparisonResults!;
                  const result = side === 'A' ? comparison.modelA : comparison.modelB;
                  const preferred = comparison.preferred === side;
                  const hasResponse = result.hasResponse ?? Boolean(result.content.trim());
                  const canChoose = hasResponse && !isStreaming && !comparison.preferencePending
                    && (!result.status || result.status === 'completed');
                  const status = result.status === 'failed' ? 'Failed'
                    : result.status === 'stopped' ? (hasResponse ? 'Stopped · partial response' : 'Stopped before a response')
                    : result.status === 'interrupted' ? (hasResponse ? 'Interrupted · partial response' : 'Interrupted before a response')
                    : result.status === 'completed' && !hasResponse ? 'No response' : '';
                  return (
                    <div key={side} data-selected={activeSide === side} className={`comparison-column model-${side.toLowerCase()} ${preferred ? 'is-preferred' : ''}`}>
                      <div className='comparison-header'>
                        <span className='comparison-model-badge'>{result.model}</span>
                        {status && <span role='status'>{status}</span>}
                        {formatUsd(result.cost) === '—' ? <span className='comparison-cost'>Cost unknown</span> : (
                          <span className='comparison-cost' aria-label={`Model ${side} cost ${result.costStatus ?? 'unknown'}: ${formatUsd(result.cost)}`}>
                            {result.costStatus === 'settled' ? '' : '~'}{formatUsd(result.cost)} · {result.costStatus ?? 'unknown'}
                          </span>
                        )}
                      </div>
                      <div className='comparison-content'>
                        <FormattedMessage content={result.content} />
                      </div>
                      <div className='comparison-footer'>
                        <button className='comparison-action' type='button' disabled={!hasResponse || isStreaming} onClick={() => void copyRecoveryText(result.content, side)}>
                          {copiedSide === side ? 'Copied' : 'Copy response'}
                        </button>
                        <button
                          className='comparison-action'
                          type='button'
                          aria-pressed={preferred}
                          disabled={!canChoose}
                          onClick={() => onSelectComparisonPreference?.(index, side)}
                        >
                          {preferred ? '✓ Preferred model' : 'Prefer this model'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {message.transcriptSaved === false && (
              <div className='transcript-unsaved-notice' role='note'>
                {message.comparisonResults?.modelA.transcriptSaved && message.comparisonResults.modelB.transcriptSaved
                  ? 'Both replies were saved individually. The side-by-side view could not be saved or confirmed.'
                  : message.comparisonResults
                    ? 'One or both replies could not be saved or confirmed.'
                    : 'This response could not be saved, or its save could not be confirmed.'}
                {' '}Copy or select it before leaving. Be aware that sending again may create a new paid request.
              </div>
            )}
            {copyFallback !== null && (
              <label className='copy-recovery-fallback'>Clipboard access failed. Select and copy this response.
                <textarea readOnly value={copyFallback} onFocus={(event) => event.currentTarget.select()} aria-label='Response text to copy manually' />
              </label>
            )}

            {isWaitingFirstToken && isStreamingAssistant && (
              <div className='message-thinking-loader'>
                <PrismatixPulse
                  color={message.model ? getCatalogEntry(message.model).color : defaultModelColor}
                  showLogo
                />
              </div>
            )}

            {/* Message Action Toolbar (Copy, Edit, Regenerate, Feedback) */}
            {(!isWaitingFirstToken || !isStreamingAssistant) && (
              <MessageActionToolbar
                role={message.role}
                content={activeContent}
                isStreaming={isStreamingAssistant}
                onCopy={() => { setCopyFallback(null); onCopy?.(index); }}
                onCopyFailure={setCopyFallback}
                onEdit={() => {
                  setEditText(activeContent);
                  setIsEditing(true);
                }}
                onRegenerate={onRegenerate ? (override) => onRegenerate(index, override) : undefined}
                regenerateModels={regenerateModels}
                onBranch={onBranch ? () => onBranch(index) : undefined}
                feedback={message.feedback}
                onFeedback={(type) => onFeedback?.(index, type)}
                hasArtifacts={message.role === 'assistant' && activeContent.includes('```')}
                onOpenArtifact={onOpenArtifact ? () => onOpenArtifact(index, activeContent) : undefined}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
});

ChatMessageItem.displayName = 'ChatMessageItem';
