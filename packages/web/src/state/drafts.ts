// Unsent text per conversation: the composer keeps it here, the sidebar shows it on the chat's row ("Draft: …").
// Kept in localStorage too: a draft is there after the page reloads (the phone app reloads its chat page when it signs
// it in again), after the app quits or updates, and in the chat's own window. Other windows of the same browser hear a
// change (the `storage` event) and show it on the chat's row. Signing out forgets them (forgetDrafts).

import { createStore } from "../lib/store";

const KEY = "ob.drafts";

function parse(raw: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    for (const [id, text] of Object.entries(JSON.parse(raw ?? "{}") as Record<string, unknown>)) {
      if (typeof text === "string" && text) out[id] = text;
    }
  } catch {
    /* not ours */
  }
  return out;
}

/** What a storage holds, nothing when the page has none (private mode, a test). */
function stored(storage: () => Storage): Record<string, string> {
  try {
    return parse(storage().getItem(KEY));
  } catch {
    return {};
  }
}

function read(): Record<string, string> {
  // Before 0.4.11 drafts lived for the tab only: one typed just before the update is not lost.
  return { ...stored(() => localStorage), ...stored(() => sessionStorage) };
}

export const drafts = createStore<Record<string, string>>(read());

export function draftOf(conversationId: string): string {
  return drafts.get()[conversationId] ?? "";
}

export function keepDraft(conversationId: string, text: string): void {
  if (draftOf(conversationId) === text) return;
  drafts.set((all) => {
    const next = { ...all };
    if (text) next[conversationId] = text;
    else delete next[conversationId];
    return next;
  });
  save();
}

function save(): void {
  try {
    const all = drafts.get();
    if (Object.keys(all).length) localStorage.setItem(KEY, JSON.stringify(all));
    else localStorage.removeItem(KEY);
    sessionStorage.removeItem(KEY);
  } catch {
    /* private mode or full: in memory only */
  }
}

/** Signing out: nothing typed stays on this computer. */
export function forgetDrafts(): void {
  drafts.set({});
  save();
}

// Another window typed (or sent) in a chat: its row here follows.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key === KEY || e.key === null) drafts.set(parse(e.newValue));
  });
}

/** A draft as one short line for a row of the sidebar; "" when it is only spaces. */
export function draftLine(text: string | undefined, max = 80): string {
  const line = (text ?? "").replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max)}…` : line;
}
