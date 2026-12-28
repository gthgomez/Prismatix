// @vitest-environment node
// Deterministic enabled-debate integration test invoking the actual router edge-function handler.
// Verifies:
// 1. Terminal receipt ordering: client receives finalized execution status, ok outcome, settled state, and transcript durability BEFORE [DONE].
// 2. Initial participant meta event emission in SSE stream.
// 3. Durable persistence via px07_persist_message with debate metadata.
// 4. Degradation fallback when a challenger fails, emitting degradation headers and preserving receipt ordering.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { FAKE_BYOK_CIPHERTEXT, TEST_BYOK_ENCRYPTION_KEY } from '../helpers/byok-fixtures';
import { providerRow, servingRouteFixture } from '../helpers/serving-route-fixtures';

const ROUTER_ENTRY = ['../../supabase/functions/router/index.ts'].join('');

const SUBJECT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CONVERSATION_ID = '11111111-1111-4111-8111-111111111111';
const SUPABASE_URL = 'http://127.0.0.1:54321';
const SERVICE_ROLE_KEY = 'test-service-role-key';
const ANTHROPIC_KEY = 'test-anthropic-key';
const OPENAI_KEY = 'test-openai-key';
const OPENCODE_KEY = 'test-opencode-key';
const DEBATE_ROUTES = [
  { ...servingRouteFixture('anthropic', 'claude-haiku-5-5'), canonicalId: 'claude-haiku-5-5' },
  { ...servingRouteFixture('openai', 'gpt-6.2-sol'), canonicalId: 'gpt-6.2-sol' },
  { ...servingRouteFixture('openrouter', 'anthropic/claude-haiku-5.5'), canonicalId: 'claude-haiku-5-5' },
];

const BASE_ROUTER_ENV: Record<string, string> = {
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: SERVICE_ROLE_KEY,
  ANTHROPIC_API_KEY: ANTHROPIC_KEY,
  OPENAI_API_KEY: OPENAI_KEY,
  OPENCODE_API_KEY: OPENCODE_KEY,
  BYOK_ENCRYPTION_KEY: TEST_BYOK_ENCRYPTION_KEY,
  OPENCODE_BASE_URL: 'https://opencode.ai/zen/v1',
  ENABLE_DEBATE_MODE: 'true',
  PRISMATIX_PROTOCOL_VERSION: 'test-protocol-9',
  PRISMATIX_SCHEMA_VERSION: 'test-schema-9',
  PRISMATIX_CATALOG_VERSION: 'test-catalog-9',
  PRISMATIX_TARIFF_VERSION: 'test-tariff-9',
  RELEASE_SHA: 'test-sha-debate',
};

interface ServeHandler {
  (req: Request): Promise<Response>;
}

