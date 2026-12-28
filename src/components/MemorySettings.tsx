import React, { useEffect, useRef, useState } from "react";
import {
  type MemoryRecord,
  memoryRequest,
  type MemoryStatus,
} from "../services/memory";
import "./MemorySettings.css";

// Only short-circuit unambiguous local duplicates. The database determines
// case and whitespace equivalence for locale-sensitive corrections.
function sameWording(left: string, right: string) {
  if (left === right) return true;
  if (/[^\p{ASCII}]/u.test(left + right)) return false;
  const key = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
  return key(left) === key(right);
}

// A narrow hint for explicit single-value statements. Never merge or erase
// memories based on a text match, and never suggest we checked unloaded pages.
function possibleConflicts(items: MemoryRecord[]): Set<string> {
  const groups = new Map<string, Map<string, string[]>>();
  for (const item of items) {
    const statement = item.text.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
    const parts = /^(?:my (.{1,80}?) is |([^:]{1,80}): )(.+?)[.!]?$/u.exec(statement);
    if (!parts) continue;
    const key = parts[1] ?? parts[2]!;
    const value = parts[3]!;
    const values = groups.get(key) ?? new Map<string, string[]>();
    const ids = values.get(value) ?? [];
    ids.push(item.id);
    values.set(value, ids);
    groups.set(key, values);
  }
  const conflicts = new Set<string>();
  for (const values of groups.values()) {
    if (values.size > 1) {
      for (const ids of values.values()) for (const id of ids) conflicts.add(id);
    }
  }
  return conflicts;
}

