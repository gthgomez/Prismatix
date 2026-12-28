import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MemorySettings } from "./MemorySettings";
import { memoryRequest } from "../services/memory";
vi.mock("../services/memory", () => ({ memoryRequest: vi.fn() }));
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => {
  vi.mocked(memoryRequest).mockReset();
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(() => { vi.restoreAllMocks(); });
it("moves focus to the correction editor and clears stale search after refresh", async () => {
  vi.mocked(memoryRequest).mockImplementation(async (action) => action === "list" || action === "search_memory"
    ? [{ id: "item", text: "Synthetic preference", kind: "preference", basis: "manual", sources: [] }]
    : { entitled: true, enabled: true, setting_enabled: true, forget_on_chat_delete: true, count: 1, last_saved_at: null, jobs: [] });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<MemorySettings onClose={vi.fn()} onOpenConversation={vi.fn()} />));
  const search = container.querySelector<HTMLInputElement>("input:not([type=checkbox])")!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => { setter.call(search, "synthetic"); search.dispatchEvent(new Event("input", { bubbles: true })); });
  await act(async () => container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  const button = (label: string) => Array.from(container.querySelectorAll("button")).find(b => b.textContent === label)!;
  act(() => button("Correct").click());
  expect(document.activeElement).toBe(container.querySelector("textarea"));
  expect(container.querySelector("textarea")?.value).toBe("Synthetic preference");
  await act(async () => container.querySelectorAll("form")[1]!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(search.value).toBe("");
  act(() => root.unmount());
  container.remove();
});
it("explains the initial empty catalog separately from an empty search", async () => {
  vi.mocked(memoryRequest).mockImplementation(async (action) => action === "list" ? [] :
    { entitled: true, enabled: true, setting_enabled: true, forget_on_chat_delete: true, count: 0, last_saved_at: null, jobs: [] });
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(<MemorySettings onClose={vi.fn()} onOpenConversation={vi.fn()} />));
  expect(container.textContent).toContain("No saved memories yet");
  act(() => root.unmount());
});
it("loads records, pauses memory, and opens an owned source chat", async () => {
  vi.mocked(memoryRequest).mockImplementation(async (action) =>
    action === "list"
      ? [
        {
          id: "item",
          text: "I prefer concise replies",
          kind: "preference",
          basis: "user_statement",
          sources: [{ conversation_id: "chat" }],
        },
      ]
      : {
        entitled: true,
        enabled: true,
        setting_enabled: true,
        forget_on_chat_delete: true,
        count: 1,
        last_saved_at: null,
        jobs: [],
      }
  );
  const container = document.createElement("div");
  const root = createRoot(container);
  const open = vi.fn();
  const close = vi.fn();
  await act(async () =>
    root.render(<MemorySettings onClose={close} onOpenConversation={open} />)
  );
  expect(container.textContent).toContain("I prefer concise replies");
  const source = Array.from(container.querySelectorAll("button")).find((b) =>
    b.textContent === "Open source chat"
  )!;
  act(() => source.click());
  expect(open).toHaveBeenCalledWith("chat");
  expect(close).toHaveBeenCalled();
  const checkbox = container.querySelector<HTMLInputElement>(
    "input[type=checkbox]",
  )!;
  await act(async () => checkbox.click());
  expect(memoryRequest).toHaveBeenCalledWith("settings", { enabled: false });
  act(() => root.unmount());
});
it("refreshes after forgetting and preserves visible evidence on failed saves", async () => {
  let forgotten = false;
  vi.mocked(memoryRequest).mockImplementation(async (action) => {
    if (action === "forget") {
      forgotten = true;
      return {};
    }
    if (action === "retry") {
      throw new Error("Memory could not be updated. Please try again.");
    }
    if (action === "list") {
      return forgotten ? [] : [{
        id: "item",
        text: "Synthetic preference",
        kind: "fact",
        basis: "legacy",
        sources: [],
      }];
    }
    return {
      entitled: true,
      enabled: true,
      setting_enabled: true,
      forget_on_chat_delete: true,
      count: forgotten ? 0 : 1,
      last_saved_at: null,
      jobs: [{ id: "job", state: "failed" }],
    };
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <MemorySettings onClose={vi.fn()} onOpenConversation={vi.fn()} />,
    )
  );
  const button = (label: string) =>
    Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent === label
    )!;
  await act(async () => button("Retry unfinished memory").click());
  expect(container.querySelector("[role=alert]")?.textContent).toContain(
    "could not be updated",
  );
  expect(container.textContent).toContain("Synthetic preference");
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  await act(async () => button("Forget").click());
  expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/future recall/));
  expect(memoryRequest).not.toHaveBeenCalledWith("forget", expect.anything());
  expect(container.textContent).toContain("Synthetic preference");
  confirm.mockReturnValue(true);
  await act(async () => button("Forget").click());
  expect(memoryRequest).toHaveBeenCalledWith("forget", { id: "item" });
  expect(container.textContent).not.toContain("Synthetic preference");
  act(() => root.unmount());
});