interface FetchCall {
  url: string;
  method: string;
  body: string;
  headers: Headers;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function anthropicSseResponse(text: string): Response {
  const sse = [
    'data: {"type":"message_start","message":{"id":"msg_test","usage":{"input_tokens":50,"output_tokens":10}}}',
    '',
    `data: {"type":"content_block_delta","delta":{"text":${JSON.stringify(text)}}}`,
    '',
    'data: {"type":"message_delta","usage":{"output_tokens":25}}',
    '',
    'data: {"type":"message_stop"}',
    '',
    '',
  ].join('\n');
  return new Response(sse, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

function openaiSseResponse(text: string): Response {
  const sse = [
    `data: {"id":"chatcmpl-1","choices":[{"delta":{"role":"assistant","content":${JSON.stringify(text)}}}]}`,
    '',
    'data: {"id":"chatcmpl-1","choices":[],"usage":{"prompt_tokens":40,"completion_tokens":20,"total_tokens":60}}',
    '',
    'data: [DONE]',
    '',
    '',
  ].join('\n');
  return new Response(sse, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

function opencodeResponsesSseResponse(text: string): Response {
  const sse = [
    'data: {"type":"response.created","response":{"id":"resp_1"}}',
    '',
    `data: {"type":"response.output_text.delta","delta":{"text":${JSON.stringify(text)}}}`,
    '',
    'data: {"type":"response.completed","response":{"usage":{"input_tokens":30,"output_tokens":15}}}',
    '',
    'data: [DONE]',
    '',
    '',
  ].join('\n');
  return new Response(sse, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

function fetchCallInfo(input: RequestInfo | URL, init?: RequestInit): FetchCall {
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
  return { url, method: method.toUpperCase(), body, headers: new Headers(init?.headers) };
}

function installFetchRecorder(routes?: (call: FetchCall) => Response | null): FetchCall[] {
  const calls: FetchCall[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const call = fetchCallInfo(input, init);
    calls.push(call);
    const routed = routes ? routes(call) : null;
    return routed ?? jsonResponse(null);
  });
  return calls;
}

function installDenoStub(env: Record<string, string | undefined>): ServeHandler[] {
  const handlers: ServeHandler[] = [];
  (globalThis as unknown as Record<string, unknown>).Deno = {
    env: {
      get: (key: string): string | undefined => env[key],
    },
    serve: (handler: ServeHandler): void => {
      handlers.push(handler);
    },
  };
  return handlers;
}

async function loadServeHandler(
  entry: string,
  env: Record<string, string | undefined>,
): Promise<ServeHandler> {
  vi.resetModules();
  const handlers = installDenoStub(env);
  await import(/* @vite-ignore */ entry);
  const handler = handlers[0];
  if (!handler) {
    throw new Error(`Deno.serve handler was not registered for ${entry}`);
  }
  return handler;
}

interface SseParsedMessage {
  event?: string;
  data: string;
}

async function readAllSseEvents(response: Response): Promise<SseParsedMessage[]> {
  const reader = response.body?.getReader();
  if (!reader) return [];
  const decoder = new TextDecoder();
  let buffer = '';
  const events: SseParsedMessage[] = [];

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split('\n\n');
    buffer = parts.pop() || '';
    for (const part of parts) {
      if (!part.trim()) continue;
      const lines = part.split('\n');
      let event: string | undefined;
      const dataLines: string[] = [];
      for (const line of lines) {
        if (line.startsWith('event: ')) event = line.slice(7).trim();
        else if (line.startsWith('data: ')) dataLines.push(line.slice(6));
      }
      events.push({ event, data: dataLines.join('\n') });
    }
  }
  return events;
}

function routerRequest(body: unknown, token = 'test-user-token'): Request {
  return new Request('http://127.0.0.1:54321/functions/v1/router', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
}

const EXECUTION_ID = 'e0000000-0000-4000-8000-000000000099';

interface RouteOptions {
  challengerFails?: boolean;
  finalizeFails?: boolean;
  receiptLookupFails?: boolean;
  maxPerExecutionUsd?: string;
}

function createSupabaseAndProviderRoutes(options?: RouteOptions) {
  let callCount = 0;
  let finalizedExecutionState: { status: string; terminalOutcome: string } | null = null;
  return (call: FetchCall): Response | null => {
    // Auth endpoint
    if (call.url.includes('/auth/v1/user')) {
      return jsonResponse({
        id: SUBJECT_A,
        aud: 'authenticated',
        role: 'authenticated',
        email: 'debate-user@example.test',
      });
    }
    // Entitlements
    if (call.url.includes('/rest/v1/rpc/get_access_grant')) {
      return jsonResponse({
        subject_id: SUBJECT_A,
        role: 'user',
        enabled: true,
        allowed_features: ['chat'],
        max_daily_usd: '10.000000',
        max_per_execution_usd: options?.maxPerExecutionUsd ?? '2.000000',
      });
    }
    // Provider config
    if (call.url.includes('/rest/v1/rpc/get_user_provider_config')) {
      return jsonResponse({
        default_provider: 'openrouter',
        providers: [
          ...DEBATE_ROUTES.map((route) => providerRow(route)),
        ],
      });
    }
    if (call.url.includes('/rest/v1/rpc/get_user_provider_dispatch_key')) {
      return jsonResponse(FAKE_BYOK_CIPHERTEXT);
    }
    if (call.url.includes('/rest/v1/conversations')) {
      return jsonResponse({ user_id: SUBJECT_A, total_tokens: 0 });
    }
    if (call.url.includes('/rest/v1/cost_logs') || call.url.includes('/rest/v1/user_memories')) {
      return jsonResponse([]);
    }
    if (call.url.includes('/rest/v1/conversation_memory_state')) {
      return jsonResponse(null);
    }
    if (call.url.includes('/rest/v1/messages')) {
      return jsonResponse([]);
    }

    // PX03 create execution
    if (call.url.includes('/rest/v1/rpc/px03_create_execution')) {
      return jsonResponse({
        execution: {
          id: EXECUTION_ID,
          subject_id: SUBJECT_A,
          conversation_id: CONVERSATION_ID,
          client_request_key: 'req-debate-test',
          payload_hash: 'hash-debate-test',
          status: 'started',
          terminal_outcome: null,
        },
        reused: false,
      });
    }

    // PX05 admit execution
    if (call.url.includes('/rest/v1/rpc/px05_admit_execution')) {
      return jsonResponse({
        admitted: true,
        reason: 'admitted',
        reservation_id: 'r0000000-0000-4000-8000-000000000099',
        lease_id: 'l0000000-0000-4000-8000-000000000099',
        retry_after_seconds: 0,
        remaining_usd: '5.0',
      });
    }

    // PX03 record model call
    if (call.url.includes('/rest/v1/rpc/px03_record_model_call')) {
      callCount++;
      return jsonResponse({
        id: `c0000000-0000-4000-8000-00000000000${callCount}`,
        execution_id: EXECUTION_ID,
        stage: 'debate',
        participant: 'provider',
        status: 'completed',
        total_cost: 0.002,
        cost_status: 'settled',
      });
    }

    // PX05 commit from ledger
    if (call.url.includes('/rest/v1/rpc/px05_commit_from_ledger')) {
      return jsonResponse({
        state: 'committed',
        updated: true,
        reservation_id: 'r0000000-0000-4000-8000-000000000099',
        committed_usd: '0.006',
        calls: callCount,
      });
    }

    // PX03 finalize execution
    if (call.url.includes('/rest/v1/rpc/px03_finalize_execution')) {
      if (options?.finalizeFails) {
        return new Response('Database error on finalize', { status: 500 });
      }
      try {
        const body = typeof call.body === 'string' && call.body ? JSON.parse(call.body) : {};
        finalizedExecutionState = {
          status: body.p_status ?? 'completed',
          terminalOutcome: body.p_terminal_outcome ?? 'ok',
        };
      } catch {
        finalizedExecutionState = { status: 'completed', terminalOutcome: 'ok' };
      }
      return jsonResponse({
        execution: {
          id: EXECUTION_ID,
          status: finalizedExecutionState.status,
          terminal_outcome: finalizedExecutionState.terminalOutcome,
          finalized_at: new Date().toISOString(),
        },
        finalized: true,
      });
    }

    // PX03 get execution receipt
    if (call.url.includes('/rest/v1/rpc/px03_get_execution_receipt')) {
      if (options?.receiptLookupFails) {
        return new Response('Database error on receipt lookup', { status: 500 });
      }
      return jsonResponse({
        execution: {
          id: EXECUTION_ID,
          status: finalizedExecutionState?.status ?? 'started',
          terminal_outcome: finalizedExecutionState?.terminalOutcome ?? null,
          created_at: '2026-10-18T00:00:00.000Z',
          updated_at: '2026-10-18T00:00:05.000Z',
        },
        calls: [
          {
            stage: 'debate-proposer',
            participant: 'opencode',
            attempt_number: 1,
            cost_status: 'settled',
            total_cost: 0.002,
          },
          {
            stage: 'debate-challenger',
            participant: 'opencode',
            attempt_number: 1,
            cost_status: 'settled',
            total_cost: 0.002,
          },
          {
            stage: 'debate-synthesis',
            participant: 'opencode',
            attempt_number: 1,
            cost_status: 'settled',
            total_cost: 0.002,
          },
        ],
        reservation: {
          state: 'committed',
          committed_usd: 0.006,
        },
      });
    }

    // PX03 enqueue reconciliation
    if (call.url.includes('/rest/v1/rpc/px03_enqueue_reconciliation')) {
      return jsonResponse({
        id: 'rec-00000000-0000-4000-8000-000000000099',
        enqueued: true,
      });
    }

    // PX07 persist message
    if (call.url.includes('/rest/v1/rpc/px07_persist_message')) {
      return jsonResponse({
        message_id: 'm0000000-0000-4000-8000-000000000099',
        inserted: true,
      });
    }

    // Provider mock responses
    if (call.url.includes('/models')) {
      return jsonResponse({
        data: [
          { id: 'deepseek-v4.1-flash' },
          { id: 'deepseek-v4-flash' },
          { id: 'deepseek-v4-pro' },
          { id: 'gpt-6-luna' },
          { id: 'gpt-6-sol' },
          { id: 'claude-haiku-5-5' },
          { id: 'gemini-3.8-flash' },
        ],
      });
    }

    if (call.url.includes('opencode.ai')) {
      if (options?.challengerFails && (call.body.includes('adversarial reviewer') || call.body.includes('skeptic'))) {
        return new Response('OpenCode challenger upstream error', { status: 500 });
      }
      if (call.url.includes('/responses')) {
        return opencodeResponsesSseResponse('OpenCode debate turn response text.');
      }
      return openaiSseResponse('OpenCode debate turn response text.');
    }

    if (call.url.includes('openrouter.ai')) {
      if (options?.challengerFails && (call.body.includes('adversarial reviewer') || call.body.includes('skeptic'))) {
        return new Response('OpenRouter challenger upstream error', { status: 500 });
      }
      return openaiSseResponse('OpenRouter BYOK debate turn response text.');
    }

    if (call.url.includes('api.openai.com')) {
      if (options?.challengerFails) {
        return new Response('OpenAI upstream error', { status: 500 });
      }
      return openaiSseResponse('OpenAI challenger critique identifying architectural risks.');
    }

    if (call.url.includes('api.anthropic.com')) {
      return anthropicSseResponse('Anthropic response synthesizing multi-model debate.');
    }

    return null;
  };
}

describe('Deterministic Enabled-Debate Handler Integration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(['complete', 'disagreement', 'failed', 'eof'])(
    'attributes only completed reviews and sends the grounded request once (%s)',
    async (scenario) => {
      // This provider inventory supports both peer roles so the handler runs
      // the full debate instead of the degraded path exercised below.
      const routes = [
        servingRouteFixture('anthropic', 'claude-haiku-5-5'),
        servingRouteFixture('openai', 'gpt-6-luna'),
        { ...servingRouteFixture('openrouter', 'deepseek/deepseek-v4-1-flash'), canonicalId: 'deepseek-v4-1-flash' },
      ];
      const agreement = 'The release is safe to ship.';
      const objection = 'The release is not safe to ship.';
      const peerReply = scenario === 'disagreement' ? objection : agreement;
      const fallback = createSupabaseAndProviderRoutes();
      const calls = installFetchRecorder((call) => {
        if (call.url.includes('/rpc/get_user_provider_config')) {
          return jsonResponse({ default_provider: 'anthropic', providers: routes.map((route) => providerRow(route)) });
        }
        if (call.url.includes('openrouter.ai')) return openaiSseResponse(agreement);
        if (call.url.includes('api.openai.com')) {
          const delta = { type: 'response.output_text.delta', delta: peerReply };
          const terminal = {
            type: scenario === 'failed' ? 'response.failed' : 'response.completed',
            response: { usage: { input_tokens: 40, output_tokens: 10 } },
          };
          const tail = scenario === 'eof' ? '' : `data: ${JSON.stringify(terminal)}\n\n`;
          return new Response(`data: ${JSON.stringify(delta)}\n\n${tail}`, {
            headers: { 'content-type': 'text/event-stream' },
          });
        }
        return fallback(call);
      });
      const handler = await loadServeHandler(ROUTER_ENTRY, BASE_ROUTER_ENV);
      const originalQuery = 'Check release 157.';
      const context = 'Project fact 398.';
      const res = await handler(routerRequest({
        conversationId: CONVERSATION_ID,
        query: `${context}\n\n${originalQuery}`,
        originalQuery,
        mode: 'debate',
        debateProfile: 'general',
        platform: 'web',
        modelOverride: 'anthropic:claude-haiku-5-5',
      }));
      expect(res.status).toBe(200);
      expect(res.headers.get('X-Debate-Degraded')).not.toBe('true');
      const events = await readAllSseEvents(res);
      const providers = calls.filter((c) => /api\.anthropic\.com|api\.openai\.com|openrouter\.ai/.test(c.url));
      expect(providers).toHaveLength(4);
      for (const call of providers) {
        expect(call.body.split(originalQuery)).toHaveLength(2);
        expect(call.body.split(context)).toHaveLength(2);
      }
      const persisted = calls.filter((call) => call.url.includes('/rpc/px07_persist_message'))
        .map((call) => JSON.parse(call.body));
      expect(persisted.find((m) => m.p_role === 'user')?.p_content).toBe(originalQuery);
      const meta = events.filter((e) => e.data && e.data !== '[DONE]').map((e) => JSON.parse(e.data))
        .find((event) => event.type === 'meta');
      const synthesis = providers[providers.length - 1]!.body;
      expect(synthesis.split(agreement)).toHaveLength(2);
      expect(synthesis).toContain('skeptic, deepseek-v4-1-flash');
      const completedPeer = scenario === 'complete' || scenario === 'disagreement';
      expect(synthesis.includes('alternative architect, gpt-6-luna')).toBe(completedPeer);
      expect(synthesis.includes(objection)).toBe(scenario === 'disagreement');
      expect(meta?.debate_participants).toHaveLength(completedPeer ? 3 : 2);
      expect(persisted.find((m) => m.p_role === 'assistant')?.p_metadata.debate.participants)
        .toEqual(meta.debate_participants);
    },
  );

  it('refuses the existing incomplete BYOK inventory before admission or any provider charge', async () => {
    const calls = installFetchRecorder(createSupabaseAndProviderRoutes());
    const handler = await loadServeHandler(ROUTER_ENTRY, BASE_ROUTER_ENV);
    const res = await handler(stagedRequest({
      query: 'Debate the pros and cons of distributed consensus algorithms in high-throughput pipelines.',
      mode: 'debate', debateProfile: 'general',
    }));
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('debate_unavailable');
    expect(calls.some(c=>c.url.includes('opencode.ai'))).toBe(false);
    expect(providerCalls(calls)).toHaveLength(0);
    expect(calls.some(c=>c.url.includes('/rpc/px05_admit_execution'))).toBe(false);
  });

  it('preserves the completed BYOK draft and receipt without another request if peer providers fail', async () => {
    const calls = peerFixture({ challengerFails: true });
    const handler = await loadServeHandler(ROUTER_ENTRY, BASE_ROUTER_ENV);

    const req = routerRequest({
      conversationId: CONVERSATION_ID,
      query: 'Debate the pros and cons of distributed consensus algorithms in high-throughput pipelines.',
      history: [],
      mode: 'debate',
      modelOverride: 'anthropic:claude-haiku-5-5',
      debateProfile: 'general',
      platform: 'web',
    });

    const res = await handler(req);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    // A paid primary replacement must never run after a peer fails.
    expect(providerCalls(calls)).toHaveLength(3);
    expect(providerCalls(calls).filter(c=>c.url.includes('api.anthropic.com'))).toHaveLength(1);
    expect(res.headers.get('X-Debate-Degraded')).toBe('true');
    expect(res.headers.get('X-Debate-Degraded-Reason')).toBeTruthy();

    const events = await readAllSseEvents(res);
    expect(events.length).toBeGreaterThan(0);
    // The initial BYOK draft still emits a durable terminal receipt.
    const doneIndex = events.findIndex((e) => e.data.trim() === '[DONE]');
    expect(doneIndex).toBeGreaterThan(-1);

    const receiptIndex = events.findIndex((e) => {
      try {
        return JSON.parse(e.data)?.type === 'receipt';
      } catch {
        return false;
      }
    });
    expect(receiptIndex).toBeGreaterThan(-1);
    expect(receiptIndex).toBeLessThan(doneIndex);

    const receiptPayload = JSON.parse(events[receiptIndex]!.data);
    expect(receiptPayload.executionId).toBe(EXECUTION_ID);
    expect(receiptPayload.status).toBe('completed');
    expect(receiptPayload.terminalOutcome).toBe('ok');
    expect(receiptPayload.settlement.state).toBe('settled');
    expect(receiptPayload.transcript.saved).toBe(true);
    expect(receiptPayload.finalizedAt).toBeTruthy();
    expect(calls.some((c) => c.url.includes('opencode.ai'))).toBe(false);
  });

  it('uses the first draft verbatim after reviewer failure and preserves receipt ordering', async () => {
    const calls = peerFixture({ challengerFails: true });
    const handler = await loadServeHandler(ROUTER_ENTRY, BASE_ROUTER_ENV);

    const req = routerRequest({
      conversationId: CONVERSATION_ID,
      query: 'Analyze the architectural trade-offs with challenger failure.',
      history: [],
      mode: 'debate',
      modelOverride: 'anthropic:claude-haiku-5-5',
      debateProfile: 'general',
      platform: 'web',
    });

    const res = await handler(req);
    expect(res.status).toBe(200);

    // Degradation header must be stamped
    expect(res.headers.get('X-Debate-Degraded')).toBe('true');
    expect(res.headers.get('X-Debate-Degraded-Reason')).toBeTruthy();

    const events = await readAllSseEvents(res);
    const doneIndex = events.findIndex((e) => e.data.trim() === '[DONE]');
    const receiptIndex = events.findIndex((e) => {
      try {
        return JSON.parse(e.data)?.type === 'receipt';
      } catch {
        return false;
      }
    });

    expect(receiptIndex).toBeGreaterThan(-1);
    expect(receiptIndex).toBeLessThan(doneIndex);

    const receiptPayload = JSON.parse(events[receiptIndex]!.data);
    expect(receiptPayload.status).toBe('completed');
    expect(receiptPayload.terminalOutcome).toBe('ok');

    // Assistant message must persist degradation metadata
    const persistCalls = calls.filter((c) => c.url.includes('/rest/v1/rpc/px07_persist_message'));
    const assistantPersistCall = persistCalls.find((c) => {
      const body = JSON.parse(c.body);
      return body.p_role === 'assistant';
    });
    expect(assistantPersistCall).toBeTruthy();
    const assistantBody = JSON.parse(assistantPersistCall!.body);
    expect(assistantBody.p_metadata?.debate?.degraded).toBe(true);
    expect(assistantBody.p_metadata?.debate?.degradedReason).toBe('debate_draft_only');
    expect(assistantBody.p_content).toBe(proposal);
    expect(assistantBody.p_metadata?.debate?.active).toBe(false);
    expect(providerCalls(calls)).toHaveLength(3);
    expect(modelRows(calls).filter(r=>r.p_status==='dispatched').map(r=>r.p_stage)).toEqual([
      'debate-proposer','debate-challenger','debate-challenger',
    ]);
  });

  it('handles finalization failure by never fabricating a completed receipt and enqueuing execution_finalize_failed', async () => {
    const calls = peerFixture({ finalizeFails: true });
    const handler = await loadServeHandler(ROUTER_ENTRY, BASE_ROUTER_ENV);

    const req = routerRequest({
      conversationId: CONVERSATION_ID,
      query: 'Debate consensus when finalization fails.',
      history: [],
      mode: 'debate',
      modelOverride: 'anthropic:claude-haiku-5-5',
      debateProfile: 'general',
      platform: 'web',
    });

    const res = await handler(req);
    expect(res.status).toBe(200);

    const events = await readAllSseEvents(res);
    const doneIndex = events.findIndex((e) => e.data.trim() === '[DONE]');
    expect(doneIndex).toBeGreaterThan(-1);

    const receiptIndex = events.findIndex((e) => {
      try {
        return JSON.parse(e.data)?.type === 'receipt';
      } catch {
        return false;
      }
    });
    // In-stream receipt must reflect indeterminate status, never completed/ok!
    expect(receiptIndex).toBeGreaterThan(-1);
    expect(receiptIndex).toBeLessThan(doneIndex);

    const receiptPayload = JSON.parse(events[receiptIndex]!.data);
    expect(receiptPayload.status).toBe('indeterminate');
    expect(receiptPayload.terminalOutcome).toBe('execution_finalize_failed');

    // Reconciliation job must be enqueued
    const enqueueCalls = calls.filter((c) => c.url.includes('/rest/v1/rpc/px03_enqueue_reconciliation'));
    const finalizeReconcile = enqueueCalls.find((c) => {
      const b = JSON.parse(c.body);
      return b.p_kind === 'execution_finalize_failed';
    });
    expect(finalizeReconcile).toBeTruthy();
  });

  it('handles receipt lookup failure by emitting zero synthetic receipts and enqueuing receipt_projection_failed', async () => {
    const calls = peerFixture({ receiptLookupFails: true });
    const handler = await loadServeHandler(ROUTER_ENTRY, BASE_ROUTER_ENV);

    const req = routerRequest({
      conversationId: CONVERSATION_ID,
      query: 'Debate consensus when receipt lookup fails.',
      history: [],
      mode: 'debate',
      modelOverride: 'anthropic:claude-haiku-5-5',
      debateProfile: 'general',
      platform: 'web',
    });

    const res = await handler(req);
    expect(res.status).toBe(200);

    const events = await readAllSseEvents(res);
    const doneIndex = events.findIndex((e) => e.data.trim() === '[DONE]');
    expect(doneIndex).toBeGreaterThan(-1);

    // ZERO synthetic receipt events must be emitted!
    const receiptIndex = events.findIndex((e) => {
      try {
        return JSON.parse(e.data)?.type === 'receipt';
      } catch {
        return false;
      }
    });
    expect(receiptIndex).toBe(-1);

    // Normal [DONE] is preserved
    expect(events.some((e) => e.data.trim() === '[DONE]')).toBe(true);

    // Reconciliation job must be enqueued
    const enqueueCalls = calls.filter((c) => c.url.includes('/rest/v1/rpc/px03_enqueue_reconciliation'));
    const receiptReconcile = enqueueCalls.find((c) => {
      const b = JSON.parse(c.body);
      return b.p_kind === 'receipt_projection_failed';
    });
    expect(receiptReconcile).toBeTruthy();
  });

  it('handles both finalization and receipt lookup failure gracefully with zero synthetic receipts and preserved [DONE]', async () => {
    const calls = peerFixture({ finalizeFails: true, receiptLookupFails: true });
    const handler = await loadServeHandler(ROUTER_ENTRY, BASE_ROUTER_ENV);

    const req = routerRequest({
      conversationId: CONVERSATION_ID,
      query: 'Debate consensus when both DB calls fail.',
      history: [],
      mode: 'debate',
      modelOverride: 'anthropic:claude-haiku-5-5',
      debateProfile: 'general',
      platform: 'web',
    });

    const res = await handler(req);
    expect(res.status).toBe(200);

    const events = await readAllSseEvents(res);
    const receiptIndex = events.findIndex((e) => {
      try {
        return JSON.parse(e.data)?.type === 'receipt';
      } catch {
        return false;
      }
    });
    expect(receiptIndex).toBe(-1);
    expect(events.some((e) => e.data.trim() === '[DONE]')).toBe(true);

    const enqueueCalls = calls.filter((c) => c.url.includes('/rest/v1/rpc/px03_enqueue_reconciliation'));
    expect(enqueueCalls.length).toBeGreaterThanOrEqual(2);
  });

  it('rejects upfront with 402 budget_exhausted when debate preflight estimate exceeds maxPerExecutionUsd', async () => {
    const calls = installFetchRecorder(createSupabaseAndProviderRoutes({ maxPerExecutionUsd: '0.0001' }));
    const handler = await loadServeHandler(ROUTER_ENTRY, BASE_ROUTER_ENV);

    const req = routerRequest({
      conversationId: CONVERSATION_ID,
      query: 'Debate complex architecture requiring multi-model evaluation.',
      history: [],
      mode: 'debate',
      debateProfile: 'general',
      platform: 'web',
    });

    const res = await handler(req);
    expect(res.status).toBe(402);
    const data = await res.json();
    expect(data.error).toBe('request_cost_limit_exceeded');

    // Invariant: ZERO provider inference calls dispatched
    const providerDispatchCalls = calls.filter(
      (c) =>
        c.method === 'POST' &&
        (c.url.includes('chat/completions') ||
          c.url.includes('/responses') ||
          c.url.includes('/messages') ||
          c.url.includes(':generateContent')),
    );
    expect(providerDispatchCalls.length).toBe(0);
  });

  it('guards against late model call dispatch on already finalized execution', async () => {
    const { runMeteredCall, MeteredCallAccountingError } = await import('../../supabase/functions/router/metered_call.ts');
    const dummyStoreClient = {
      rpc: vi.fn(),
    };
    const finalizedExecution = {
      id: EXECUTION_ID,
      status: 'completed' as const,
      terminal_outcome: 'ok',
    };

    await expect(
      runMeteredCall(
        {
          store: dummyStoreClient as any,
          execution: finalizedExecution as any,
          stage: 'debate-challenger',
          participant: 'opencode',
        },
        async () => ({
          result: new Response('dummy'),
          servedModel: 'deepseek-v4-1-flash',
          usagePromise: Promise.resolve(null),
        }),
      ),
    ).rejects.toThrow(MeteredCallAccountingError);
  });

  it('fails closed when callProviderStream is called without a valid meter or after finalization', async () => {
    const routerModule = (await import(/* @vite-ignore */ ROUTER_ENTRY)) as {
      callProviderStream: (...args: unknown[]) => Promise<unknown>;
    };
    const callProviderStream = routerModule.callProviderStream;
    const { MeteredCallAccountingError, runMeteredCall } = await import('../../supabase/functions/router/metered_call.ts');

    const decision: any = {
      provider: 'opencode',
      model: 'deepseek-v4-1-flash',
      modelTier: 'standard',
      budgetCap: 1000,
      complexityScore: 50,
      rationaleTag: 'test',
      routingDebug: {},
    };
    const mockResolver = {
      resolveKey: vi.fn().mockResolvedValue('test-key'),
      isReady: vi.fn().mockReturnValue(true),
      getAvailableProviders: vi.fn().mockReturnValue(['opencode']),
      resolveProviderForModel: vi.fn(),
    };

    // 1. Missing meter (undefined / invalid) fails closed
    await expect(
      callProviderStream(
        decision,
        [{ role: 'user', content: 'test' }],
        [],
        new AbortController().signal,
        undefined,
        mockResolver as any,
        undefined, // missing meter!
      ),
    ).rejects.toThrow(MeteredCallAccountingError);

    // 2. Meter for already finalized execution fails closed
    let finalized = false;
    const context = {
      store: { rpc: vi.fn() } as any,
      execution: { id: EXECUTION_ID, status: 'started' as const, terminal_outcome: null } as any,
      stage: 'debate-challenger',
      participant: 'opencode',
      isFinalized: () => finalized,
    };

    finalized = true; // execution completed
    await expect(
      runMeteredCall(context, async () => ({
        result: new Response('dummy'),
        servedModel: 'deepseek-v4-1-flash',
        usagePromise: Promise.resolve(null),
      })),
    ).rejects.toThrow(MeteredCallAccountingError);
  });

  it('deducts prompt token input cost and blocks dispatch when output budget is exhausted', async () => {
    const { createExecutionOutputBudget } = await import('../../supabase/functions/router/admission.ts');

    // Budget of $0.001
    const budget = createExecutionOutputBudget(0.001);

    // Stage 1: prompt tokens 2000 @ $0.20/1M = $0.0004 input cost
    // Output tokens 1000 @ $0.40/1M = $0.0004 output cost
    // Total stage 1 cost = $0.0008, remaining = $0.0002
    const stage1Cap = budget.clampTokenCap(1000, 0.40, 2000, 0.20);
    expect(stage1Cap).toBe(1000);
    expect(budget.remainingUsd()).toBeLessThan(0.0003);

    // Stage 2: prompt tokens 3000 @ $0.20/1M = $0.0006 input cost
    // Since remaining ($0.0002) < input cost ($0.0006), clampTokenCap must return 0!
    const stage2Cap = budget.clampTokenCap(1000, 0.40, 3000, 0.20);
    expect(stage2Cap).toBe(0);
    expect(budget.remainingUsd()).toBe(0);
  });
});
// Every dispatch is a synthetic fetch observed at the actual handler boundary.
const peerRoutes = [
  servingRouteFixture('anthropic', 'claude-haiku-5-5'),
  servingRouteFixture('openai', 'gpt-6-luna'),
  { ...servingRouteFixture('openrouter', 'deepseek/deepseek-v4-1-flash'), canonicalId: 'deepseek-v4-1-flash' },
];
const proposal = 'The completed first draft.';
const providerCalls = (calls: FetchCall[]) => calls.filter((c) =>
  c.method === 'POST' && /api\.anthropic\.com|api\.openai\.com|openrouter\.ai|opencode\.ai|generativelanguage\.googleapis\.com/.test(c.url));
const modelRows = (calls: FetchCall[]) => calls.filter((c)=>c.url.includes('/rpc/px03_record_model_call')).map(c=>JSON.parse(c.body));
const chargeQuery = 'Analyze and compare the tradeoffs, benefits, risks and costs of an in-memory cache and a file based cache for a document management service. Include edge cases and recommend a policy.';

function peerFixture(options: RouteOptions & { proposerFails?: boolean; missingPeer?: boolean } = {}) {
  const fallback = createSupabaseAndProviderRoutes(options);
  let primary = 0;
  return installFetchRecorder((call) => {
    if (call.url.includes('/rpc/get_user_provider_config')) {
      return jsonResponse({default_provider:'anthropic',providers: (options.missingPeer?peerRoutes.slice(0,1):peerRoutes).map(r=>providerRow(r))});
    }
    if (call.url.includes('api.anthropic.com') && ++primary===1) {
      return options.proposerFails ? new Response('unavailable',{status:500}) : anthropicSseResponse(proposal);
    }
    if (call.url.includes('api.openai.com') || call.url.includes('openrouter.ai')) {
      if(options.challengerFails) return new Response('unavailable',{status:503});
      return call.url.includes('api.openai.com') ? opencodeResponsesSseResponse('Peer review A') : openaiSseResponse('Peer review B');
    }
    return fallback(call);
  });
}
function stagedRequest(extra: Record<string,unknown>) {
  return routerRequest({ conversationId:CONVERSATION_ID,query:chargeQuery,history:[],platform:'web',...extra });
}
describe('No implicit multi-call execution or charged recovery', () => {
  afterEach(()=>{vi.restoreAllMocks()});
  it('honors the documented legacy debate toggle with available peers', async () => {
    const calls = peerFixture();
    const handler = await loadServeHandler(ROUTER_ENTRY, { ...BASE_ROUTER_ENV, ENABLE_DEBATE_MODE: 'true' });
    const res = await handler(stagedRequest({ platform: 'mobile', modelOverride: 'debate' }));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(res.headers.get('X-Debate-Mode')).toBe('true');
    expect(res.headers.get('X-Model-Override')).toBe('debate:general');
    await readAllSseEvents(res);
    expect(providerCalls(calls).length).toBeGreaterThanOrEqual(3);
    expect(modelRows(calls).filter(r => r.p_status === 'dispatched')).toHaveLength(providerCalls(calls).length);
  });
  it.each([undefined,'off','auto'])('only the explicit Auto choice opts in when the server threshold is crossed (%s)',async (mode)=>{
    const calls=peerFixture();
    const handler=await loadServeHandler(ROUTER_ENTRY,{...BASE_ROUTER_ENV,ENABLE_DEBATE_AUTO:'true',DEBATE_COMPLEXITY_THRESHOLD:'1'});
    const res=await handler(stagedRequest({mode}));
    expect(res.status).toBe(200);
    await readAllSseEvents(res);
    if(mode==='auto') expect(providerCalls(calls).length).toBeGreaterThanOrEqual(3);
    else expect(providerCalls(calls)).toHaveLength(1);
    expect(res.headers.get('X-Debate-Mode')==='true').toBe(mode==='auto');
  });
  it.each(['unavailable','off','compare','smd'])('rejects %s before booking a different paid route',async cause=>{
    const calls=peerFixture({missingPeer:cause==='unavailable'});
    const handler=await loadServeHandler(ROUTER_ENTRY,{...BASE_ROUTER_ENV,ENABLE_DEBATE_MODE:cause==='off'?'false':'true'});
    const res=await handler(stagedRequest({
      mode:cause==='smd'?'smd_light':'debate',
      ...(cause==='compare'?{comparisonGroupId:'33333333-3333-4333-8333-333333333333'}:{}),
      modelOverride:'anthropic:claude-haiku-5-5',
    }));
    if(res.ok) await readAllSseEvents(res);
    expect(providerCalls(calls)).toHaveLength(0);
    expect(modelRows(calls)).toEqual([]);
    expect(calls.some(c=>/px03_create_execution|px05_admit_execution|px07_persist_message/.test(c.url))).toBe(false);
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe(cause==='smd'?'smd_unavailable':'debate_unavailable');
  });
  it('does not resubmit the prompt after a failed proposer',async()=>{
    const calls=peerFixture({proposerFails:true});
    const handler=await loadServeHandler(ROUTER_ENTRY,BASE_ROUTER_ENV);
    const res=await handler(stagedRequest({mode:'debate',modelOverride:'anthropic:claude-haiku-5-5'}));
    if(res.ok) await readAllSseEvents(res);
    expect(providerCalls(calls)).toHaveLength(1);
    const rows = modelRows(calls);
    expect(rows.filter(r=>r.p_status==='dispatched').map(r=>r.p_stage)).toEqual(['debate-proposer']);
    expect(rows.every(r=>r.p_stage==='debate-proposer' && r.p_attempt_number===1)).toBe(true);
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({code:'review_incomplete',executionId:EXECUTION_ID});
    expect(calls.some(c=>c.url.includes('/rpc/px05_commit_from_ledger'))).toBe(true);
    expect(calls.some(c=>c.url.includes('/rpc/px03_finalize_execution') && JSON.parse(c.body).p_status==='failed')).toBe(true);
  });
  it.each(['draft','skeptic','synthesis','success'] as const)('never retries or replaces a failed structured stage (%s)', async scenario=>{
    const handler=await loadServeHandler(ROUTER_ENTRY,{...BASE_ROUTER_ENV,ENABLE_SMD_LIGHT:'true',ENABLE_GOOGLE:'true'});
    const route=servingRouteFixture('google','gemini-3.8-flash');
    const fallback=createSupabaseAndProviderRoutes();
    let count=0;
    const calls=installFetchRecorder(call=>{
      if(call.url.includes('/rpc/get_user_provider_config')) return jsonResponse({default_provider:'google',providers:[providerRow(route),providerRow(peerRoutes[0]!)]});
      if(!call.url.includes('generativelanguage.googleapis.com')) return fallback(call);
      count++;
      if(scenario==='draft'&&count===1) return new Response('rejected',{status:503});
      const skeptic={issues:[]};
      const synth={accepted_changes:[],rejected_criticisms:[],unresolved_risks:[],rewrite_instructions:[],should_rewrite:false,overall_confidence:'high'};
      const invalid=(count===2&&scenario==='skeptic')||(count===3&&scenario==='synthesis');
      const text=count===1||count===4?'Synthetic answer':invalid?'{}':JSON.stringify(count===2?skeptic:synth);
      const frame={candidates:[{content:{parts:[{text}]},finishReason:'STOP'}],usageMetadata:{promptTokenCount:60,candidatesTokenCount:15,totalTokenCount:75}};
      return call.url.includes('streamGenerateContent') ? new Response('data: '+JSON.stringify(frame)+'\n\n',{headers:{'content-type':'text/event-stream'}}) : jsonResponse(frame);
    });
    const res=await handler(stagedRequest({mode:'smd_light'}));
    if(res.ok) await readAllSseEvents(res);
    const expected={draft:1,skeptic:2,synthesis:3,success:4}[scenario];
    const stages=modelRows(calls);
    expect(providerCalls(calls).map(c=>new URL(c.url).host)).toEqual(Array(expected).fill('generativelanguage.googleapis.com'));
    const expectedStages=['smd-draft','smd-skeptic','smd-synth','smd-formatter'].slice(0,expected);
    expect(stages.filter(r=>r.p_status==='dispatched').map(r=>r.p_stage)).toEqual(expectedStages);
    expect(stages.every(r=>expectedStages.includes(r.p_stage))).toBe(true);
    expect(stages.every(r=>r.p_attempt_number===1)).toBe(true);
    expect(res.status).toBe(scenario==='success'?200:502);
    if(scenario==='success') expect(res.headers.get('X-SMD-Mode')).toBe('true');
    else expect(await res.json()).toMatchObject({code:'review_incomplete',executionId:EXECUTION_ID});
    expect(calls.some(c=>c.url.includes('/rpc/px05_commit_from_ledger'))).toBe(true);
  });
});
