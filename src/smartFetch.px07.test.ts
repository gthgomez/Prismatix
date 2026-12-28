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

import {
  askPrismatix,
  askPrismatixSync,
  DuplicateRequestError,
  getConversationId,
  resetConversation,
} from './smartFetch';
import { planInitialConversation, readSelectedConversation } from './services/conversationState';
import { isCatalogSkewed, noteServerTariffVersion } from './catalogSkew';

function createJwt(iss: string): string {
  const enc = (value: unknown) =>
    btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  return `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc({ iss })}.sig`;
}

function makeStream(content: string): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(content));
      controller.close();
    },
  });
}

function okResponse(): Response {
  return new Response(makeStream('data: {"type":"meta"}\n\n'), {
    status: 200,
    headers: { 'X-Router-Model': 'deepseek-v4-pro' },
  });
}

const expiredSession = () => new Response(JSON.stringify({error:'Unauthorized: Invalid or expired token'}), {status:401});
const sessionFor = (id:string, version=1) => ({
  data: {session:{access_token:createJwt('https://project.supabase.co/auth/v1')+String(version),user:{id}}},
  error:null,
});
const scopedSend = () => askPrismatix('Hello', [], [], undefined, undefined, undefined,
  undefined, undefined, undefined, undefined, undefined, {userId:'first-account',conversationId:getConversationId()});

