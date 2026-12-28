import type { SupabaseClient } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';
import { CONFIG } from '../config';

const STORAGE_KEY = 'prismatix_finance_v1';

function financeKey(userId?: string): string {
  return userId ? `${STORAGE_KEY}.${userId}` : STORAGE_KEY;
}

export interface FinanceEntry {
  date: string;
  /** Server model id, or an explicit label when the router did not report it. */
  model: string;
  cost: number;
  pricingVersion?: string;
  provider?: string;
  conversationId?: string;
  costStatus?: 'settled' | 'estimated' | 'estimated_legacy' | 'pending' | 'unknown';
  /**
   * Provenance of promptTokens/completionTokens. `unavailable` means the
   * total is settled but the breakdown is unknown — the token fields are
   * deliberately omitted rather than reported as zero.
   */
  breakdownSource?: 'confirmed' | 'estimated' | 'unavailable';
  promptTokens?: number;
  completionTokens?: number;
  executionId?: string;
}

export interface FinanceStore {
  history: FinanceEntry[];
  cachedAt?: string;
  totals: {
    week: number;
    month: number;
  };
}

export interface SpendStats {
  today: number;
  thisWeek: number;
  thisMonth: number;
  allTime: number;
  lastMessageCost: number;
  messageCount: number;
}

const EMPTY_STORE: FinanceStore = {
  history: [],
  totals: { week: 0, month: 0 },
};

function roundUsd(value: number): number {
  // Storage precision is numeric(12,6). Rounding to 4dp silently changed a
  // real $0.000075 receipt into $0.0001 in the local cache and CSV export.
  return Math.round(value * 1_000_000) / 1_000_000;
}

function currentDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function safeParse(input: string | null): FinanceStore {
  if (!input) return EMPTY_STORE;

  try {
    const parsed = JSON.parse(input) as FinanceStore;
    if (!Array.isArray(parsed.history) || !parsed.totals) return EMPTY_STORE;
    // Old or damaged local data is advisory. Do not let malformed rows
    // crash the panel or turn an omitted cost status into a settlement.
    const history = parsed.history.filter((entry) => entry && typeof entry.date === 'string'
      && Number.isFinite(Date.parse(entry.date)) && typeof entry.model === 'string'
      && Number.isFinite(entry.cost) && entry.cost >= 0);
    return { ...parsed, history };
  } catch {
    return EMPTY_STORE;
  }
}

export function rangeStartUtc(range: DateRangeFilter, now = new Date()): string | undefined {
  if (range === 'all') return undefined;
  const days = range === 'today' ? 1 : range === '7d' ? 7 : 30;
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - days + 1)).toISOString();
}

function computeTotals(history: FinanceEntry[]): { week: number; month: number } {
  const weekStart = Date.parse(rangeStartUtc('7d')!);
  const monthStart = Date.parse(rangeStartUtc('30d')!);
  let week = 0;
  let month = 0;
  for (const entry of history) {
    const at = Date.parse(entry.date);
    if (at >= weekStart) week += entry.cost;
    if (at >= monthStart) month += entry.cost;
  }
  return { week: roundUsd(week), month: roundUsd(month) };
}

export function getFinanceStore(userId?: string): FinanceStore {
  try {
    return safeParse(localStorage.getItem(financeKey(userId)));
  } catch {
    return EMPTY_STORE;
  }
}

export function getDailyTotal(date = currentDate(), userId?: string): number {
  const store = getFinanceStore(userId);
  return roundUsd(store.history.filter((item) => new Date(item.date).toISOString().startsWith(date)).reduce((sum, item) => sum + item.cost, 0));
}

export function recordCost(entry: Omit<FinanceEntry, 'date'> & { date?: string }, userId?: string): FinanceStore {
  const store = getFinanceStore(userId);
  if (!Number.isFinite(entry.cost)) return store;
  const prior = entry.executionId ? store.history.find((row) => row.executionId === entry.executionId) : undefined;
  // An authoritative settlement supersedes its pending estimate. Retries and
  // later provisional events cannot replace an already settled receipt.
  if (prior && (prior.costStatus === 'settled' || entry.costStatus !== 'settled')) return store;
  const receipt: FinanceEntry = {
    ...entry,
    date: prior?.date || entry.date || currentDate(),
    cost: roundUsd(Math.max(0, entry.cost)),
    // An unavailable breakdown carries no token facts.
    promptTokens: entry.breakdownSource === 'unavailable' ? undefined : entry.promptTokens,
    completionTokens: entry.breakdownSource === 'unavailable' ? undefined : entry.completionTokens,
  };
  const history = prior
    ? store.history.map((row) => row === prior ? receipt : row)
    : [...store.history, receipt].slice(-500);
  const nextStore: FinanceStore = {
    history,
    cachedAt: new Date().toISOString(),
    totals: computeTotals(history),
  };

  try {
    localStorage.setItem(financeKey(userId), JSON.stringify(nextStore));
  } catch {
    // The advisory cache must not change the outcome of a generated response.
  }
  return nextStore;
}

