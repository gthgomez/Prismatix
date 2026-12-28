import { describe, expect, it, vi } from "vitest";
import type { MemoryRpcClient } from "../../supabase/functions/_shared/memory_contract";
import { handleMemoryRequest } from "../../supabase/functions/memory/index";

const subject = "11111111-1111-4111-8111-111111111111";
function fixture(user: string | null = subject) {
  const rpc = vi.fn(async (
    name: string,
    _params?: Record<string, unknown>,
  ): Promise<{ data: unknown; error: { message?: string; code?: string } | null }> => ({
    data: name === "get_access_grant"
      ? {
        subject_id: subject,
        enabled: true,
        role: "user",
        allowed_features: ["chat", "memory"],
      }
      : name === "memory_search"
      ? []
      : { enabled: true, entitled: true, count: 0, jobs: [] },
    error: null,
  }));
  return {
    rpc,
    auth: {
      getUser: vi.fn(async () => ({
        data: { user: user ? { id: user } : null },
        error: null,
      })),
    },
  };
}
const env = (
  key: string,
) => ({
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "fake-server-key",
  ALLOWED_ORIGIN: "https://app.example",
}[key]);
const request = (body: unknown, auth = true) =>
  new Request("https://example/memory", {
    method: "POST",
    headers: auth ? { Authorization: "Bearer fake-user-token" } : {},
    body: JSON.stringify(body),
  });
describe("authenticated memory controls", () => {
  it("rejects unauthenticated calls before any storage access", async () => {
    const client = fixture(null);
    const res = await handleMemoryRequest(
      request({ action: "status" }, false),
      {
        getEnv: env,
        createClient: () => client,
      },
    );
    expect(res.status).toBe(401);
    expect(client.rpc).not.toHaveBeenCalled();
  });
  it("binds search to validated identity and rejects supplied account selectors", async () => {
    const client = fixture();
    const deps = { getEnv: env, createClient: () => client };
    const res = await handleMemoryRequest(
      request({ action: "search_memory", query: "café" }),
      deps,
    );
    expect(res.status).toBe(200);
    expect(client.rpc).toHaveBeenCalledWith("memory_search", {
      p_subject_id: subject,
      p_query: "café",
      p_limit: 8,
    });
    expect(
      (await handleMemoryRequest(
        request({ action: "search_memory", query: "x", user_id: "other" }),
        deps,
      )).status,
    ).toBe(400);
  });
  it("validates corrections and never accepts worker RPCs through the public endpoint", async () => {
    const client = fixture();
    const deps = { getEnv: env, createClient: () => client };
    expect(
      (await handleMemoryRequest(
        request({ action: "correct", id: "bad", text: "valid text" }),
        deps,
      )).status,
    ).toBe(400);
    expect(
      (await handleMemoryRequest(
        request({ action: "memory_complete", facts: [] }),
        deps,
      )).status,
    ).toBe(400);
    expect(
      (await handleMemoryRequest(
        request({ action: "remember", text: "x".repeat(501) }),
        deps,
      ))
        .status,
    ).toBe(400);
  });
  it("uses owner-bound UUID pagination and rejects date cursors", async () => {
    const client = fixture();
    const deps = { getEnv: env, createClient: () => client };
    expect(
      (await handleMemoryRequest(
        request({ action: "list", before: subject }),
        deps,
      )).status,
    ).toBe(200);
    expect(client.rpc).toHaveBeenCalledWith("memory_list", {
      p_subject_id: subject,
      p_before: subject,
    });
    expect(
      (await handleMemoryRequest(
        request({ action: "list", before: "2026-10-10" }),
        deps,
      )).status,
    ).toBe(400);
  });
  it("returns a storage failure instead of claiming a successful save", async () => {
    const client = fixture();
    client.rpc.mockImplementation(async (name) =>
      name === "get_access_grant"
        ? {
          data: {
            subject_id: subject,
            enabled: true,
            allowed_features: ["chat", "memory"],
          },
          error: null,
        }
        : { data: null, error: { message: "failed" } } as never
    );
    expect(
      (await handleMemoryRequest(
        request({ action: "remember", text: "I like short answers." }),
        {
          getEnv: env,
          createClient: () => client,
        },
      )).status,
    ).toBe(503);
  });
});