describe('PX07 smartFetch continuity', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    resetConversation();
    getSessionMock.mockResolvedValue({
      data: { session: { access_token: createJwt('https://project.supabase.co/auth/v1') } },
      error: null,
    });
    signOutMock.mockResolvedValue(undefined);
  });

  it('retains an explicit zero cap and the uploaded references on a synchronous comparison request', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(okResponse());
    const ref = { ordinal: 0, kind: 'image' as const, storageRef: 'storage://images/user-a/test.png',
      videoAssetId: null, available: true };
    await askPrismatixSync('describe', [], [{ name: 'test.png', kind: 'image', isImage: true, imageData: 'aGVsbG8=' }],
      undefined, 'high', undefined, 'balanced', 0, undefined, {
        conversationId: getConversationId(), attachmentRefs: [ref], singleCallOnly: true,
      });
    expect(fetch).toHaveBeenCalledOnce();
    expect(JSON.parse(String(fetch.mock.calls[0]![1]?.body))).toMatchObject({
      spendCapUsd: 0, attachmentRefs: [ref], imageStorageUrl: ref.storageRef, singleCallOnly: true,
    });
  });

  it.each([NaN, -0.001, Infinity, -Infinity, '0' as unknown as number])(
    'rejects invalid spend limit %s before issuing a request', async (limit) => {
      const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(okResponse());
      await expect(askPrismatixSync('hi', [], [], null, 'high', undefined, 'balanced', limit))
        .rejects.toThrow(/spend cap/i);
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it('detects a changed server tariff on a rejected request without issuing another request', async () => {
    noteServerTariffVersion(null);
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"error":"provider_rejected"}', {
      status: 401, headers: { 'X-Prismatix-Tariff': 'fixture-new-release' },
    }));
    try {
      await expect(askPrismatix('hello')).rejects.toMatchObject({ status: 401 });
      expect(fetch).toHaveBeenCalledOnce();
      expect(isCatalogSkewed()).toBe(true);
    } finally {
      noteServerTariffVersion(null);
    }
  });

  it('does not leak the shared conversation id across an account change', () => {
    const accountAId = getConversationId();
    // Account B has no per-user selection: the shared id must be reset before B
    // can send, so it can never target account A's conversation.
    const plan = planInitialConversation(readSelectedConversation('account-b'));
    expect(plan.resetGlobalConversation).toBe(true);
    if (plan.resetGlobalConversation) resetConversation();
    expect(getConversationId()).not.toBe(accountAId);
  });

  it('sends a stable x-client-request-id and reuses it on the 401 retry', async () => {
    getSessionMock.mockResolvedValueOnce(sessionFor('first-account')).mockResolvedValueOnce(sessionFor('first-account',2));
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(expiredSession())
      .mockResolvedValueOnce(okResponse());
    vi.stubGlobal('fetch', fetchMock);

    const result = await scopedSend();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const firstHeaders = (fetchMock.mock.calls[0]![1] as RequestInit).headers as Record<string, string>;
    const secondHeaders = (fetchMock.mock.calls[1]![1] as RequestInit).headers as Record<string, string>;
    const firstId = firstHeaders['x-client-request-id'];
    expect(firstId).toBeTruthy();
    expect(secondHeaders['x-client-request-id']).toBe(firstId);
    expect(firstHeaders.Authorization).not.toBe(secondHeaders.Authorization);
    expect(result?.clientRequestId).toBe(firstId);
  });

  it('pins the selected conversation and does not retry a paid request under a new account', async () => {
    const conversationId = '00000000-0000-4000-8000-000000000900';
    expect(getConversationId()).not.toBe(conversationId);
    const session = (id: string) => ({
      data: { session: { access_token: createJwt('https://project.supabase.co/auth/v1'), user: { id } } },
      error: null,
    });
    getSessionMock.mockResolvedValueOnce(session('first-account')).mockResolvedValueOnce(session('second-account'));
    const fetchMock = vi.fn().mockResolvedValueOnce(expiredSession()).mockResolvedValueOnce(okResponse());
    vi.stubGlobal('fetch', fetchMock);

    const scope = { userId: 'first-account', conversationId };
    await expect(askPrismatix('Keep this in the original chat', [], [], undefined, undefined, undefined,
      undefined, undefined, undefined, undefined, undefined, scope)).rejects.toThrow(/account changed/i);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String((fetchMock.mock.calls[0]![1] as RequestInit).body)).conversationId).toBe(conversationId);
    expect(signOutMock).not.toHaveBeenCalled();
  });

  it('does not sign out a newer account when an older retry returns 401', async () => {
    const session = (id: string) => ({
      data: { session: { access_token: createJwt('https://project.supabase.co/auth/v1'), user: { id } } },
      error: null,
    });
    getSessionMock.mockResolvedValueOnce(session('first-account')).mockResolvedValueOnce(sessionFor('first-account',2))
      .mockResolvedValueOnce(session('second-account'));
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(expiredSession())
      .mockResolvedValueOnce(expiredSession());
    vi.stubGlobal('fetch', fetchMock);
    const scope = { userId: 'first-account', conversationId: getConversationId() };
    await expect(askPrismatix('An earlier account request', [], [], undefined, undefined, undefined,
      undefined, undefined, undefined, undefined, undefined, scope)).rejects.toThrow('Session expired');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(signOutMock).not.toHaveBeenCalled();
  });

  it.each([
    ['opaque 401','nope',{}],
    ['provider rejection',JSON.stringify({code:'provider_key_invalid',provider:'openai'}),{}],
    ['execution started',JSON.stringify({error:'Unauthorized: Invalid or expired token',executionId:'started'}),{}],
    ['response already metered',JSON.stringify({error:'Unauthorized: Invalid or expired token'}),{'X-Execution-Id':'started'}],
  ] as const)('never repeats or signs out for %s',async(_label,body,headers)=>{
    getSessionMock.mockResolvedValueOnce(sessionFor('first-account')).mockResolvedValueOnce(sessionFor('first-account',2));
    const fetchMock=vi.fn().mockResolvedValueOnce(new Response(body,{status:401,headers})).mockResolvedValueOnce(okResponse());
    vi.stubGlobal('fetch',fetchMock);
    await expect(scopedSend()).rejects.toMatchObject({status:401});
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(signOutMock).not.toHaveBeenCalled();
  });
  it('never resubmits with an unchanged session or an unpinned account',async()=>{
    for (const pinned of [true,false]) {
      getSessionMock.mockReset().mockResolvedValue(sessionFor('first-account'));
      const fetchMock=vi.fn().mockResolvedValueOnce(expiredSession()).mockResolvedValueOnce(okResponse());
      vi.stubGlobal('fetch',fetchMock);
      await expect(pinned?scopedSend():askPrismatix('Hello')).rejects.toThrow(/session expired/i);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
    expect(signOutMock).toHaveBeenCalledTimes(1);
  });
  it('never silently opts a default or regenerated turn into extra calls',async()=>{
    const fetchMock=vi.fn().mockResolvedValueOnce(okResponse());
    vi.stubGlobal('fetch',fetchMock);
    await askPrismatix('Hello');
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toMatchObject({mode:'off',debateProfile:'off'});
  });
  it('separates the user text from grounding and attachments for persistence', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    vi.stubGlobal('fetch', fetchMock);
    const originalQuery = 'When is the deadline?';
    const context = 'Project excerpt: Friday.\n\n';
    await askPrismatix(context + originalQuery, [], [
      { name: 'notes.md', isImage: false, kind: 'text', content: 'file body' },
    ], undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    { conversationId: getConversationId(), originalQuery });
    const body = JSON.parse(String((fetchMock.mock.calls[0]![1] as RequestInit).body));
    expect(body.query).toContain(context);
    expect(body.query).toContain('file body');
    expect(body.originalQuery).toBe(originalQuery);
  });

  it('sends the original query separately when text-file content is merged', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    vi.stubGlobal('fetch', fetchMock);

    await askPrismatix('User question', [], [
      { name: 'notes.md', isImage: false, kind: 'text', content: 'file body' },
    ]);

    const body = JSON.parse(String((fetchMock.mock.calls[0]![1] as RequestInit).body));
    expect(body.query).toContain('file body');
    expect(body.originalQuery).toBe('User question');
  });

  it('throws a DuplicateRequestError carrying the execution id for 409 duplicate_request', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: 'duplicate_request',
          code: 'duplicate_request',
          executionId: 'e0000000-0000-4000-8000-000000000001',
        }),
        { status: 409 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const promise = askPrismatix('Hello');
    await expect(promise).rejects.toBeInstanceOf(DuplicateRequestError);
    await promise.catch((error: DuplicateRequestError) => {
      expect(error.executionId).toBe('e0000000-0000-4000-8000-000000000001');
    });
  });

  it('surfaces request_key_conflict as a plain error (never a silent reload)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ error: 'request_key_conflict', code: 'request_key_conflict' }),
        { status: 409 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const error = await askPrismatix('Hello').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(DuplicateRequestError);
    expect((error as Error).message).toBe('request_key_conflict');
  });
});