export function getSpendStats(date = currentDate()): SpendStats {
  const store = getFinanceStore();
  const history = store.history;

  const today = roundUsd(
    history
      .filter((entry) => entry.date === date)
      .reduce((sum, entry) => sum + entry.cost, 0),
  );

  const totals = computeTotals(history);
  const thisWeek = totals.week;
  const thisMonth = totals.month;
  const allTime = roundUsd(history.reduce((sum, entry) => sum + entry.cost, 0));
  const lastEntry = history[history.length - 1];

  return {
    today,
    thisWeek,
    thisMonth,
    allTime,
    lastMessageCost: roundUsd(lastEntry?.cost || 0),
    messageCount: history.length,
  };
}

/**
 * Fetches today's server-reported spend. The local total is an advisory cache
 * only; server admission and budget enforcement remain owned by the router.
 */
export async function fetchServerDailyTotal(userId?: string): Promise<number> {
  const { data: { session }, error } = await supabase.auth.getSession();
  if (error || !session?.access_token || !CONFIG.SUPABASE_URL || !userId || session.user?.id !== userId) {
    throw new Error('Cannot verify spend for this account.');
  }

  const endpoint = `${String(CONFIG.SUPABASE_URL).replace(/\/$/, '')}/functions/v1/spend_stats`;
  const response = await fetch(endpoint, {
    method: 'GET',
    cache: 'no-store',
    signal: AbortSignal.timeout(8_000),
    headers: {
      Authorization: `Bearer ${session.access_token}`,
      ...(CONFIG.SUPABASE_ANON_KEY ? { apikey: CONFIG.SUPABASE_ANON_KEY } : {}),
    },
  });
  if (!response.ok) throw new Error('Cannot verify daily spend.');
  const data = await response.json() as { today?: unknown };
  if (typeof data.today !== 'number' || !Number.isFinite(data.today) || data.today < 0) {
    throw new Error('Daily spend was not reported.');
  }
  return roundUsd(data.today);
}

/**
 * Queries the server `cost_logs` ledger under RLS policy `cost_logs_select_own`.
 * Fail explicitly so callers cannot mistake the incomplete browser cache for
 * the authoritative ledger.
 */
export async function fetchAuthoritativeCostLogs(
  client: SupabaseClient,
  options: { limit?: number; since?: string; userId?: string } = {},
): Promise<FinanceEntry[]> {
  const rows: FinanceEntry[] = [];
  const seen = new Set<string>();
  let expected: number | undefined;
  do {
    let query = client
      .from('cost_logs')
      .select('id, created_at, conversation_id, model, provider, total_cost, cost_status, breakdown_source, input_tokens, output_tokens, pricing_version', { count: 'exact' })
      .order('created_at', { ascending: false });
    if (options.since) query = query.gte('created_at', options.since);
    if (options.userId) {
      // RLS also scopes the query. Pin the requested user across pages so a
      // session change can never concatenate two accounts in the same export.
      query = query.eq('user_id', options.userId).order('id', { ascending: false })
        .range(rows.length, Math.min(rows.length + 499, (options.limit ?? Infinity) - 1));
    } else if (options.limit) {
      query = query.limit(options.limit);
    }
    const { data, error, count } = await query;
    if (error || !Array.isArray(data)) throw new Error(error?.message || 'Could not load server cost records.');
    if (options.userId) {
      if (count === null || !Number.isSafeInteger(count) || count < 0) throw new Error('Ledger size unknown.');
      const total = Math.min(count, options.limit ?? Infinity);
      if ((expected !== undefined && expected !== total) || (rows.length < total && !data.length)) {
        throw new Error('The ledger changed during export.');
      }
      expected = total;
    }
    for (const row of data) {
      if (!row.id || seen.has(row.id) || !Number.isFinite(Date.parse(row.created_at))) throw new Error('Invalid ledger row.');
      seen.add(row.id);
      const amount = typeof row.total_cost === 'number' || (typeof row.total_cost === 'string' && row.total_cost.trim())
        ? Number(row.total_cost) : NaN;
      if (!Number.isFinite(amount) || amount < 0) throw new Error('Invalid ledger amount.');
      const breakdownSource = row.breakdown_source === 'confirmed' || row.breakdown_source === 'unavailable'
        ? row.breakdown_source : 'estimated';
      const tokens = (value: unknown): number | undefined =>
        breakdownSource !== 'unavailable' && typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
          ? value : undefined;
      rows.push({
        date: String(row.created_at),
        model: String(row.model || 'Unreported model'),
        cost: roundUsd(amount),
        pricingVersion: row.pricing_version ? String(row.pricing_version) : undefined,
        provider: row.provider ? String(row.provider) : undefined,
        conversationId: row.conversation_id ? String(row.conversation_id) : undefined,
        costStatus: ['settled', 'pending', 'estimated_legacy', 'estimated'].includes(row.cost_status) ? row.cost_status : 'unknown',
        breakdownSource,
        promptTokens: tokens(row.input_tokens),
        completionTokens: tokens(row.output_tokens),
        executionId: row.id,
      });
    }
  } while (expected !== undefined && rows.length < expected);
  if (expected !== undefined && rows.length !== expected) throw new Error('Incomplete ledger.');
  return rows;
}

