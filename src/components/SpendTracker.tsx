import React, { useCallback, useEffect, useRef, useState } from 'react';
import '../styles/SpendTracker.css';
import { MODEL_CATALOG } from '../modelCatalog';
import { CONFIG } from '../config';
import { formatUsd } from '../utils/costFormat';
import { supabase } from '../lib/supabase';
import {
  downloadSpendCsv,
  fetchAuthoritativeCostLogs,
  filterAndGroupSpend,
  getFinanceStore,
  rangeStartUtc,
  type DateRangeFilter,
  type GroupByFilter,
  type SpendStats,
} from '../services/financeTracker';

interface SpendTrackerProps {
  refreshKey: number;
  userId?: string;
}

const EMPTY_STATS: SpendStats = {
  today: 0,
  thisWeek: 0,
  thisMonth: 0,
  allTime: 0,
  lastMessageCost: 0,
  messageCount: 0,
};

function nonNegativeNumber(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

type SpendPeriod = 'today' | 'thisWeek' | 'thisMonth' | 'allTime';
type SpendQualification = { settled: number; pending: number; estimatedLegacy: number };
type QualifiedSpend = Record<SpendPeriod, SpendQualification>;

function parseQualifiedSpend(value: unknown): QualifiedSpend | null {
  if (!value || typeof value !== 'object') return null;
  const input = value as Record<string, unknown>;
  const result = {} as QualifiedSpend;
  for (const period of ['today', 'thisWeek', 'thisMonth', 'allTime'] as const) {
    const bucket = input[period];
    if (!bucket || typeof bucket !== 'object') return null;
    const fields = bucket as Record<string, unknown>;
    const settled = nonNegativeNumber(fields.settled);
    const pending = nonNegativeNumber(fields.pending);
    const estimatedLegacy = nonNegativeNumber(fields.estimatedLegacy);
    if (settled === null || pending === null || estimatedLegacy === null) return null;
    result[period] = { settled, pending, estimatedLegacy };
  }
  return result;
}

// Keep the ledger's six decimals for sub-cent spend, including the header.
// Larger amounts use additional detail precision only when four digits would lose money.
function formatSpend(value: number | null, compact = false): string {
  if (value !== null && value >= 0.000001 && value < 0.01) return `$${value.toFixed(6)}`;
  if (compact && value !== null && Number.isFinite(value) && (value === 0 || value >= 0.01)) {
    return `$${value.toFixed(2)}`;
  }
  if (value !== null && value >= 0.01 && Number(value.toFixed(4)) !== value) return `$${value.toFixed(6)}`;
  return formatUsd(value);
}

function cacheAge(store: ReturnType<typeof getFinanceStore>): string {
  const updated = Date.parse(store.cachedAt ?? '');
  if (!Number.isFinite(updated) || updated > Date.now()) {
    const latest = store.history.reduce((time, row) => Math.max(time, Date.parse(row.date)), 0);
    return latest ? `Last update unknown. Latest receipt ${new Date(latest).toISOString().slice(0, 10)} UTC` : 'Last update unknown';
  }
  const minutes = Math.floor((Date.now() - updated) / 60_000);
  if (minutes < 1) return 'Updated just now';
  if (minutes < 60) return `Updated ${minutes} min ago`;
  if (minutes < 1440) return `Updated ${Math.floor(minutes / 60)} h ago`;
  return `Updated ${new Date(updated).toLocaleString()}`;
}

function ModelLabel({ id }: { id: string }) {
  if (!id || id === 'Unreported model') return <strong>Unreported model</strong>;
  const model = Object.prototype.hasOwnProperty.call(MODEL_CATALOG, id) ? MODEL_CATALOG[id as keyof typeof MODEL_CATALOG] : undefined;
  return <span><strong>{model?.name ?? 'Historical model'}</strong><small>Recorded ID {id}</small></span>;
}

const SpendCard: React.FC<{ label: string; value: number | null; qualified?: SpendQualification }> = ({ label, value, qualified }) => (
  <div className='spend-card'>
    <div className='spend-card-heading'>
      <div className='spend-label'>{label}</div>
      <div className='spend-value'>{formatSpend(value)}</div>
    </div>
    {qualified && <div className='spend-card-breakdown'>
      <span>Recorded as settled <b>{formatSpend(qualified.settled)}</b></span>
      <span>Pending <b>{formatSpend(qualified.pending)}</b></span>
      <span>Legacy estimate <b>{formatSpend(qualified.estimatedLegacy)}</b></span>
    </div>}
  </div>
);

async function fetchServerStats(userId?: string): Promise<{ stats: SpendStats; qualified: QualifiedSpend | null } | null> {
  try {
    const {
      data: { session },
      error: sessionError,
    } = await supabase.auth.getSession();

    if (sessionError || !session?.access_token || !CONFIG.SUPABASE_URL || (userId && session.user?.id !== userId)) {
      return null;
    }

    const base = CONFIG.SUPABASE_URL.replace(/\/$/, '');
    const endpoint = `${base}/functions/v1/spend_stats`;

    const response = await fetch(endpoint, {
      method: 'GET',
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        ...(CONFIG.SUPABASE_ANON_KEY ? { apikey: CONFIG.SUPABASE_ANON_KEY } : {}),
      },
    });

    if (!response.ok) return null;

    const data = await response.json() as Record<string, unknown>;
    const today = nonNegativeNumber(data.today);
    const thisWeek = nonNegativeNumber(data.thisWeek);
    const thisMonth = nonNegativeNumber(data.thisMonth);
    const allTime = nonNegativeNumber(data.allTime);
    const lastMessageCost = nonNegativeNumber(data.lastMessageCost);
    const messageCount = nonNegativeNumber(data.messageCount);
    if (today === null || thisWeek === null || thisMonth === null || allTime === null
      || lastMessageCost === null || messageCount === null || !Number.isSafeInteger(messageCount)) return null;
    const totals = { today, thisWeek, thisMonth, allTime, lastMessageCost, messageCount };
    const breakdown = parseQualifiedSpend(data.qualified);
    const consistent = breakdown && (Object.keys(breakdown) as SpendPeriod[]).every(period => {
      const { settled, pending, estimatedLegacy } = breakdown[period];
      return Math.abs(settled + pending + estimatedLegacy - totals[period]) < 0.0000005;
    });
    return { stats: totals, qualified: consistent ? breakdown : null };
  } catch {
    return null;
  }
}