export function MemorySettings({ onClose, onOpenConversation }: {
  onClose: () => void;
  onOpenConversation: (id: string) => void;
}) {
  const [status, setStatus] = useState<MemoryStatus | null>(null);
  const [items, setItems] = useState<MemoryRecord[]>([]);
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState("");
  // Keep the starting value even when a search takes the record off screen.
  const [editing, setEditing] = useState<{ id: string; initial: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<{ message: string; byEditor: boolean } | null>(null);
  const [more, setMore] = useState(false);
  const [searched, setSearched] = useState(false);
  const conflicts = React.useMemo(() => possibleConflicts(items), [items]);
  const panel = useRef<HTMLDialogElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const feedback = useRef<HTMLParagraphElement>(null);
  const alive = useRef(true);
  const dirty = draft !== (editing?.initial ?? "");
  const canSave = !busy && status?.enabled && draft.trim().length >= 3;
  const clearEditor = () => {
    setEditing(null);
    setDraft("");
    setError(previous => previous?.byEditor ? null : previous);
  };
  const canDiscard = () => {
    if (saving) return false;
    if (!dirty || window.confirm("Discard your unsaved memory changes?")) return true;
    editor.current?.focus();
    return false;
  };
  const requestClose = () => {
    if (canDiscard()) onClose();
  };
  const refresh = async () => {
    if (!alive.current) return;
    const nextStatus = await memoryRequest<MemoryStatus>("status");
    if (!alive.current) return;
    const nextItems = await memoryRequest<MemoryRecord[]>("list");
    if (!alive.current) return;
    setStatus(nextStatus);
    setItems(nextItems);
    setMore(nextItems.length === 50);
    setQuery("");
    setSearched(false);
  };
  const refreshAfterChange = async () => {
    try {
      await refresh();
    } catch {
      if (!alive.current) return;
      // A failed read must not invite a second, already confirmed write.
      setStatus(null);
      setItems([]);
      setMore(false);
      setError({ message: "Change saved. Could not reload your memories. Choose Show all to refresh.", byEditor: false });
    }
  };
  const run = async (fn: () => Promise<void>, byEditor = false) => {
    if (!alive.current) return;
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      if (alive.current) {
        setError({ message: e instanceof Error ? e.message : "Memory is unavailable.", byEditor });
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  useEffect(() => {
    alive.current = true;
    void run(refresh);
    const previous = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const dialog = panel.current;
    dialog?.showModal();
    dialog?.focus();
    return () => {
      alive.current = false;
      dialog?.close();
      if (previous?.isConnected) previous.focus();
    };
    // Load once per dialog; actions explicitly refresh the server state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (editing) editor.current?.focus();
  }, [editing]);
  useEffect(() => {
    if (!error) return;
    if (error.byEditor && (document.activeElement === document.body || document.activeElement === panel.current)) {
      editor.current?.focus({ preventScroll: true });
    }
    feedback.current?.scrollIntoView?.({ block: "nearest" });
  }, [error]);
  const change = (action: string, args: Record<string, unknown> = {}) =>
    run(async () => {
      await memoryRequest(action, args);
      await refreshAfterChange();
    });
  const notice = error && (
    <p id="memory-request-error" className="provider-settings-error" role="alert" ref={feedback}>
      {error.message}
    </p>
  );
  return (
      <dialog
        className="provider-settings memory-settings"
        ref={panel}
        tabIndex={-1}
        aria-modal="true"
        aria-labelledby="memory-heading"
        onCancel={(e) => {
          e.preventDefault();
          requestClose();
        }}
        onClick={(e) => {
          if (e.target !== e.currentTarget) return;
          const rect = e.currentTarget.getBoundingClientRect();
          if (e.clientX < rect.left || e.clientX > rect.right ||
              e.clientY < rect.top || e.clientY > rect.bottom) requestClose();
        }}
        onKeyDown={(e) => {
          if (e.key === "Tab") {
            const nodes = Array.from(
              panel.current!.querySelectorAll<HTMLElement>(
                "button:not(:disabled), input:not(:disabled), textarea:not(:disabled)",
              ),
            );
            const first = nodes[0];
            const last = nodes[nodes.length - 1];
            if (
              e.shiftKey &&
              (document.activeElement === first ||
                document.activeElement === panel.current)
            ) {
              e.preventDefault();
              last?.focus();
            } else if (!e.shiftKey && document.activeElement === last) {
              e.preventDefault();
              first?.focus();
            }
          }
        }}
      >
        <header className="provider-settings-header">
          <h2 id="memory-heading">Memory</h2>
          <button className="provider-settings-close" disabled={saving} onClick={requestClose} aria-label="Close memory">Close</button>
        </header>
        <p className="provider-settings-intro">
          Saved information can be recalled across your chats and models.
          Review memories for accuracy before relying on them.
        </p>
        <p className="memory-cost-note">
          Automatic processing and retries can incur model charges. Settled
          memory costs count toward account spending, separately from the last
          chat response. Recalled text also uses prompt tokens. When memory is
          enabled, a recall request on a supported route can use up to three
          model calls within the per-turn spending limit.
        </p>
        {!error?.byEditor && notice}
        {busy && <p role="status">{saving ? "Saving memory…" : "Updating memory…"}</p>}
        {status && (
          <>
            <label className="memory-preference">
              <input
                type="checkbox"
                className="provider-switch"
                role="switch"
                checked={status.setting_enabled}
                disabled={busy || !status.entitled}
                onChange={(e) =>
                  void change("settings", { enabled: e.target.checked })}
              />Enable saving and recall
            </label>
            {!status.entitled && (
              <p>Memory access has not been enabled for your account.</p>
            )}
            {!status.enabled && status.entitled && (
              <p>Memory is paused. Your saved records remain available here.</p>
            )}
            <label className="memory-preference">
              <input
                type="checkbox"
                className="provider-switch"
                role="switch"
                checked={status.forget_on_chat_delete}
                disabled={busy}
                onChange={(e) =>
                  void change("settings", {
                    forgetOnChatDelete: e.target.checked,
                  })}
              />Forget derived memories when their last source chat is deleted
            </label>
            <p>
              {status.count} saved records{status.last_saved_at
                ? ` · Last updated ${
                  new Date(status.last_saved_at).toLocaleString()
                }`
                : ""}
            </p>
            {status.jobs.length > 0 && (
              <section aria-label="Memory processing">
                <p>
                  Processing:{" "}
                  {status.jobs.map((j) => j.state).join(", ")}. New turns also
                  resume unfinished work.
                </p>
                <button
                  disabled={busy || !status.enabled}
                  onClick={() => void change("retry")}
                >
                  Retry unfinished memory
                </button>
              </section>
            )}
          </>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              if (!query.trim()) {
                await refresh();
                return;
              }
              const found = await memoryRequest<MemoryRecord[]>(
                "search_memory",
                { query: query.trim(), limit: 8 },
              );
              if (alive.current) {
                setItems(found);
                setMore(false);
                setSearched(true);
              }
            });
          }}
        >
          <label>
            Search memories<input
              value={query}
              maxLength={512}
              disabled={busy}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <button className="settings-primary" disabled={busy}>Search</button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setQuery("");
              void run(refresh);
            }}
          >
            Show all
          </button>
        </form>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!canSave) return;
            const text = draft.trim();
            if (editing && text === editing.initial) {
              clearEditor();
              void run(refresh);
              return;
            }
            if (editing && sameWording(text, editing.initial)) {
              setError({
                byEditor: true,
                message: "Memory cannot save a change to capitalization or spacing alone. Change the wording or cancel the correction.",
              });
              return;
            }
            if (items.some(item => item.id !== editing?.id && sameWording(text, item.text))) {
              setError({
                byEditor: true,
                message: "This wording is already saved in another memory. No records changed. Review the existing memory or change the wording.",
              });
              return;
            }
            void run(async () => {
              setSaving(true);
              try {
                await memoryRequest(editing ? "correct" : "remember", {
                  ...(editing ? { id: editing.id } : {}),
                  text,
                });
              } finally {
                if (alive.current) setSaving(false);
              }
              if (!alive.current) return;
              clearEditor();
              await refreshAfterChange();
            }, true);
          }}
        >
          <label>
            {editing ? "Correct memory" : "Remember something"}
            <textarea
              ref={editor}
              aria-describedby={error?.byEditor ? "memory-request-error" : undefined}
              value={draft}
              maxLength={500}
              disabled={busy || !status?.enabled}
              onChange={(e) => {
                setDraft(e.target.value);
                setError(previous => previous?.byEditor ? null : previous);
              }}
            />
          </label>
          {error?.byEditor && notice}
          <button className="settings-primary" disabled={!canSave}>
            {editing ? "Save correction" : "Remember"}
          </button>
          {editing && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (!canDiscard()) return;
                clearEditor();
                editor.current?.focus();
              }}
            >
              Cancel correction
            </button>
          )}
        </form>
        {conflicts.size > 0 && (
          <p role="status">
            Some visible memories give different values for the same detail.
            Correct or forget outdated entries.
          </p>
        )}
        <ul>
          {items.map((item) => (
            <li key={item.id}>
              <p>{item.text}</p>
              {conflicts.has(item.id) && <strong className="memory-conflict">Possible conflict</strong>}
              <small>
                {item.basis === "legacy"
                  ? "Legacy summary · unverified"
                  : item.basis === "manual"
                  ? "Saved by you"
                  : "From your message"}
              </small>
              <div>
                {Array.from(
                  new Set(
                    item.sources.map((s) => s.conversation_id).filter((
                      id,
                    ): id is string => Boolean(id)),
                  ),
                ).map((id) => (
                  <button
                    key={id}
                    disabled={saving}
                    onClick={() => {
                      if (!canDiscard()) return;
                      onOpenConversation(id);
                      onClose();
                    }}
                  >
                    Open source chat
                  </button>
                ))}
                <button
                  disabled={busy || !status?.enabled}
                  onClick={() => {
                    if (editing?.id === item.id) {
                      editor.current?.focus();
                      return;
                    }
                    if (!canDiscard()) return;
                    const initial = item.text.length <= 500 ? item.text : "";
                    setError(previous => previous?.byEditor ? null : previous);
                    setEditing({ id: item.id, initial });
                    setDraft(initial);
                  }}
                >
                  Correct
                </button>
                <button
                  className="settings-danger"
                  disabled={busy}
                  onClick={() => {
                    const isCurrent = editing?.id === item.id;
                    const question = isCurrent && dirty
                      ? "Forget this memory and discard your unsaved correction?"
                      : "Forget this memory?";
                    if (!window.confirm(question + " This removes it from future recall. The source chat stays in your history.")) {
                      if (isCurrent && dirty) editor.current?.focus();
                      return;
                    }
                    void run(async () => {
                      await memoryRequest("forget", { id: item.id });
                      if (!alive.current) return;
                      if (isCurrent) clearEditor();
                      await refreshAfterChange();
                    });
                  }}
                >
                  Forget
                </button>
              </div>
            </li>
          ))}
        </ul>
        {!busy && !error && items.length === 0 && (
          <p>{searched ? "No matching memories." : "No saved memories yet."}</p>
        )}
        {more && (
          <button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const last = items[items.length - 1];
                if (!last) return;
                const page = await memoryRequest<MemoryRecord[]>("list", {
                  before: last.id,
                });
                if (alive.current) {
                  setItems((previous) => [...previous, ...page]);
                  setMore(page.length === 50);
                }
              })}
          >
            Load more memories
          </button>
        )}
      </dialog>
  );
}
