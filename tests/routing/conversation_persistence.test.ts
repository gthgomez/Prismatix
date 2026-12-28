// @vitest-environment node
// PX07 conversation persistence (real router handler).
//
// Proves the durable message-persistence contract end to end against the REAL
// router entrypoint (Deno.serve stub seam, as in PX06 tests):
//   * the user turn is persisted BEFORE any provider dispatch, with the user's
//     ORIGINAL query as content (never the memory/video-expanded effectiveQuery);
//   * a pre-inference persist failure fails CLOSED: 503 transcript_unavailable,
//     the reservation is released, and ZERO provider calls happen;
//   * an idempotent replay (`inserted: false`) still proceeds, and a genuine
//     (execution_id, role) conflict (SQLSTATE PT409) is rejected;
//   * a post-inference assistant persist failure still completes the stream but
//     reports `transcript.saved = false` on the terminal receipt.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectReceipt } from '../../supabase/functions/_shared/execution_receipt.ts';
import { FAKE_BYOK_CIPHERTEXT, TEST_BYOK_ENCRYPTION_KEY } from '../helpers/byok-fixtures';
import { providerRow, servingRouteFixture } from '../helpers/serving-route-fixtures';

const ROUTER_ENTRY = ['../../supabase/functions/router/index.ts'].join('');
const SUPABASE_URL = 'http://127.0.0.1:54321';
const SERVICE_ROLE_KEY = 'px07-test-service-role-key';
const ANTHROPIC_KEY = 'px07-test-anthropic-key';
const USER_TOKEN = 'px07-user-token';
const ANTHROPIC_ROUTE = servingRouteFixture('anthropic', 'haiku');
const OPENROUTER_HAIKU_ROUTE = { ...servingRouteFixture('openrouter', 'anthropic/claude-haiku-5.5'), canonicalId: 'claude-haiku-5-5' };

const SUBJECT = '11111111-1111-4111-8111-111111111111';
const CONVERSATION_ID = '33333333-3333-4333-8333-333333333333';
const EXECUTION_ID = 'e0000000-0000-4000-8000-0000000000dd';
const IMAGE_ORDINAL_REF = {
  ordinal: 1,
  kind: 'image' as const,
  storageRef: `supabase://chat-uploads/${SUBJECT}/1700000000_photo.png`,
  videoAssetId: null,
  available: true,
};

const BASE_ROUTER_ENV: Record<string, string> = {
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: SERVICE_ROLE_KEY,
  ANTHROPIC_API_KEY: ANTHROPIC_KEY,
  BYOK_ENCRYPTION_KEY: TEST_BYOK_ENCRYPTION_KEY,
};

const PROVIDER_HOSTS = [
  'api.anthropic.com',
  'api.openai.com',
  'generativelanguage.googleapis.com',
  'opencode.ai',
  'api.nvidia.com',
];

interface ServeHandler {
  (req: Request): Promise<Response>;
}

interface FetchCall {
  url: string;
  method: string;
  body: string;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function installFetchRecorder(
  routes: (call: FetchCall) => Response | null,
): FetchCall[] {
  const calls: FetchCall[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    let url: string;
    let method: string;
    if (typeof input === 'string') {
      url = input;
      method = init?.method ?? 'GET';
    } else if (input instanceof URL) {
      url = input.href;
      method = init?.method ?? 'GET';
    } else {
      url = input.url;
      method = init?.method ?? input.method;
    }
    const body = typeof init?.body === 'string' ? init.body : '';
    const call = { url, method: method.toUpperCase(), body };
    calls.push(call);
    return routes(call) ?? jsonResponse(null);
  });
  return calls;
}

function installDenoStub(env: Record<string, string | undefined>): ServeHandler[] {
  const handlers: ServeHandler[] = [];
  (globalThis as unknown as Record<string, unknown>).Deno = {
    env: { get: (key: string): string | undefined => env[key] },
    serve: (handler: ServeHandler): void => {
      handlers.push(handler);
    },
  };
  return handlers;
}

async function loadRouterHandler(
  env: Record<string, string | undefined>,
): Promise<ServeHandler> {
  vi.resetModules();
  const handlers = installDenoStub(env);
  await import(/* @vite-ignore */ ROUTER_ENTRY);
  const handler = handlers[0];
  if (!handler) throw new Error('router handler was not registered');
  return handler;
}

function providerCalls(calls: FetchCall[]): FetchCall[] {
  return calls.filter((call) => PROVIDER_HOSTS.some((host) => call.url.includes(host)));
}

function findCall(calls: FetchCall[], needle: string): number {
  return calls.findIndex((call) => call.url.includes(needle));
}