it("flags divergent values for the same detail without claiming unrelated facts conflict", async () => {
  const items = ["My timezone is UTC.", "My timezone is CET.", "My city is Rome."].map((text, id) =>
    ({ id: String(id), text, kind: "fact", basis: "manual", sources: [] }));
  vi.mocked(memoryRequest).mockImplementation(async action => action === "list" ? items :
    { entitled: true, enabled: true, setting_enabled: true, forget_on_chat_delete: false, count: 3, jobs: [] });
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(<MemorySettings onClose={vi.fn()} onOpenConversation={vi.fn()} />));
  expect(container.querySelector("dialog")?.open).toBe(true);
  expect(container.textContent).toMatch(/charges.*account spending/);
  const marked = Array.from(container.querySelectorAll("li")).filter(li => li.textContent?.includes("Possible conflict"));
  expect(marked.map(li => li.querySelector("p")?.textContent)).toEqual(items.slice(0, 2).map(item => item.text));
  expect(memoryRequest).toHaveBeenCalledTimes(2);
  act(() => root.unmount());
});

it("preserves the correction and does not submit known case, space or duplicate conflicts", async () => {
  const texts = ["My editor is vim", "My editor is Emacs"];
  vi.mocked(memoryRequest).mockImplementation(async (action) =>
    action === "list" ? texts.map((text, id) => ({
      id: String(id), text, kind: "fact", basis: "manual", sources: [],
    })) : { entitled: true, enabled: true, setting_enabled: true, forget_on_chat_delete: true, count: 2, jobs: [] }
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<MemorySettings onClose={vi.fn()} onOpenConversation={vi.fn()} />));
    const button = (label: string) => Array.from(container.querySelectorAll("button")).find(b => b.textContent === label)!;
    act(() => button("Correct").click());
    const editor = container.querySelector("textarea")!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    for (const text of ["My editor is Vim", "My  editor is vim", "My editor is Emacs", "My editor is emacs"]) {
      act(() => { setter.call(editor, text); editor.dispatchEvent(new Event("input", { bubbles: true })); });
      await act(async () => button("Save correction").click());
      expect(editor.value).toBe(text);
      expect(container.querySelector("[role=alert]")?.textContent).toMatch(/spacing|already saved/);
      expect(memoryRequest).not.toHaveBeenCalledWith("correct", expect.anything());
    }
    act(() => { setter.call(editor, "My current editor is Vim"); editor.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => button("Save correction").click());
    expect(memoryRequest).toHaveBeenCalledWith("correct", { id: "0", text: "My current editor is Vim" });
    expect(container.querySelector("[role=alert]")).toBeNull();
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

it.each(["My editor is Évora", "My editor is\u00a0évora"])("defers locale-sensitive edits to storage for %s", async (draft) => {
  const texts = ["My editor is évora", "My editor is Emacs"];
  vi.mocked(memoryRequest).mockImplementation(async (action) =>
    action === "list" ? texts.map((text, id) => ({
      id: String(id), text, kind: "fact", basis: "manual", sources: [],
    })) : { entitled: true, enabled: true, setting_enabled: true, forget_on_chat_delete: true, count: 2, jobs: [] }
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<MemorySettings onClose={vi.fn()} onOpenConversation={vi.fn()} />));
    const button = (label: string) => Array.from(container.querySelectorAll("button")).find(b => b.textContent === label)!;
    act(() => button("Correct").click());
    const editor = container.querySelector("textarea")!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    act(() => { setter.call(editor, draft); editor.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => button("Save correction").click());
    expect(memoryRequest).toHaveBeenCalledWith("correct", { id: "0", text: draft });
    expect(container.querySelector("[role=alert]")).toBeNull();
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});
