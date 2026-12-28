import { supabase } from "../lib/supabase";
import { CONFIG } from "../config";

export interface MemoryRecord {
  id: string;
  text: string;
  kind: string;
  basis: string;
  sources: { conversation_id?: string | null; message_id?: string | null }[];
}
export interface MemoryStatus {
  entitled: boolean;
  enabled: boolean;
  setting_enabled: boolean;
  forget_on_chat_delete: boolean;
  count: number;
  last_saved_at?: string | null;
  jobs: { id: string; state: string; error_code: string | null }[];
}

const unconfirmed = "Could not confirm the memory request. Check your connection and review saved records before retrying.";
const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const hasText = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const optionalText = (v: unknown) => v == null || hasText(v);

function isRecord(value: unknown): value is MemoryRecord {
  return isObject(value) && hasText(value.id) && hasText(value.text) &&
    hasText(value.kind) && hasText(value.basis) &&
    (value.state === undefined || value.state === "active") &&
    Array.isArray(value.sources) && value.sources.every(source =>
      isObject(source) && optionalText(source.conversation_id) && optionalText(source.message_id)
    );
}

function isStatus(value: unknown): value is MemoryStatus {
  return isObject(value) && typeof value.enabled === "boolean" &&
    typeof value.setting_enabled === "boolean" && typeof value.entitled === "boolean" &&
    typeof value.forget_on_chat_delete === "boolean" &&
    typeof value.count === "number" && Number.isSafeInteger(value.count) && value.count >= 0 &&
    (value.last_saved_at == null ||
      (hasText(value.last_saved_at) && Number.isFinite(Date.parse(value.last_saved_at)))) &&
    Array.isArray(value.jobs) && value.jobs.every(job =>
      isObject(job) && hasText(job.id) && hasText(job.state) && optionalText(job.error_code)
    );
}

// memory_control returns the saved record for writes, a status for preferences
// and a plain acknowledgment only for forget. Corrections can get a new ID.
function confirms(action: string, args: Record<string, unknown>, value: unknown) {
  switch (action) {
    case "status":
    case "retry":
      return isStatus(value);
    case "settings":
      return isStatus(value) &&
        (args.enabled === undefined || args.enabled === value.setting_enabled) &&
        (args.forgetOnChatDelete === undefined || args.forgetOnChatDelete === value.forget_on_chat_delete);
    case "list":
    case "search_memory":
    case "read_memory":
      return Array.isArray(value) && value.every(isRecord) &&
        new Set(value.map(item => item.id)).size === value.length;
    case "correct":
    case "remember":
      return isRecord(value) && value.text === args.text && value.basis === "manual" &&
        (!("expires_at" in value) || value.expires_at === null ||
          (hasText(value.expires_at) && Date.parse(value.expires_at) > Date.now()));
    case "forget":
      return isObject(value) && value.ok === true;
    default:
      return false;
  }
}

export async function memoryRequest<T>(
  action: string,
  args: Record<string, unknown> = {},
  signal?: AbortSignal,
): Promise<T> {
  const { data, error } = await supabase.auth.getSession();
  if (error || !data.session) throw new Error("Sign in to manage memory.");
  if (!CONFIG.MEMORY_ENDPOINT) throw new Error("Memory is unavailable.");
  const response = await fetch(CONFIG.MEMORY_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${data.session.access_token}`,
      ...(CONFIG.SUPABASE_ANON_KEY ? { apikey: CONFIG.SUPABASE_ANON_KEY } : {}),
    },
    body: JSON.stringify({ ...args, action }),
    signal: signal ?? AbortSignal.timeout(15_000),
  }).catch(() => {
    // A connection loss can happen after the write reached the server.
    throw new Error(unconfirmed);
  });
  if (action === "correct" && response.status === 409) {
    throw new Error("Choose Show all to review your memories. If the original is missing, copy your draft, select Cancel correction, then paste it into Remember something. Otherwise, change the wording.");
  }
  if (action === "correct" && response.status >= 500) {
    throw new Error("Memory could not be updated or confirmed. Check your connection and review saved records before retrying.");
  }
  if (!response.ok) {
    throw new Error("Memory could not be updated. Please try again.");
  }
  const result: unknown = await response.json().catch(() => null);
  if (!confirms(action, args, result)) throw new Error(unconfirmed);
  return result as T;
}