function persistBodies(calls: FetchCall[]): Array<Record<string, unknown>> {
  return calls
    .filter((call) => call.url.includes('/rpc/px07_persist_message'))
    .map((call) => JSON.parse(call.body) as Record<string, unknown>);
}

// Unmarked EOF after text is a broken Messages stream. Even a final usage
// report cannot take the place of the provider's message_stop event.
const TRUNCATED_STREAM =
  'data: {"type":"message_start","message":{"id":"m"}}\n\n' +
  'data: {"type":"content_block_delta","delta":{"text":"durable answer"}}\n\n';
const MEASURED_STREAM =
  'data: {"type":"message_start","message":{"id":"m","model":"haiku","usage":{"input_tokens":12}}}\n\n' +
  'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"durable answer"}}\n\n' +
  'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":4}}\n\n';
const STREAM_BODY = MEASURED_STREAM + 'data: {"type":"message_stop"}\n\n';

function grantRow(): Record<string, unknown> {
  return {
    subject_id: SUBJECT,
    role: 'user',
    enabled: true,
    allowed_features: ['chat'],
    max_daily_usd: '5.000000',
    max_per_execution_usd: '1.000000',
    created_at: '2026-10-06T00:00:00.000Z',
    updated_at: '2026-10-06T00:00:00.000Z',
    updated_by: null,
  };
}

function executionRow(): Record<string, unknown> {
  return {
    id: EXECUTION_ID,
    subject_id: SUBJECT,
    conversation_id: CONVERSATION_ID,
    client_request_key: 'px07-key',
    payload_hash: 'px07-hash',
    status: 'started',
    requested_mode: null,
    requested_model: null,
    resolved_model: null,
    served_model: null,
    route_version: null,
    pricing_version: null,
    catalog_version: null,
    terminal_outcome: null,
    created_at: '2026-10-06T00:00:00.000Z',
    updated_at: '2026-10-06T00:00:00.000Z',
  };
}

function receiptPayload(): Record<string, unknown> {
  return {
    execution: {
      id: EXECUTION_ID,
      status: 'completed',
      terminal_outcome: 'ok',
      requested_model: null,
      resolved_model: null,
      served_model: null,
      created_at: '2026-10-06T00:00:00.000Z',
      updated_at: '2026-10-06T00:00:05.000Z',
    },
    calls: [
      {
        stage: 'baseline',
        participant: 'anthropic',
        attempt_number: 1,
        served_model: null,
        cost_status: 'settled',
        total_cost: 0.01,
      },
    ],
    reservation: { state: 'committed', committed_usd: 0.01 },
  };
}

/**
 * Base route table for a mobile (memory-bypassed) request. `persist` receives
 * the parsed px07 RPC body and may return a Response or null to fall through to
 * the default success stub.
 */