export const SpendTracker: React.FC<SpendTrackerProps> = ({ refreshKey, userId }) => {
  const [stats, setStats] = useState<SpendStats>(EMPTY_STATS);
  const [qualifiedStats, setQualifiedStats] = useState<QualifiedSpend | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'overview' | 'breakdown'>('overview');
  const [dateRange, setDateRange] = useState<DateRangeFilter>('all');
  const [groupBy, setGroupBy] = useState<GroupByFilter>('model');
  const [syncState, setSyncState] = useState<'idle' | 'syncing' | 'error'>('syncing');
  const [syncMessage, setSyncMessage] = useState('');
  const [lastSyncAt, setLastSyncAt] = useState<number | null>(null);
  const panelId = React.useId();
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const refreshCycleRef = useRef(0);
  const refreshTimersRef = useRef<number[]>([]);
  const activeRequestIdRef = useRef(0);
  const widgetRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const close = () => {
    setIsOpen(false);
    triggerRef.current?.focus();
  };

  const refreshStats = useCallback(async () => {
    const requestId = ++activeRequestIdRef.current;
    setSyncState('syncing');
    setSyncMessage('');

    const serverStats = await fetchServerStats(userId);
    if (activeRequestIdRef.current !== requestId) {
      return;
    }

    if (serverStats) {
      setStats(serverStats.stats);
      setQualifiedStats(serverStats.qualified);
      setSyncState('idle');
      setLastSyncAt(Date.now());
      return;
    }

    setSyncState('error');
    setSyncMessage('Unable to sync spend right now.');
  }, [userId]);

  useEffect(() => {
    refreshCycleRef.current += 1;
    const cycleId = refreshCycleRef.current;

    for (const timeoutId of refreshTimersRef.current) {
      window.clearTimeout(timeoutId);
    }
    refreshTimersRef.current = [];

    // Poll a few times after refresh requests to absorb eventual DB consistency.
    const retryDelaysMs = [0, 450, 1200, 2500];
    for (const delay of retryDelaysMs) {
      const timeoutId = window.setTimeout(() => {
        if (refreshCycleRef.current !== cycleId) return;
        void refreshStats();
      }, delay);
      refreshTimersRef.current.push(timeoutId);
    }

    return () => {
      activeRequestIdRef.current += 1;
      for (const timeoutId of refreshTimersRef.current) {
        window.clearTimeout(timeoutId);
      }
      refreshTimersRef.current = [];
    };
  }, [refreshKey, refreshStats]);

  useEffect(() => {
    let timer: number;
    const scheduleMidnight = () => {
      const now = new Date();
      const midnight = new Date(now);
      midnight.setUTCHours(24, 0, 0, 0);
      timer = window.setTimeout(() => {
        setLastSyncAt(null);
        setQualifiedStats(null);
        void refreshStats();
        scheduleMidnight();
      }, midnight.getTime() - now.getTime());
    };
    scheduleMidnight();
    return () => window.clearTimeout(timer);
  }, [refreshStats]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (!widgetRef.current) return;
      if (!widgetRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const stateLabel = syncState === 'syncing'
    ? 'Syncing'
    : syncState === 'error'
      ? (lastSyncAt ? 'Stale' : 'Unavailable')
      : 'Server';
  const popoverStatus =
    syncState === 'syncing' ? 'Syncing' : syncState === 'error' ? 'Sync issue' : 'Server data';
  // Zero spend is secondary information: keep it readable but visually quiet so
  // the routing mode (the thing that actually changes behaviour) leads.
  const isQuiet = stats.today === 0 && syncState !== 'error';

  const local = isOpen && activeTab === 'breakdown' ? getFinanceStore(userId) : null;
  const groups = local ? filterAndGroupSpend(local.history, dateRange, groupBy) : [];
  const range = activeTab === 'breakdown' ? dateRange : 'all';
  const start = rangeStartUtc(range);
  const csvScope = start ? `since ${start.slice(0, 10)} UTC` : 'for all time';
  const headerTotal = lastSyncAt ? formatSpend(stats.today, true) : '—';
  const exportLedger = async () => {
    if (!userId || exporting) return;
    setExporting(true);
    setExportError('');
    try {
      const logs = await fetchAuthoritativeCostLogs(supabase, { userId, since: start });
      // A switch or sign-out while pages were loading must cancel the download.
      const { data: { session }, error } = await supabase.auth.getSession();
      if (error || session?.user.id !== userId || !widgetRef.current) return;
      downloadSpendCsv(logs);
    } catch {
      setExportError('Complete server cost records could not be loaded. Retry when connected.');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className='spend-widget' ref={widgetRef} onKeyDown={(event) => {
      if (event.key === 'Escape' && isOpen && !event.defaultPrevented) {
        event.stopPropagation();
        close();
      }
    }}>
      <button
        type='button'
        className={`spend-pill${isQuiet ? ' is-quiet' : ''}`}
        ref={triggerRef}
        onClick={() => setIsOpen((prev) => !prev)}
        aria-expanded={isOpen}
        aria-controls={isOpen ? panelId : undefined}
        aria-label={`Spend today (UTC) ${headerTotal} USD · ${stateLabel}. View spend analytics`}
        title='View spend analytics. Server totals can include pending and estimated costs.'
      >
        <span className='spend-pill-value'>{headerTotal}</span>
        <span className='spend-pill-label'>Today · USD</span>
        <span className={`spend-pill-state ${syncState}`}>{stateLabel}</span>
      </button>

      {isOpen && (
        <aside className='spend-popover' id={panelId} aria-label='Spend analytics'>
          <div className='spend-popover-header'>
            <h2>Spend analytics</h2>
            <span className={`sync-indicator ${syncState}`}>{popoverStatus}</span>
            <button type='button' className='popover-close' aria-label='Close spend analytics' onClick={close}>×</button>
          </div>

          <div className='spend-views' role='group' aria-label='Spend view'>
            <button type='button' aria-pressed={activeTab === 'overview'} onClick={() => setActiveTab('overview')}>Overview</button>
            <button type='button' aria-pressed={activeTab === 'breakdown'} onClick={() => setActiveTab('breakdown')}>Breakdown</button>
          </div>

          {activeTab === 'overview' ? (
            <>
              <div className='spend-grid'>
                <SpendCard label='Today · UTC' value={lastSyncAt ? stats.today : null} qualified={qualifiedStats?.today} />
                <SpendCard label='This week' value={lastSyncAt ? stats.thisWeek : null} qualified={qualifiedStats?.thisWeek} />
                <SpendCard label='This month' value={lastSyncAt ? stats.thisMonth : null} qualified={qualifiedStats?.thisMonth} />
                <SpendCard label='All time' value={lastSyncAt ? stats.allTime : null} qualified={qualifiedStats?.allTime} />
              </div>
              <p className='spend-qualification-note'>
                Server totals include pending and estimated costs where present. {qualifiedStats
                  ? 'Totals include settled memory processing.'
                  : 'A consistent status breakdown is unavailable.'} Periods use UTC.
              </p>
              <div className='spend-last'>
                <div className='last-msg-row'>
                  <span className='label'>Last message</span>
                  <span className='value'>{lastSyncAt ? formatSpend(stats.lastMessageCost) : '—'}</span>
                </div>
                <div className='msg-count-row'>
                  <span className='label'>Total chat messages</span>
                  <span className='value'>{lastSyncAt ? stats.messageCount : '—'}</span>
                </div>
              </div>
            </>
          ) : local && (
            <section className='spend-breakdown-section' aria-label='Local chat receipts'>
              <p className='spend-qualification-note'>
                <strong>Local chat receipts</strong> · {cacheAge(local)}. This browser keeps up to 500 receipts. Records may be incomplete or stale.
              </p>
              <div className='spend-filters'>
                <select aria-label='Filter date range' value={dateRange} onChange={(e) => setDateRange(e.target.value as DateRangeFilter)}>
                  <option value='all'>All time</option>
                  <option value='today'>Today (UTC)</option>
                  <option value='7d'>Last 7 days</option>
                  <option value='30d'>Last 30 days</option>
                </select>
                <select aria-label='Group spend by' value={groupBy} onChange={(e) => setGroupBy(e.target.value as GroupByFilter)}>
                  <option value='model'>By model</option>
                  <option value='provider'>By provider</option>
                  <option value='conversation'>By conversation</option>
                </select>
              </div>
              {!groups.length ? <p>No local receipts for this selection.</p> : (
                <ul className='spend-groups' tabIndex={0} aria-label='Grouped receipts'>
                  {groups.map((g) => (
                    <li key={g.groupKey}>
                      <div className='spend-group-total'>
                        {groupBy === 'model' ? <ModelLabel id={g.groupKey} /> : <strong>{g.groupKey}</strong>}
                        <strong>{formatSpend(g.totalCost)}</strong>
                      </div>
                      <div className='spend-group-details'>
                        {g.count} {g.count === 1 ? 'receipt' : 'receipts'}
                        {g.settledCost > 0 && ` · Settled ${formatSpend(g.settledCost)}`}
                        {g.pendingCost > 0 && ` · Pending ${formatSpend(g.pendingCost)}`}
                        {g.estimatedCost > 0 && ` · Estimated ${formatSpend(g.estimatedCost)}`}
                        {g.unknownCost > 0 && ` · Unconfirmed ${formatSpend(g.unknownCost)}`}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          <p className='spend-export-note'>CSV includes server chat records {csvScope}. Memory charges are excluded.</p>
          <button
            type='button'
            className='spend-csv-btn'
            onClick={() => void exportLedger()}
            disabled={!userId || exporting}
          >
            {exporting ? 'Loading records…' : 'Export Spend CSV'}
          </button>
          {exportError && <p className='spend-error' role='alert'>{exportError}</p>}
          <div className='spend-sync-note'>
            {syncState === 'error' && (
              <span className='spend-error'>
                {syncMessage} <button type='button' className='spend-retry-btn' onClick={() => void refreshStats()}>Retry</button>
              </span>
            )}
            {lastSyncAt && <span>Server totals last synced {new Date(lastSyncAt).toLocaleString()}.</span>}
          </div>
        </aside>
      )}
    </div>
  );
};
