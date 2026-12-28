import { afterEach, describe, expect, it, vi } from "vitest";
import { memoryRequest } from "./memory";

vi.mock("../lib/supabase", () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: { access_token: "local-fixture" } } }) } },
}));
vi.mock("../config", () => ({ CONFIG: { MEMORY_ENDPOINT: "https://memory.invalid" } }));
afterEach(() => vi.unstubAllGlobals());

const fact = {
  id: "40000000-0000-4000-8000-000000000003", text: "Keep mixed Case", state: "active",
  basis: "manual", kind: "fact", sources: [{ message_id: null, conversation_id: null }],
};
const status = {
  entitled: true, enabled: false, setting_enabled: false, forget_on_chat_delete: true,
  count: 1, jobs: [{ id: "job", state: "queued", error_code: null }], last_saved_at: null,
};

function respond(value: unknown) {
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(value)));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

describe("Memory RPC acknowledgments", () => {
  const args = { id: "40000000-0000-4000-8000-000000000001", text: fact.text };
  for (const [action, input, result] of [
    ["remember", { text: fact.text }, fact],
    ["correct", args, fact],
    ["forget", { id: args.id }, { ok: true }],
    ["settings", { enabled: false }, status],
    ["retry", {}, status],
    ["list", {}, [fact]],
    ["search_memory", { query: "Case" }, [fact]],
    ["status", {}, status],
  ] as const) {
    it(`accepts the ${action} response`, async () => {
      const fetch = respond(result);
      await expect(memoryRequest(action, input)).resolves.toEqual(result);
      expect(fetch).toHaveBeenCalledOnce();
    });
  }

  const failures = [
    ["remember", args, { ok: true }],
    ["correct", args, { ...fact, text: "Keep mixed case" }],
    ["correct", args, { ...fact, state: "superseded" }],
    ["correct", args, { ...fact, id: "" }],
    ["correct", args, { ...fact, basis: "legacy" }],
    ["correct", args, { ...fact, expires_at: "2000-01-01T00:00:00Z" }],
    ["forget", { id: args.id }, { ok: false }],
    ["settings", { enabled: true }, status],
    ["settings", { forgetOnChatDelete: false }, status],
    ["retry", {}, { ok: true }],
    ["list", {}, [{ ...fact, text: null }]],
    ["list", {}, [fact, fact]],
    ["search_memory", {}, [{ ...fact, sources: [null] }]],
    ["status", {}, { ...status, jobs: [null] }],
    ["status", {}, { ...status, enabled: "false" }],
    ["list", {}, { error: "private diagnostic" }],
  ] as const;
  it.each(failures)("rejects unconfirmed %s response %# without another write", async (action, input, result) => {
    const fetch = respond(result);
    await expect(memoryRequest(action, input)).rejects.toThrow(/could not confirm/i);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("offers recovery without disclosing or retrying a conflict", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response("private diagnostic", { status: 409 }));
    vi.stubGlobal("fetch", fetch);
    await expect(memoryRequest("correct", args)).rejects.toThrow(
      /^Choose Show all to review your memories\. If the original is missing, copy your draft, select Cancel correction, then paste it into Remember something\. Otherwise, change the wording\.$/,
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("does not encourage a blind retry after a failed correction acknowledgment", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response("private diagnostic", { status: 503 }));
    vi.stubGlobal("fetch", fetch);
    await expect(memoryRequest("correct", args)).rejects.toThrow(/review saved records before retrying/);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps response fragments out of the visible error", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("private diagnostic")));
    await expect(memoryRequest("correct", args)).rejects.toThrow(/^Could not confirm the memory request\./);
  });
});