describe("atomic memory corrections", () => {
  const id = "22222222-2222-4222-8222-222222222222";
  const text = "My   editor is Vim";
  const saved = {
    id: "33333333-3333-4333-8333-333333333333",
    text,
    state: "active",
    kind: "fact",
    basis: "manual",
    expires_at: null,
    sources: [],
  };
  const unavailable = { error: "memory_storage_unavailable" };

  async function correct(reply: MemoryRpcClient["rpc"], draft = text) {
    const client = fixture();
    const grant = client.rpc.getMockImplementation()!;
    client.rpc.mockImplementation(async (name, params) =>
      name === "get_access_grant" ? grant(name, params) : reply(name, params)
    );
    const response = await handleMemoryRequest(request({ action: "correct", id, text: draft }), {
      getEnv: env,
      createClient: () => client,
    });
    // No read-then-write race, local fingerprint guesses or retry through
    // the older upsert RPC when the new migration is unavailable.
    expect(client.rpc.mock.calls.map(([name]) => name)).toEqual(["get_access_grant", "memory_correct"]);
    expect(client.rpc).toHaveBeenCalledWith("memory_correct", {
      p_subject_id: subject, p_item_id: id, p_text: draft.trim(),
    });
    return { status: response.status, body: await response.json() };
  }

  it.each([
    "  My   editor is Vim  ", "My city is İZMIR", "My CODE is ΟΣ",
    "My home is\u00a0BLUE", "My distance is 8\u202fKM", "My city is Évora",
  ])("leaves database comparison authoritative for %s", async (draft) => {
    const data = { ...saved, text: draft.trim() };
    const result = await correct(async () => ({ data, error: null }), draft);
    expect(result).toEqual({ status: 200, body: data });
  });

  it("maps stale sources and destination collisions to one private conflict", async () => {
    const error = { code: "PT409", message: "memory_conflict", details: "private diagnostic" };
    const result = await correct(async () => ({ data: null, error }));
    expect(result).toEqual({ status: 409, body: { error: "memory_conflict" } });
  });

  it.each([
    { code: "PT409", message: "unrelated conflict" },
    { code: "23505", message: "memory_conflict" },
    { code: "PGRST202", message: "RPC not found" },
    { code: "42501", message: "permission denied" },
  ])("keeps other storage errors private without fallback ($code)", async (error) => {
    const result = await correct(async () => ({ data: saved, error }));
    expect(result).toEqual({ status: 503, body: unavailable });
  });

  it("never retries on an interrupted response", async () => {
    const result = await correct(async () => { throw new Error("private transport failure"); });
    expect(result).toEqual({ status: 503, body: unavailable });
  });

  it.each([
    [null], [[]], [{}], [{ ...saved, id }], [{ ...saved, id: "invalid" }],
    [{ ...saved, state: "superseded" }], [{ ...saved, text: "old value" }],
    [{ ...saved, basis: "legacy" }], [{ ...saved, kind: "summary" }],
    [{ ...saved, sources: null }], [{ ...saved, expires_at: "2000-01-01T00:00:00Z" }],
  ])("rejects an unconfirmed replacement %#", async (data) => {
    const result = await correct(async () => ({ data, error: null }));
    expect(result).toEqual({ status: 503, body: unavailable });
  });

  it("rejects caller-supplied ownership before any correction", async () => {
    const client = fixture();
    const response = await handleMemoryRequest(
      request({ action: "correct", id, text, p_subject_id: id }),
      { getEnv: env, createClient: () => client },
    );
    expect(response.status).toBe(400);
    expect(client.rpc.mock.calls.map(([name]) => name)).toEqual(["get_access_grant"]);
  });
});
