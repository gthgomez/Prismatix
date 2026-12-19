import React, { useLayoutEffect, useRef, useState } from 'react';
import type { CostStatus, MessageCost, RouterModel } from '../types';
import { computeCostSavings } from '../utils/costSavingsCalculator';
import '../styles/CostDetails.css';
import { formatUsd } from '../utils/costFormat';

export interface CostBadgeProps {
  cost?: MessageCost;
  model?: RouterModel | string;
  durationMs?: number;
  content?: string;
  promptTokens?: number;
  completionTokens?: number;
}

export const CostBadge: React.FC<CostBadgeProps> = ({
  cost,
  model,
  durationMs,
  promptTokens,
  completionTokens,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  // A top-layer dialog stays reachable even inside a scrolled transcript.
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!isOpen || !dialog) return;
    const trigger = triggerRef.current;
    dialog.showModal?.();
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setIsOpen(false);
      }
    };
    document.addEventListener('keydown', dismiss);
    return () => {
      document.removeEventListener('keydown', dismiss);
      dialog.close?.();
      trigger?.focus({ preventScroll: true });
    };
  }, [isOpen]);

  if (!cost) return null;

  const status: CostStatus =
    cost.status ??
    (cost.finalUsd !== undefined
      ? 'settled'
      : cost.estimatedUsd !== undefined
      ? 'estimated'
      : 'unknown');

  const amount = status === 'settled' ? cost.finalUsd
    : status === 'estimated' || status === 'pending' ? cost.estimatedUsd : undefined;
  const value = typeof amount === 'number' && Number.isFinite(amount) && amount >= 0 ? amount : undefined;

  const label =
    status === 'settled'
      ? 'final'
      : status === 'pending'
      ? 'pending'
      : status === 'unknown'
      ? 'unknown'
      : status === 'unmetered'
      ? 'unmetered'
      : 'est';
  const displayCost = value !== undefined ? `${formatUsd(value)} ${status === 'pending' ? 'est · pending' : label}`
    : status === 'settled' || status === 'estimated' ? 'amount unavailable' : label;

  // A settled total does not imply the component usage is settled. Legacy
  // messages carry no provenance: if they carry client token counts, label
  // them as estimates; if they carry none, say unavailable. Never "confirmed".
  const hasTokenSnapshot = cost.promptTokens !== undefined || cost.completionTokens !== undefined;
  const breakdownSource = cost.breakdownSource
    ?? (hasTokenSnapshot ? 'estimated' : status === 'settled' ? 'unavailable' : 'estimated');
  const tokensAvailable = breakdownSource !== 'unavailable';
  const resolvedPromptTokens = promptTokens ?? cost.promptTokens;
  const resolvedCompletionTokens = completionTokens ?? cost.completionTokens;

  const analysis = computeCostSavings({
    model,
    costUsd: value ?? 0,
    promptTokens: tokensAvailable ? resolvedPromptTokens : undefined,
    completionTokens: tokensAvailable ? resolvedCompletionTokens : undefined,
    durationMs: durationMs ?? cost.durationMs,
  });

  const showIllustration = value !== undefined && tokensAvailable &&
    resolvedPromptTokens !== undefined && resolvedCompletionTokens !== undefined &&
    analysis.baselineCostUsd > 0 && analysis.baselineCostUsd !== analysis.actualCostUsd;

  const tokenLabel = (count: number | undefined): string => {
    if (!tokensAvailable || count === undefined) return 'unavailable';
    return `${count.toLocaleString()} tok${breakdownSource === 'estimated' ? ' est.' : ''}`;
  };

  const togglePopover = (e: React.MouseEvent | React.KeyboardEvent) => {
    e.stopPropagation();
    setIsOpen((prev) => !prev);
  };

  const statusBadgeText =
    status === 'settled'
      ? 'Final Ledger'
      : status === 'pending'
      ? 'Pending Settlement'
      : status === 'unknown'
      ? 'Unknown Cost'
      : status === 'unmetered'
      ? 'Unmetered Execution'
      : 'Pre-flight Estimate';

  return (
    <span className='cost-badge-container'>
      <button
        ref={triggerRef}
        type='button'
        className={`message-model-override cost-badge-interactive ${isOpen ? 'popover-open' : ''}`}
        title={cost.pricingVersion || 'cost'}
        aria-haspopup='dialog'
        aria-expanded={isOpen}
        aria-label={`Cost: ${displayCost}. Click for details`}
        onClick={togglePopover}
      >
        <span className='cost-badge-label'>
          {displayCost}
        </span>
      </button>

      {isOpen && (
        <dialog
          ref={dialogRef}
          className='cost-intelligence-popover'
          onCancel={() => setIsOpen(false)}
          role='dialog'
          aria-label='Cost and performance intelligence'
          onClick={(event) => {
            event.stopPropagation();
            if (event.target === event.currentTarget) {
              const bounds = event.currentTarget.getBoundingClientRect();
              if (event.clientX < bounds.left || event.clientX > bounds.right ||
                  event.clientY < bounds.top || event.clientY > bounds.bottom) setIsOpen(false);
            }
          }}
        >
          <div className='popover-header'>
            <div className='popover-title'>
              <span>Cost & Performance</span>
            </div>
            <button type='button' className='cost-close' aria-label='Close cost details' onClick={() => setIsOpen(false)}>×</button>
          </div>
          <div className='cost-amount'>
            <strong>{value === undefined ? 'Amount unavailable' : `${formatUsd(value)}${status === 'pending' ? ' est.' : ''}`}</strong>
            <span className={`popover-status-badge ${status}`}>
              {statusBadgeText}
            </span>
          </div>

          {showIllustration && (
            <div className='cost-savings-banner'>
              <span className='savings-tag'>Price Illustration</span>
              <div className='savings-metric'>
                Same tokens on frontier baseline (<code>{analysis.baselineModel}</code>): <strong>{formatUsd(analysis.baselineCostUsd)}</strong>
              </div>
            </div>
          )}

          <div className='popover-metrics-grid'>
            <div className='metric-box'>
              <span className='metric-label'>Prompt</span>
              <span className='metric-val'>{tokenLabel(resolvedPromptTokens)}</span>
            </div>
            <div className='metric-box'>
              <span className='metric-label'>Output</span>
              <span className='metric-val'>{tokenLabel(resolvedCompletionTokens)}</span>
            </div>
            <div className='metric-box'>
              <span className='metric-label'>Speed</span>
              <span className='metric-val'>{analysis.tokensPerSec ? `${analysis.tokensPerSec} t/s${breakdownSource === 'estimated' ? ' est.' : ''}` : '—'}</span>
            </div>
            <div className='metric-box'>
              <span className='metric-label'>Duration</span>
              <span className='metric-val'>{analysis.durationMs ? `${(analysis.durationMs / 1000).toFixed(1)}s` : '—'}</span>
            </div>
          </div>

          {status !== 'unknown' && status !== 'unmetered' && <div className='popover-tariffs'>
            <div className='tariff-row'>
              <span>Model</span>
              <code>{model || 'Unavailable'}</code>
            </div>
            <div className='tariff-row'>
              <span>Catalog rates (in / out)</span>
              <span>{!model || analysis.modelPricing.isUnknown ? 'Unavailable'
                : `${formatUsd(analysis.modelPricing.inputRatePer1M)} / ${formatUsd(analysis.modelPricing.outputRatePer1M)} per 1M`}</span>
            </div>
            <div className='tariff-row'>
              <span>Breakdown:</span>
              <span>{breakdownSource}</span>
            </div>
            {cost.pricingVersion && (
              <div className='tariff-row pricing-ver'>
                <span>Tariff Ref:</span>
                <span>{cost.pricingVersion}</span>
              </div>
            )}
          </div>}
        </dialog>
      )}
    </span>
  );
};
