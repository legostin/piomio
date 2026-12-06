// Unsent text per conversation: the composer keeps it here, the sidebar shows it on the chat's row ("Draft: …").
// Kept in sessionStorage too, so it survives the page reloading in the same tab (the phone app reloads its chat page
// when it signs it in again, e.g. after the hub restarted).

import { createStore } from "../lib/store";

const KEY = "ob.drafts";

function read(): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    for (const [id, text] of Object.entries(JSON.parse(sessionStorage.getItem(KEY) ?? "{}") as Record<string, unknown>)) {
      if (typeof text === "string" && text) out[id] = text;
    }
  } catch {
    /* no storage: drafts last until reload */
  }
  return out;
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
  try {
    sessionStorage.setItem(KEY, JSON.stringify(drafts.get()));
  } catch {
    /* private mode or full: in memory only */
  }
}

/** A draft as one short line for a row of the sidebar; "" when it is only spaces. */
export function draftLine(text: string | undefined, max = 80): string {
  const line = (text ?? "").replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max)}…` : line;
}
