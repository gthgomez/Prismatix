import { afterEach, describe, expect, it, vi } from 'vitest';
import { evaluateBudget } from '../utils/budgetEvaluator';
import {
  exportSpendToCsv, fetchAuthoritativeCostLogs, fetchServerDailyTotal,
  filterAndGroupSpend, getDailyTotal, recordCost,
} from './financeTracker';

const { getSession } = vi.hoisted(() => ({ getSession: vi.fn() }));
vi.mock('../lib/supabase', () => ({ supabase: { auth: { getSession } } }));

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  getSession.mockReset();
  vi.useRealTimers();
});

describe('spending receipts and admission', () => {
  it('upgrades a pending execution to its settlement once and keeps its original UTC date', () => {
    recordCost({ model: 'a', date: '2026-01-01', executionId: 'run', cost: 0.25, costStatus: 'pending' }, 'a');
    const receipt = { model: 'a', date: '2026-01-02', executionId: 'run', cost: 0.000451, costStatus: 'settled' as const };
    recordCost(receipt, 'a');
    const store = recordCost({ ...receipt, costStatus: 'pending' }, 'a');
    expect(store.history).toHaveLength(1);
    expect(store.history[0]).toMatchObject({ date: '2026-01-01', cost: 0.000451, costStatus: 'settled' });
    expect(getDailyTotal('2026-01-01', 'a')).toBe(0.000451);
    expect(getDailyTotal('2026-01-02', 'a')).toBe(0);
    expect(getDailyTotal('2026-01-01', 'b')).toBe(0);
  });

  it('uses UTC day boundaries, not browser-local date prefixes, for cash and status subtotals', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-02T12:00:00Z'));
    const history = [
      { model: 'x', date: '2026-01-02T00:01:00+02:00', cost: 5, costStatus: 'settled' as const },
      { model: 'x', date: '2026-01-01T18:00:00-06:00', cost: 0.000001, costStatus: 'pending' as const },
      { model: 'x', date: '2026-01-02T01:00:00Z', cost: 0.000002, costStatus: 'estimated' as const },
      { model: 'x', date: '2026-01-02', cost: 0.000003 },
      { model: 'x', date: 'invalid', cost: 7 },
    ];
    expect(filterAndGroupSpend(history, 'today')).toMatchObject([{
      count: 3, totalCost: 0.000006, settledCost: 0, estimatedCost: 0.000002, pendingCost: 0.000001, unknownCost: 0.000003,
    }]);
    expect(filterAndGroupSpend(history, '7d')[0]?.count).toBe(4);
  });

  it('keeps conversations with the same displayed prefix separate', () => {
    const entries = ['abcd1234-a', 'abcd1234-b'].map(conversationId => ({ date: '2026-01-01', model: 'x', conversationId, cost: 1 }));
    expect(filterAndGroupSpend(entries, 'all', 'conversation')).toHaveLength(2);
  });

  it('exports six decimals without inferring settlement or evaluating spreadsheet input', () => {
    const csv = exportSpendToCsv([{ date: '2026-01-01', model: '=1+2', provider: ' +x', cost: 0.000451 }]);
    expect(csv).toContain("'=1+2");
    expect(csv).toContain("' +x");
    expect(csv).toContain(',unknown,');
    expect(csv).toContain(',0.000451');
  });

  it.each([Number.NaN, Infinity, -1])('rejects invalid preflight amount %s', (estimateUsd) => {
    expect(evaluateBudget({ estimateUsd, dailyTotalUsd: 0, dailyLimitUsd: 2 })).toMatchObject({ blocked: true, requiresConfirm: false });
  });

  it('blocks at the cap even if a route reports zero, and permits an exact last-microdollar quote', () => {
    expect(evaluateBudget({ estimateUsd: 0, dailyTotalUsd: 2, dailyLimitUsd: 2 }).blocked).toBe(true);
    expect(evaluateBudget({ estimateUsd: 0.000001, dailyTotalUsd: 1.999999, dailyLimitUsd: 2 }).blocked).toBe(false);
  });

  it('rejects daily preflight on missing or stale account and unavailable or malformed totals', async () => {
    const response = vi.fn().mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true, json: async () => ({ today: null }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ today: 0.000451 }) });
    vi.stubGlobal('fetch', response);
    getSession.mockResolvedValueOnce({ data: { session: null } })
      .mockResolvedValueOnce({ data: { session: { user: { id: 'other' }, access_token: 'fixture' } } })
      .mockResolvedValue({ data: { session: { user: { id: 'who' }, access_token: 'fixture' } } });
    for (let i = 0; i < 4; i++) await expect(fetchServerDailyTotal('who')).rejects.toThrow();
    expect(response).toHaveBeenCalledTimes(2);
    await expect(fetchServerDailyTotal('who')).resolves.toBe(0.000451);
  });

  it('pages the scoped ledger, refuses partial exports, and preserves unknown status', async () => {
    const row = { model: 'x', total_cost: '0.000451', created_at: '2026-01-02T01:00:00Z' };
    const query = {
      select: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
      range: vi.fn().mockResolvedValueOnce({ data: [{ ...row, id: 'a' }], count: 2 })
        .mockResolvedValueOnce({ data: [{ ...row, id: 'b' }], count: 2 })
        .mockResolvedValueOnce({ data: [{ ...row, id: 'a' }], count: 2 })
        .mockResolvedValueOnce({ data: [], count: 2 }),
    };
    const client = { from: () => query } as never;
    const opts = { userId: 'fixture' };
    const rows = await fetchAuthoritativeCostLogs(client, opts);
    expect(rows.map((r) => r.executionId)).toEqual(['a', 'b']);
    expect(query.eq).toHaveBeenCalledWith('user_id', 'fixture');
    expect(rows[0]?.costStatus).toBe('unknown');
    await expect(fetchAuthoritativeCostLogs(client, opts)).rejects.toThrow();
  });
});