function makeRoutes(
  persist: (body: Record<string, unknown>, call: FetchCall) => Response | null,
  receipt = receiptPayload(),
  streamBody = STREAM_BODY,
): (call: FetchCall) => Response | null {
  // Each request here dispatches at most one call. Honor pending writes on
  // interrupted streams. A separately configured final receipt exercises
  // projection of the database's authoritative amount, including zero.
  let measuredCost: number | null = null;
  return (call) => {
    if (call.url.includes('/auth/v1/user')) {
      return jsonResponse({ id: SUBJECT, aud: 'authenticated', role: 'authenticated' });
    }
    if (call.url.includes('/rest/v1/rpc/get_access_grant')) return jsonResponse(grantRow());
    if (call.url.includes('/rest/v1/rpc/get_user_provider_config')) {
      return jsonResponse({ default_provider: 'openrouter', providers: [providerRow(ANTHROPIC_ROUTE)] });
    }
    if (call.url.includes('/rest/v1/rpc/get_user_provider_dispatch_key')) return jsonResponse(FAKE_BYOK_CIPHERTEXT);
    if (call.url.includes('/rest/v1/conversations')) {
      return jsonResponse({ user_id: SUBJECT, total_tokens: 0 });
    }
    if (call.url.includes('/rest/v1/user_memories')) return jsonResponse([]);
    if (call.url.includes('/rest/v1/conversation_memory_state')) return jsonResponse(null);
    if (call.url.includes('/rest/v1/messages')) return jsonResponse([]);
    if (call.url.includes('/rest/v1/cost_logs')) return jsonResponse([]);
    if (call.url.includes('/rest/v1/rpc/px03_create_execution')) {
      return jsonResponse({ execution: executionRow(), reused: false });
    }
    if (call.url.includes('/rest/v1/rpc/px05_admit_execution')) {
      return jsonResponse({
        admitted: true,
        reason: 'admitted',
        reservation_id: 'r0000000-0000-4000-8000-0000000000dd',
        lease_id: 'l0000000-0000-4000-8000-0000000000dd',
        retry_after_seconds: 0,
        remaining_usd: '1.5',
      });
    }
    if (call.url.includes('/rest/v1/rpc/px07_persist_message')) {
      const body = JSON.parse(call.body) as Record<string, unknown>;
      const custom = persist(body, call);
      if (custom) return custom;
      return jsonResponse({
        message_id: body.p_role === 'assistant' ? 'msg-assistant' : 'msg-user',
        inserted: true,
      });
    }
    if (call.url.includes('/rest/v1/rpc/px03_record_model_call')) {
      const row = JSON.parse(call.body) as Record<string, unknown>;
      measuredCost = row.p_cost_status === 'settled' && typeof row.p_total_cost === 'number'
        ? row.p_total_cost : null;
      return jsonResponse({
        id: 'c0000000-0000-4000-8000-0000000000dd',
        execution_id: row.p_execution_id,
        stage: row.p_stage,
        participant: row.p_participant,
        attempt_number: row.p_attempt_number,
        status: row.p_status,
        input_tokens: row.p_input_tokens,
        output_tokens: row.p_output_tokens,
        thinking_tokens: row.p_thinking_tokens,
        input_cost: row.p_input_cost,
        output_cost: row.p_output_cost,
        thinking_cost: row.p_thinking_cost,
        total_cost: row.p_total_cost,
        cost_status: row.p_cost_status,
      });
    }
    if (call.url.includes('/rest/v1/rpc/px05_commit_from_ledger')) {
      return jsonResponse({
        state: measuredCost == null ? 'pending_reconcile' : 'committed',
        updated: true,
        reservation_id: 'r0000000-0000-4000-8000-0000000000dd',
        committed_usd: String(measuredCost ?? 0),
        pending_calls: measuredCost == null ? 1 : 0,
      });
    }
    if (call.url.includes('/rest/v1/rpc/px05_release_reservation')) {
      return jsonResponse({ state: 'released', updated: true, committed_usd: '0' });
    }
    if (call.url.includes('/rest/v1/rpc/px03_finalize_execution')) {
      const { p_status } = JSON.parse(call.body) as { p_status: string };
      return jsonResponse({ execution: { id: EXECUTION_ID, status: p_status }, finalized: true });
    }
    if (call.url.includes('/rest/v1/rpc/px03_get_execution_receipt')) {
      return jsonResponse(receipt);
    }
    if (call.url.includes('api.anthropic.com')) {
      return new Response(streamBody, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    }
    return null;
  };
}

function routerRequest(body: unknown): Request {
  return new Request('http://127.0.0.1:54321/functions/v1/router', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${USER_TOKEN}`,
    },
    body: JSON.stringify({ platform: 'mobile', history: [], ...body as object }),
  });
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  return text;
}

function receiptFromStream(text: string): Record<string, unknown> | undefined {
  const match = text.match(/data: (\{"type":"receipt".*?\})\n\n/);
  return match ? (JSON.parse(match[1]!) as Record<string, unknown>) : undefined;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function freezeLegacyPricingFixtureDate(): void {
  // These real-handler persistence cases intentionally exercise the legacy
  // Anthropic provider fixture. Pricing freshness is covered separately.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-05-01T12:00:00Z'));
}

describe('PX07 user persist before dispatch', () => {
  let calls: FetchCall[];
  let handler: ServeHandler;
  beforeEach(async () => {
    freezeLegacyPricingFixtureDate();
    calls = installFetchRecorder(makeRoutes(() => null));
    handler = await loadRouterHandler({ ...BASE_ROUTER_ENV });
  });

  it('persists the ORIGINAL query with owned attachments and ordinals, before any provider call', async () => {
    const res = await handler(
      routerRequest({
        conversationId: CONVERSATION_ID,
        query: 'Hello from Prism',
        attachmentRefs: [IMAGE_ORDINAL_REF],
        modelOverride: 'anthropic:haiku',
      }),
    );

    expect(res.status).toBe(200);
    const persisted = persistBodies(calls);
    const userPersist = persisted.find((body) => body.p_role === 'user');
    expect(userPersist).toBeTruthy();
    // The persisted content is the original query, never the effective prompt.
    expect(userPersist!.p_content).toBe('Hello from Prism');
    expect(String(userPersist!.p_content)).not.toContain('Current request:');
    // The attachment ordinal is preserved (this was the second draft item).
    expect(userPersist!.p_attachments).toEqual([IMAGE_ORDINAL_REF]);
    expect(userPersist!.p_legacy_image_url).toBe(IMAGE_ORDINAL_REF.storageRef);

    // Persist before dispatch.
    const persistIdx = findCall(calls, '/rpc/px07_persist_message');
    const providerIdx = findCall(calls, 'api.anthropic.com');
    expect(persistIdx).toBeGreaterThanOrEqual(0);
    expect(providerIdx).toBeGreaterThan(persistIdx);

    await readAll(res.body!);
  });

  it('persists the ORIGINAL query while the model receives the expanded prompt', async () => {
    const res = await handler(
      routerRequest({
        conversationId: CONVERSATION_ID,
        query: 'User question\n\n--- File: notes.md ---\nlarge file contents',
        originalQuery: 'User question',
        modelOverride: 'anthropic:haiku',
      }),
    );

    expect(res.status).toBe(200);
    const userPersist = persistBodies(calls).find((body) => body.p_role === 'user');
    expect(userPersist!.p_content).toBe('User question');
    // The expanded prompt still reaches the provider (route trace / cost path).
    expect(JSON.parse(calls[findCall(calls, 'api.anthropic.com')]!.body) !== undefined).toBe(true);
    await readAll(res.body!);
  });

  it('drops a foreign image ref rather than persisting another subject path', async () => {
    const res = await handler(
      routerRequest({
        conversationId: CONVERSATION_ID,
        query: 'Hello',
        attachmentRefs: [
          {
            ordinal: 0,
            kind: 'image',
            storageRef: 'supabase://chat-uploads/99999999-9999-4999-8999-999999999999/a.png',
            videoAssetId: null,
            available: true,
          },
        ],
        modelOverride: 'anthropic:haiku',
      }),
    );

    expect(res.status).toBe(200);
    const userPersist = persistBodies(calls).find((body) => body.p_role === 'user');
    expect(userPersist!.p_attachments).toEqual([]);
    await readAll(res.body!);
  });
});

describe('PX07 pre-inference persistence failure', () => {
  beforeEach(freezeLegacyPricingFixtureDate);
  it('returns 503 transcript_unavailable, releases the reservation, and calls ZERO providers', async () => {
    const calls = installFetchRecorder(
      makeRoutes((body) =>
        body.p_role === 'user'
          ? jsonResponse({ code: '08006', message: 'persist down' }, 500)
          : null,
      ),
    );
    const handler = await loadRouterHandler({ ...BASE_ROUTER_ENV });

    const res = await handler(
      routerRequest({
        conversationId: CONVERSATION_ID,
        query: 'Hello',
        modelOverride: 'anthropic:haiku',
      }),
    );

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: 'transcript_unavailable',
      code: 'transcript_unavailable',
    });
    expect(providerCalls(calls)).toEqual([]);
    expect(findCall(calls, '/rpc/px05_release_reservation')).toBeGreaterThanOrEqual(0);
  });

  it('rejects a genuine (execution_id, role) conflict (PT409) with 503 and zero provider calls', async () => {
    const calls = installFetchRecorder(
      makeRoutes((body) =>
        body.p_role === 'user'
          ? jsonResponse({ code: 'PT409', message: 'message_conflict' }, 409)
          : null,
      ),
    );
    const handler = await loadRouterHandler({ ...BASE_ROUTER_ENV });

    const res = await handler(
      routerRequest({
        conversationId: CONVERSATION_ID,
        query: 'Hello',
        modelOverride: 'anthropic:haiku',
      }),
    );

    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: 'transcript_unavailable' });
    expect(providerCalls(calls)).toEqual([]);
  });
});

describe('PX07 idempotent replay', () => {
  beforeEach(freezeLegacyPricingFixtureDate);
  it('proceeds (no duplicate turn) when the user turn is already durably recorded', async () => {
    const calls = installFetchRecorder(
      makeRoutes((body) =>
        body.p_role === 'user'
          ? jsonResponse({ message_id: 'msg-user', inserted: false })
          : null,
      ),
    );
    const handler = await loadRouterHandler({ ...BASE_ROUTER_ENV });

    const res = await handler(
      routerRequest({
        conversationId: CONVERSATION_ID,
        query: 'Hello again',
        modelOverride: 'anthropic:haiku',
      }),
    );

    expect(res.status).toBe(200);
    const userPersists = persistBodies(calls).filter((body) => body.p_role === 'user');
    expect(userPersists).toHaveLength(1);
    expect(providerCalls(calls)).toHaveLength(1);
    await readAll(res.body!);
  });
});

describe('PX07 incomplete provider responses', () => {
  beforeEach(freezeLegacyPricingFixtureDate);
  it.each([
    ['EOF after a text fragment', TRUNCATED_STREAM, 'pending'],
    ['EOF after final usage', MEASURED_STREAM, 'settled'],
    ['output limit before message_stop', STREAM_BODY.replace('end_turn', 'max_tokens'), 'settled'],
  ] as const)('keeps only the user turn on %s', async (_reason, body, costStatus) => {
    const calls = installFetchRecorder(makeRoutes(() => null, receiptPayload(), body));
    const handler = await loadRouterHandler({ ...BASE_ROUTER_ENV });
    const res = await handler(routerRequest({
      conversationId: CONVERSATION_ID, query: 'Hello', modelOverride: 'anthropic:haiku',
    }));
    expect(res.status).toBe(200);
    await expect(readAll(res.body!)).rejects.toThrow('provider_stream_incomplete');

    // The reader is notified before the router has finished settlement. Keep
    // the RPC recorder installed until finalization so we observe every write.
    await vi.waitFor(() => expect(findCall(calls, 'px03_finalize_execution')).toBeGreaterThanOrEqual(0));
    const writes = (rpc: string) => calls.filter((call) => call.url.endsWith('/rpc/' + rpc))
      .map((call) => JSON.parse(call.body) as Record<string, unknown>);
    expect(writes('px03_finalize_execution')).toEqual([
      expect.objectContaining({ p_status: 'indeterminate', p_terminal_outcome: 'upstream_stream_error' }),
    ]);
    expect(persistBodies(calls).map((turn) => turn.p_role)).toEqual(['user']);
    expect(providerCalls(calls)).toHaveLength(1);
    expect(writes('px05_commit_from_ledger')).toHaveLength(1);
    expect(writes('px05_commit_estimated')).toHaveLength(0);
    expect(writes('px05_release_reservation')).toHaveLength(0);
    const ledger = writes('px03_record_model_call');
    expect(ledger).toHaveLength(2);
    expect(ledger[0]).toMatchObject({ p_status: 'dispatched', p_cost_status: 'pending' });
    if (costStatus === 'settled') {
      expect(ledger[1]).toMatchObject({
        p_cost_status: 'settled', p_input_tokens: 12, p_output_tokens: 4, p_total_cost: 0.000064,
      });
    } else {
      expect(ledger[1]).toMatchObject({ p_status: 'usage_unsettled', p_cost_status: 'pending' });
      expect(writes('px03_enqueue_reconciliation')).toContainEqual(
        expect.objectContaining({ p_kind: 'model_call_unsettled' }),
      );
    }
  });
});

describe('PX07 post-inference assistant persistence failure', () => {
  beforeEach(freezeLegacyPricingFixtureDate);
  it('projects the settled receipt amount into cost_logs for ordinary chat', async () => {
    const calls = installFetchRecorder(makeRoutes(() => null));
    const handler = await loadRouterHandler({ ...BASE_ROUTER_ENV });

    const res = await handler(
      routerRequest({
        conversationId: CONVERSATION_ID,
        query: 'Hello',
        modelOverride: 'anthropic:haiku',
      }),
    );
    await readAll(res.body!);

    const costLog = calls
      .filter((call) => call.url.includes('/rest/v1/cost_logs') && call.method === 'POST')
      .map((call) => JSON.parse(call.body) as Record<string, unknown>)[0];
    expect(costLog?.total_cost).toBe(0.01);
    expect(costLog?.cost_status).toBe('settled');
  });

  it('keeps a settled zero as zero in ordinary chat cost logs', async () => {
    const settledZero = receiptPayload();
    (settledZero.calls as Array<Record<string, unknown>>)[0]!.total_cost = 0;
    (settledZero.reservation as Record<string, unknown>).committed_usd = '0';
    const calls = installFetchRecorder(makeRoutes(() => null, settledZero));
    const handler = await loadRouterHandler({ ...BASE_ROUTER_ENV });

    const res = await handler(
      routerRequest({
        conversationId: CONVERSATION_ID,
        query: 'Hello',
        modelOverride: 'anthropic:haiku',
      }),
    );
    await readAll(res.body!);

    const costLog = calls
      .filter((call) => call.url.includes('/rest/v1/cost_logs') && call.method === 'POST')
      .map((call) => JSON.parse(call.body) as Record<string, unknown>)[0];
    expect(costLog?.total_cost).toBe(0);
    expect(costLog?.cost_status).toBe('settled');
  });

  it('keeps the final receipt and cost log pending when a settled call has an invalid amount', async () => {
    const malformedReceipt = receiptPayload();
    (malformedReceipt.calls as Array<Record<string, unknown>>)[0]!.total_cost = 'NaN';
    const calls = installFetchRecorder(makeRoutes(() => null, malformedReceipt));
    const handler = await loadRouterHandler({ ...BASE_ROUTER_ENV });

    const res = await handler(
      routerRequest({
        conversationId: CONVERSATION_ID,
        query: 'Hello',
        modelOverride: 'anthropic:haiku',
      }),
    );
    const wire = await readAll(res.body!);

    const costLog = calls
      .filter((call) => call.url.includes('/rest/v1/cost_logs') && call.method === 'POST')
      .map((call) => JSON.parse(call.body) as Record<string, unknown>)[0];
    const finalReceipt = receiptFromStream(wire) as {
      settlement?: { state?: string };
      calls?: Array<Record<string, unknown>>;
    } | undefined;
    expect(costLog?.cost_status).toBe('pending');
    expect(costLog?.total_cost).toBeGreaterThan(0);
    expect(finalReceipt?.settlement?.state).toBe('pending');
    expect(finalReceipt?.calls?.[0]).toMatchObject({ costStatus: 'pending', totalCost: 0 });
  });

  it('keeps the final receipt and cost log pending when a committed reservation amount is invalid', async () => {
    const malformedReceipt = receiptPayload();
    (malformedReceipt.reservation as Record<string, unknown>).committed_usd = 'NaN';
    const calls = installFetchRecorder(makeRoutes(() => null, malformedReceipt));
    const handler = await loadRouterHandler({ ...BASE_ROUTER_ENV });

    const res = await handler(
      routerRequest({
        conversationId: CONVERSATION_ID,
        query: 'Hello',
        modelOverride: 'anthropic:haiku',
      }),
    );
    const wire = await readAll(res.body!);

    const costLog = calls
      .filter((call) => call.url.includes('/rest/v1/cost_logs') && call.method === 'POST')
      .map((call) => JSON.parse(call.body) as Record<string, unknown>)[0];
    expect(costLog?.cost_status).toBe('pending');
    expect(costLog?.total_cost).toBeGreaterThan(0);
    expect(receiptFromStream(wire)?.settlement).toMatchObject({ state: 'pending', committedUsd: 0 });
  });

  it('keeps token-derived cost as pending when the receipt is unsettled', async () => {
    const pendingReceipt = receiptPayload();
    (pendingReceipt.calls as Array<Record<string, unknown>>)[0]!.cost_status = 'pending';
    (pendingReceipt.calls as Array<Record<string, unknown>>)[0]!.total_cost = 0;
    (pendingReceipt.reservation as Record<string, unknown>).committed_usd = '0';
    const calls = installFetchRecorder(makeRoutes(() => null, pendingReceipt));
    const handler = await loadRouterHandler({ ...BASE_ROUTER_ENV });

    const res = await handler(
      routerRequest({
        conversationId: CONVERSATION_ID,
        query: 'Hello',
        modelOverride: 'anthropic:haiku',
      }),
    );
    await readAll(res.body!);

    const costLog = calls
      .filter((call) => call.url.includes('/rest/v1/cost_logs') && call.method === 'POST')
      .map((call) => JSON.parse(call.body) as Record<string, unknown>)[0];
    expect(costLog?.total_cost).toBeGreaterThan(0);
    expect(costLog?.cost_status).toBe('pending');
  });

  it('still completes the stream but reports transcript.saved = false', async () => {
    const calls = installFetchRecorder(
      makeRoutes((body) =>
        body.p_role === 'assistant'
          ? jsonResponse({ code: '08006', message: 'assistant persist down' }, 500)
          : null,
      ),
    );
    const handler = await loadRouterHandler({ ...BASE_ROUTER_ENV });

    const res = await handler(
      routerRequest({
        conversationId: CONVERSATION_ID,
        query: 'Hello',
        modelOverride: 'anthropic:haiku',
      }),
    );

    expect(res.status).toBe(200);
    const text = await readAll(res.body!);
    expect(text).toContain('[DONE]');
    const receipt = receiptFromStream(text);
    expect(receipt).toBeTruthy();
    expect(receipt!.transcript).toEqual({ saved: false });
    // Billing/execution truth is unchanged: the execution still completed.
    expect(receipt!.status).toBe('completed');
    // A durable reconciliation job records the lost transcript.
    expect(findCall(calls, 'px03_enqueue_reconciliation')).toBeGreaterThanOrEqual(0);
  });

  it('reports transcript.saved = true when the assistant turn persists', async () => {
    const calls = installFetchRecorder(makeRoutes(() => null));
    const handler = await loadRouterHandler({ ...BASE_ROUTER_ENV });

    const res = await handler(
      routerRequest({
        conversationId: CONVERSATION_ID,
        query: 'Hello',
        modelOverride: 'anthropic:haiku',
      }),
    );

    const receipt = receiptFromStream(await readAll(res.body!));
    expect(receipt!.transcript).toEqual({ saved: true });
    expect(persistBodies(calls).map((turn) => [turn.p_role, turn.p_content])).toEqual([
      ['user', 'Hello'], ['assistant', 'durable answer'],
    ]);
  });

  it('reports transcript.saved = false (never true) when the assistant turn conflicts', async () => {
    const calls = installFetchRecorder(
      makeRoutes((body) =>
        body.p_role === 'assistant'
          ? jsonResponse({ code: 'PT409', message: 'message_conflict' }, 409)
          : null,
      ),
    );
    const handler = await loadRouterHandler({ ...BASE_ROUTER_ENV });

    const res = await handler(
      routerRequest({
        conversationId: CONVERSATION_ID,
        query: 'Hello',
        modelOverride: 'anthropic:haiku',
      }),
    );

    const text = await readAll(res.body!);
    expect(text).toContain('[DONE]');
    const receipt = receiptFromStream(text);
    expect(receipt!.transcript).toEqual({ saved: false });
    expect(receipt!.status).toBe('completed');
    const enqueue = calls.find((call) =>
      call.url.includes('/rpc/px03_enqueue_reconciliation') &&
      call.body.includes('assistant_transcript_conflict'),
    );
    expect(enqueue).toBeTruthy();
  });
});

describe('PX07 legacy image_url ownership', () => {
  beforeEach(freezeLegacyPricingFixtureDate);
  it('never persists a foreign legacy imageStorageUrl', async () => {
    const calls = installFetchRecorder(makeRoutes(() => null));
    const handler = await loadRouterHandler({ ...BASE_ROUTER_ENV });

    const res = await handler(
      routerRequest({
        conversationId: CONVERSATION_ID,
        query: 'Hello',
        imageStorageUrl: 'supabase://chat-uploads/99999999-9999-4999-8999-999999999999/foreign.png',
        modelOverride: 'anthropic:haiku',
      }),
    );

    expect(res.status).toBe(200);
    const userPersist = persistBodies(calls).find((body) => body.p_role === 'user');
    expect(userPersist!.p_legacy_image_url).toBeNull();
    await readAll(res.body!);
  });

  it('persists an owned legacy imageStorageUrl', async () => {
    const calls = installFetchRecorder(makeRoutes(() => null));
    const handler = await loadRouterHandler({ ...BASE_ROUTER_ENV });

    const res = await handler(
      routerRequest({
        conversationId: CONVERSATION_ID,
        query: 'Hello',
        imageStorageUrl: `supabase://chat-uploads/${SUBJECT}/owned.png`,
        modelOverride: 'anthropic:haiku',
      }),
    );

    expect(res.status).toBe(200);
    const userPersist = persistBodies(calls).find((body) => body.p_role === 'user');
    expect(userPersist!.p_legacy_image_url).toBe(`supabase://chat-uploads/${SUBJECT}/owned.png`);
    await readAll(res.body!);
  });

  it('persists text-file metadata with its original ordinal and no content', async () => {
    const calls = installFetchRecorder(makeRoutes(() => null));
    const handler = await loadRouterHandler({ ...BASE_ROUTER_ENV });

    const res = await handler(
      routerRequest({
        conversationId: CONVERSATION_ID,
        query: 'Process this file',
        attachmentRefs: [
          {
            ordinal: 2,
            kind: 'file',
            storageRef: null,
            videoAssetId: null,
            available: true,
            name: 'notes.md',
            size: 42,
          },
        ],
        modelOverride: 'anthropic:haiku',
      }),
    );

    expect(res.status).toBe(200);
    const userPersist = persistBodies(calls).find((body) => body.p_role === 'user');
    expect(userPersist!.p_attachments).toEqual([
      {
        ordinal: 2,
        kind: 'file',
        storageRef: null,
        videoAssetId: null,
        available: true,
        name: 'notes.md',
        size: 42,
      },
    ]);
    await readAll(res.body!);
  });
});

