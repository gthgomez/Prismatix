// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runMemoryJobs, type MemoryJob } from '../../supabase/functions/memory/worker.ts';
import { FAKE_BYOK_CIPHERTEXT, installTestByokEnv } from '../helpers/byok-fixtures.ts';
import { providerRow, servingRouteFixture } from '../helpers/serving-route-fixtures.ts';

const subject = '11111111-1111-4111-8111-111111111111';
const source = '22222222-2222-4222-8222-222222222222';
const quote = 'I prefer concise answers.';
const job: MemoryJob = {
  id: 'test', conversation_id: 'conversation', attempts: 1, lease_token: 'lease', window_end_id: source,
  messages: [{ id: source, role: 'user', content: quote }],
};
const route = { ...servingRouteFixture('openrouter', 'anthropic/haiku'), canonicalId: 'haiku' };
const done = 'data: [DONE]\n\n';
const frame = (data: unknown) => 'data: ' + JSON.stringify(data) + '\n\n';
const report = frame({ choices: [], usage: { prompt_tokens: 40, completion_tokens: 20 } });
const content = JSON.stringify({ facts: [{ kind: 'preference', sourceMessageId: source, quote }] });
const answer = (model?: string) => frame({ model, choices: [{ delta: { content } }] });

let cleanup: () => void;
beforeEach(() => { cleanup = installTestByokEnv(); });
afterEach(() => { vi.restoreAllMocks(); cleanup(); });

async function extract(body: string) {
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(body));
  let claimed = false;
  const rpc = vi.fn(async (name: string, _params?: Record<string, unknown>) => {
    const data: unknown = name === 'memory_claim' ? (claimed ? null : job)
      : name === 'get_user_provider_config' ? { default_provider: 'openrouter', providers: [providerRow(route)] }
      : name === 'get_user_provider_dispatch_key' ? FAKE_BYOK_CIPHERTEXT
      : name === 'memory_allowed' ? true
      : name === 'get_access_grant' ? {
        subject_id: subject, enabled: true, allowed_features: ['chat', 'memory'],
        max_daily_usd: 1, max_per_execution_usd: .1,
      }
      : name === 'px03_create_execution' ? { execution: { id: 'execution' }, reused: false }
      : name === 'px05_admit_execution' ? { admitted: true, reason: 'admitted' }
      : { id: 'row', state: 'committed' };
    if (name === 'memory_claim') claimed = true;
    return { data, error: null };
  });
  await runMemoryJobs({ rpc }, subject, { getEnv: () => undefined });
  expect(fetcher).toHaveBeenCalledOnce();
  const rows = (name: string) => rpc.mock.calls.filter(([key]) => key === name).map(([, value]) => value);
  expect(rows('px05_commit_from_ledger')).toHaveLength(1);
  return {
    saved: rows('memory_complete'), failed: rows('memory_fail'),
    final: rows('px03_finalize_execution'), charge: rows('px03_record_model_call').slice(-1)[0],
    jobs: rows('px03_enqueue_reconciliation'),
  };
}

describe('background memory provider completion', () => {
  it.each([
    ['registered', answer(route.upstreamId) + report + done, route.upstreamId],
    ['canonical', answer(route.canonicalId) + report + done, route.canonicalId],
    ['optional identity absent', answer() + report + done, route.upstreamId],
    ['explicit stop', answer() + frame({ choices: [{ finish_reason: 'stop' }] }) + report, route.upstreamId],
  ])('accepts %s and keeps the actual model in the ledger', async (_name, body, served) => {
    const result = await extract(body);
    expect(result.saved).toHaveLength(1);
    expect(result.failed).toHaveLength(0);
    expect(result.final).toMatchObject([{ p_status: 'completed' }]);
    expect(result.charge).toMatchObject({ p_cost_status: 'settled', p_served_model: served, p_total_cost: .00028 });
  });

  it('accepts a complete answer with pending usage when the optional report is absent', async () => {
    const result = await extract(answer() + done);
    expect(result.saved).toHaveLength(1);
    expect(result.charge).toMatchObject({ p_cost_status: 'pending' });
    expect(result.jobs).toHaveLength(1);
  });

  it.each([
    ['transport EOF', answer() + report],
    ['length', answer() + frame({ choices: [{ finish_reason: 'length' }] }) + report + done],
    ['refusal', answer() + frame({ choices: [{ delta: { refusal: 'denied' } }] }) + report + done],
    ['SSE error', answer() + 'event: error\ndata: {"message":"private"}\n\n' + report + done],
    ['late failure', answer() + report + done + frame({ error: { message: 'private' } })],
    ['oversized', frame({ choices: [{ delta: { content: content + ' '.repeat(12000) } }] }) + report + done],
  ])('rejects %s without saving a fact or losing measured usage', async (_name, body) => {
    const result = await extract(body);
    expect(result.saved).toHaveLength(0);
    expect(result.failed).toMatchObject([{ p_error: 'memory_extraction_failed' }]);
    expect(result.final).toMatchObject([{ p_status: 'failed' }]);
    expect(result.charge).toMatchObject({ p_status: 'failed', p_cost_status: 'settled', p_total_cost: .00028 });
    expect(result.jobs).toHaveLength(0);
  });

  it.each([
    ['substituted model', answer('other/model') + report + done],
    ['invalid identity', answer('invalid name') + report + done],
    ['contradictory identity', answer(route.upstreamId) + frame({ model: 'other/model', choices: [] }) + report + done],
    ['malformed data', answer() + 'data: {invalid\n\n' + report + done],
  ])('keeps a %s pending for reconciliation and never advances the memory cursor', async (_name, body) => {
    const result = await extract(body);
    expect(result.saved).toHaveLength(0);
    expect(result.failed).toHaveLength(1);
    expect(result.final).toMatchObject([{ p_status: 'failed' }]);
    expect(result.charge).toMatchObject({ p_cost_status: 'pending' });
    expect(result.jobs).toHaveLength(1);
  });
});
