import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./config', () => ({
  CONFIG: {
    SUPABASE_URL: 'https://project.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key',
    ROUTER_ENDPOINT: 'https://project.supabase.co/functions/v1/router',
  },
}));

const { getSessionMock, signOutMock } = vi.hoisted(() => ({
  getSessionMock: vi.fn(),
  signOutMock: vi.fn(),
}));

vi.mock('./lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: getSessionMock,
      signOut: signOutMock,
    },
  },
}));

import { askPrismatix, askPrismatixSync, resetConversation } from './smartFetch';

function createJwt(iss: string): string {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
  const payload = btoa(JSON.stringify({ iss }))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
  return `${header}.${payload}.sig`;
}

function makeStream(content: string): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(content));
      controller.close();
    },
  });
}

async function readStream(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let result = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    result += decoder.decode(value, { stream: true });
  }
  return result;
}

describe('smartFetch debate support', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    resetConversation();

    getSessionMock.mockResolvedValue({
      data: {
        session: {
          access_token: createJwt('https://project.supabase.co/auth/v1'),
        },
      },
      error: null,
    });

    signOutMock.mockResolvedValue(undefined);
  });

  it('leaves the served model unreported when the router model header is absent', async () => {
    const sse = 'data: {"type":"content_block_delta","delta":{"text":"answer"}}\n\n';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(makeStream(sse), { status: 200 })));

    const result = await askPrismatix('Use the selected model');

    expect(result?.model).toBeUndefined();
    expect(result?.stream).toBeDefined();
    expect(await readStream(result!.stream)).toBe(sse);
  });

  it('preserves the router model when its response header is present', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(makeStream(''), {
      status: 200,
      headers: { 'X-Router-Model': 'gemini-3.8-flash' },
    })));

    const result = await askPrismatix('Use the selected model');

    expect(result?.model).toBe('gemini-3.8-flash');
  });

  it('preserves but does not treat an unknown server model id as a catalog model', async () => {
    const routeDecision = encodeURIComponent(JSON.stringify({
      selection: 'auto',
      modelTier: 'gemini-3.8-flash',
      reason: 'planned route',
    }));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(makeStream(''), {
      status: 200,
      headers: {
        'X-Router-Model': 'gemini-4.2-flash',
        'X-Route-Decision': routeDecision,
      },
    })));

    const result = await askPrismatix('Use the selected model');

    expect(result?.model).toBeUndefined();
    expect(result?.reportedModel).toBe('gemini-4.2-flash');
  });

  it('binds both Compare requests and prevents extra automatic debate calls', async () => {
    const compareId = '33333333-3333-4333-8333-333333333333';
    const response = new Response(makeStream(''), { status: 200, headers: { 'X-Router-Model': 'gemini-3.8-flash' } });
    const fetchMock = vi.fn().mockResolvedValue(response);
    vi.stubGlobal('fetch', fetchMock);

    await askPrismatix('Compare these options', [], [], null, 'high', { comparisonGroupId: compareId });

    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    const body = JSON.parse(String(init.body));
    expect(body.comparisonGroupId).toBe(compareId);
    expect(body.mode).toBe('off');
    expect(body.debateProfile).toBe('off');
  });

  it('sends an exact account serving route and the selected routing profile unchanged', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(makeStream(''), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await askPrismatix('Use this route', [], [], 'openai:gpt-4.1', 'high', undefined, undefined, undefined, undefined, 'economy');

    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    const body = JSON.parse(String(init.body));
    expect(body.modelOverride).toBe('openai:gpt-4.1');
    expect(body.routingProfile).toBe('economy');
  });

  it('retains the server execution identity when Compare stream reading fails', async () => {
    const executionId = '44444444-4444-4444-8444-444444444444';
    const brokenStream = new ReadableStream<Uint8Array>({
      start(controller) { controller.error(new Error('connection dropped')); },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(brokenStream, {
      status: 200,
      headers: { 'X-Prismatix-Execution-Id': executionId, 'X-Router-Model': 'gemini-3.8-flash' },
    })));

    const result = await askPrismatixSync('Compare these', [], [], null, 'high', {
      comparisonGroupId: '33333333-3333-4333-8333-333333333333',
    });

    expect(result?.executionId).toBe(executionId);
    expect(result?.terminationStatus).toBe('error');
    expect(result?.isDoneReceived).toBe(false);
  });

  it('sends mode=debate and debateProfile when enabled and parses X-Debate-* headers', async () => {
    const sse = 'data: {"type":"content_block_delta","delta":{"text":"hello"}}\n\n';
    const response = new Response(makeStream(sse), {
      status: 200,
      headers: {
        'X-Router-Model': 'gemini-2.5-flash',
        'X-Complexity-Score': '55',
        'X-Debate-Mode': 'true',
        'X-Debate-Profile': 'code',
        'X-Debate-Trigger': 'auto',
        'X-Debate-Model': 'gemini-3.1-pro',
        'X-Debate-Cost-Note': 'dual model',
      },
    });
    const fetchMock = vi.fn().mockResolvedValue(response);
    vi.stubGlobal('fetch', fetchMock);

    const result = await askPrismatix(
      'Implement this',
      [],
      [],
      null,
      'high',
      { mode: 'debate', debateProfile: 'code' },
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const firstCall = fetchMock.mock.calls[0];
    expect(firstCall).toBeDefined();
    const init = firstCall![1] as RequestInit;
    const body = JSON.parse(String(init.body));
    expect(body.mode).toBe('debate');
    expect(body.debateProfile).toBe('code');

    expect(result?.debateActive).toBe(true);
    expect(result?.debateProfile).toBe('code');
    expect(result?.debateTrigger).toBe('auto');
    expect(result?.debateModel).toBe('gemini-3.1-pro');
    expect(result?.debateCostNote).toBe('dual model');
    expect(result?.stream).toBeDefined();
    expect(await readStream(result!.stream)).toBe(sse);
  });

  it('parses the X-Route-Decision explanation header into routeInfo', async () => {
    const explanation = {
      selection: 'auto',
      role: 'economy',
      modelTier: 'deepseek-v4-flash',
      gateway: 'opencode',
      reason: "Highest-ranked available model for role 'economy'.",
      fallbackUsed: false,
      attemptedModels: [],
      priceKnown: true,
    };
    const sse = 'data: {"type":"content_block_delta","delta":{"text":"hi"}}\n\n';
    const response = new Response(makeStream(sse), {
      status: 200,
      headers: {
        'X-Router-Model': 'deepseek-v4-flash',
        'X-Router-Rationale': 'opencode-economy',
        'X-Route-Decision': encodeURIComponent(JSON.stringify(explanation)),
      },
    });
    const fetchMock = vi.fn().mockResolvedValue(response);
    vi.stubGlobal('fetch', fetchMock);

    const result = await askPrismatix('Hello world');

    expect(result?.routeInfo).toEqual(explanation);
    expect(result?.rationale).toBe('opencode-economy');
  });

  it('survives a malformed X-Route-Decision header without breaking the stream', async () => {
    const sse = 'data: {"type":"content_block_delta","delta":{"text":"hi"}}\n\n';
    const response = new Response(makeStream(sse), {
      status: 200,
      headers: {
        'X-Router-Model': 'deepseek-v4-flash',
        'X-Route-Decision': '%not-encoded-json%',
      },
    });
    const fetchMock = vi.fn().mockResolvedValue(response);
    vi.stubGlobal('fetch', fetchMock);

    const result = await askPrismatix('Hello world');

    expect(result?.routeInfo).toBeUndefined();
    expect(result?.stream).toBeDefined();
    expect(await readStream(result!.stream)).toBe(sse);
  });

  it('explicitly opts out and omits response metadata when debate is not enabled', async () => {
    const response = new Response(makeStream('data: {"type":"meta"}\n\n'), {
      status: 200,
      headers: {
        'X-Router-Model': 'gemini-2.5-flash',
      },
    });
    const fetchMock = vi.fn().mockResolvedValue(response);
    vi.stubGlobal('fetch', fetchMock);

    const result = await askPrismatix('Hello world');

    const firstCall = fetchMock.mock.calls[0];
    expect(firstCall).toBeDefined();
    const init = firstCall![1] as RequestInit;
    const body = JSON.parse(String(init.body));
    expect(body.mode).toBe('off');
    expect(body.debateProfile).toBe('off');
    expect(result?.debateActive).toBeUndefined();
    expect(result?.debateProfile).toBeUndefined();
    expect(result?.debateTrigger).toBeUndefined();
    expect(result?.debateModel).toBeUndefined();
    expect(result?.debateCostNote).toBeUndefined();
  });

  it('passes private image storage references to the router when provided', async () => {
    const response = new Response(makeStream('data: {"type":"meta"}\n\n'), {
      status: 200,
      headers: {
        'X-Router-Model': 'gemini-2.5-flash',
      },
    });
    const fetchMock = vi.fn().mockResolvedValue(response);
    vi.stubGlobal('fetch', fetchMock);

    await askPrismatix(
      'Analyze this',
      [],
      [],
      null,
      'high',
      undefined,
      'supabase://chat-uploads/user-id/image.png',
    );

    const firstCall = fetchMock.mock.calls[0];
    expect(firstCall).toBeDefined();
    const init = firstCall![1] as RequestInit;
    const body = JSON.parse(String(init.body));
    expect(body.imageStorageUrl).toBe('supabase://chat-uploads/user-id/image.png');
  });

  it('preserves terminal receipt and interruption status in sync responses', async () => {
    const receipt = { executionId: 'exec-1', status: 'indeterminate', terminalOutcome: 'upstream_interrupted', transcript: { saved: true }, settlement: { state: 'pending', committedUsd: 0, pendingCalls: 1 }, calls: [] };
    const sse = [
      { type: 'content_block_delta', delta: { text: 'partial answer' } },
      { type: 'receipt', ...receipt },
    ].map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
    const fetchMock = vi.fn().mockResolvedValue(new Response(makeStream(sse), {
      status: 200,
      headers: { 'X-Router-Model': 'gemini-3.8-flash', 'X-Prismatix-Execution-Id': 'exec-1' },
    }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await askPrismatixSync('test compare result');

    expect(result?.content).toBe('partial answer');
    expect(result?.receipt).toMatchObject(receipt);
    expect(result?.terminationStatus).toBe('interrupted');
    expect(result?.executionId).toBe('exec-1');
  });
});