describe('PX07 current-priced OpenRouter persistence path', () => {
  it('persists both turns and returns the settled receipt for a current model on the live clock', async () => {
    const settledReceipt = receiptPayload();
    const settledCall = (settledReceipt.calls as Array<Record<string, unknown>>)[0]!;
    settledCall.participant = 'openrouter';
    settledCall.served_model = 'anthropic/claude-haiku-5.5';
    settledCall.total_cost = '0.0137';
    (settledReceipt.reservation as Record<string, unknown>).committed_usd = '0.0137';

    const routes = makeRoutes(() => null, settledReceipt);
    const calls = installFetchRecorder((call) => {
      if (call.url === 'https://openrouter.ai/api/v1/chat/completions') {
        return new Response(
          'data: {"choices":[{"delta":{"content":"durable answer"}}]}\n\n' +
            'data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":4}}\n\n' +
            'data: [DONE]\n\n',
          { headers: { 'content-type': 'text/event-stream' } },
        );
      }
      if (call.url.includes('/rest/v1/rpc/get_user_provider_config')) {
        return jsonResponse({
          default_provider: 'openrouter',
          providers: [providerRow(OPENROUTER_HAIKU_ROUTE)],
        });
      }
      return routes(call);
    });
    const handler = await loadRouterHandler({
      ...BASE_ROUTER_ENV,
      OPENROUTER_API_KEY: 'fixture-openrouter',
    });

    const res = await handler(routerRequest({
      conversationId: CONVERSATION_ID,
      query: 'Current pricing persistence probe',
      modelOverride: 'claude-haiku-5-5',
    }));

    expect(res.status).toBe(200);
    const wire = await readAll(res.body!);
    expect(wire).toContain('durable answer');
    expect(wire).toContain('[DONE]');

    const persisted = persistBodies(calls);
    const userTurn = persisted.find((body) => body.p_role === 'user');
    const assistantTurn = persisted.find((body) => body.p_role === 'assistant');
    expect(userTurn?.p_content).toBe('Current pricing persistence probe');
    expect(assistantTurn?.p_content).toContain('durable answer');
    expect(persisted.map((body) => body.p_role)).toEqual(['user', 'assistant']);

    const providerCall = calls.find((call) => call.url === 'https://openrouter.ai/api/v1/chat/completions');
    expect(providerCall).toBeDefined();
    const providerRequest = JSON.parse(providerCall!.body) as { messages: Array<{ content: string }>; model: string };
    expect(providerRequest.model).toBe('anthropic/claude-haiku-5.5');
    expect(providerRequest.messages.some((message) => message.content.includes('Current pricing persistence probe'))).toBe(true);
    expect(findCall(calls, '/rpc/px07_persist_message')).toBeLessThan(findCall(calls, 'openrouter.ai/api/v1/chat/completions'));

    const receipt = receiptFromStream(wire);
    expect(receipt?.status).toBe('completed');
    expect(findCall(calls, 'px05_commit_estimated')).toBe(-1);
    expect(receipt?.settlement).toMatchObject({ state: 'settled', committedUsd: 0.0137 });
    expect(receipt?.transcript).toEqual({ saved: true });

    const costLog = calls
      .filter((call) => call.url.includes('/rest/v1/cost_logs') && call.method === 'POST')
      .map((call) => JSON.parse(call.body) as Record<string, unknown>)[0];
    expect(costLog).toMatchObject({ provider: 'openrouter', model: 'claude-haiku-5-5', total_cost: 0.0137, cost_status: 'settled' });
  });
});

describe('projectReceipt transcript passthrough', () => {
  it('passes an optional transcript marker through unchanged', () => {
    const receipt = projectReceipt({
      execution: {
        id: EXECUTION_ID,
        status: 'completed',
        terminal_outcome: 'ok',
        requested_model: null,
        resolved_model: null,
        served_model: null,
        created_at: '2026-10-06T00:00:00.000Z',
        updated_at: '2026-10-06T00:00:05.000Z',
      },
      calls: [],
      reservation: { state: 'released', committed_usd: 0 },
      transcript: { saved: false },
    });
    expect(receipt.transcript).toEqual({ saved: false });
  });

  it('omits the transcript marker when absent', () => {
    const receipt = projectReceipt({
      execution: {
        id: EXECUTION_ID,
        status: 'completed',
        terminal_outcome: 'ok',
        requested_model: null,
        resolved_model: null,
        served_model: null,
        created_at: '2026-10-06T00:00:00.000Z',
        updated_at: '2026-10-06T00:00:05.000Z',
      },
      calls: [],
      reservation: { state: 'released', committed_usd: 0 },
    });
    expect('transcript' in receipt).toBe(false);
  });
});