export function exportSpendToCsv(history: FinanceEntry[]): string {
  const headers = [
    'Date',
    'Conversation ID',
    'Model',
    'Provider',
    'Cost Status',
    'Breakdown',
    'Prompt Tokens',
    'Completion Tokens',
    'Cost (USD)',
  ];

  const escapeCsv = (val: string): string => {
    // Quote delimiters and neutralize formula-like text in spreadsheet readers.
    if (/^\s*[=+@-]|^[\t\r\n]/.test(val)) val = "'" + val;
    if (/[,"\r\n]/.test(val)) {
      return `"${val.replace(/"/g, '""')}"`;
    }
    return val;
  };

  const rows = history.map((e) => [
    escapeCsv(e.date),
    escapeCsv(e.conversationId || 'N/A'),
    escapeCsv(e.model),
    escapeCsv(e.provider || 'Unreported provider'),
    escapeCsv(e.costStatus || 'unknown'),
    escapeCsv(e.breakdownSource || 'estimated'),
    e.promptTokens !== undefined ? String(e.promptTokens) : '',
    e.completionTokens !== undefined ? String(e.completionTokens) : '',
    // Export at storage precision (numeric(12,6)); toFixed(4) would export a
    // $0.00003 component as 0.0000.
    e.cost.toFixed(6),
  ]);

  return [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
}

export type DateRangeFilter = 'all' | 'today' | '7d' | '30d';
export type GroupByFilter = 'model' | 'provider' | 'conversation';

export interface GroupedSpendResult {
  groupKey: string;
  count: number;
  totalCost: number;
  settledCost: number;
  estimatedCost: number;
  pendingCost: number;
  unknownCost: number;
  promptTokens: number;
  completionTokens: number;
}

export function filterAndGroupSpend(
  history: FinanceEntry[],
  dateRange: DateRangeFilter = 'all',
  groupBy: GroupByFilter = 'model',
): GroupedSpendResult[] {
  const since = rangeStartUtc(dateRange);
  const start = since ? Date.parse(since) : -Infinity;
  const filtered = history.filter((entry) => {
    const time = Date.parse(entry.date);
    return Number.isFinite(time) && time >= start && time <= Date.now();
  });

  const map = new Map<string, GroupedSpendResult>();

  for (const entry of filtered) {
    let key = 'Default';
    if (groupBy === 'model') {
      key = entry.model;
    } else if (groupBy === 'provider') {
      key = entry.provider || 'Unreported provider';
    } else if (groupBy === 'conversation') {
      key = entry.conversationId || 'Unassigned';
    }

    const current = map.get(key) || {
      groupKey: key,
      count: 0,
      totalCost: 0,
      settledCost: 0,
      estimatedCost: 0,
      pendingCost: 0,
      unknownCost: 0,
      promptTokens: 0,
      completionTokens: 0,
    };

    current.count += 1;
    current.totalCost = roundUsd(current.totalCost + entry.cost);
    if (entry.costStatus === 'settled') {
      current.settledCost = roundUsd(current.settledCost + entry.cost);
    } else if (entry.costStatus === 'pending') {
      current.pendingCost = roundUsd(current.pendingCost + entry.cost);
    } else if (entry.costStatus === 'estimated' || entry.costStatus === 'estimated_legacy') {
      current.estimatedCost = roundUsd(current.estimatedCost + entry.cost);
    } else {
      current.unknownCost = roundUsd(current.unknownCost + entry.cost);
    }
    current.promptTokens += entry.promptTokens || 0;
    current.completionTokens += entry.completionTokens || 0;

    map.set(key, current);
  }

  return Array.from(map.values()).sort((a, b) => b.totalCost - a.totalCost);
}

export function downloadSpendCsv(history: FinanceEntry[]): void {
  if (typeof window === 'undefined') return;

  const csv = exportSpendToCsv(history);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `prismatix_spend_${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
