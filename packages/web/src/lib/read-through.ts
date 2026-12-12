// How far down a chat the person has read: the newest message that was whole on screen (its end at or above the
// view's end). The read mark follows it, so a chat opened with thirty new messages and left after three still counts
// twenty-seven. It only moves forward, and lives as long as the page.

export interface SeenRow {
  /** The message's createdAt. */
  at: string;
  /** Where its end stands, from the view's top. */
  bottom: number;
  /** Still being written: not read until it is finished. */
  streaming?: boolean;
}

/** A message's end this close under the view's end still counts as seen (borders, rounding). */
const SLACK = 8;

/**
 * The createdAt of the newest finished message whose end is in view or above it (`rows` in the order shown, `height`
 * the view's). Undefined when none is.
 */
export function seenThrough(rows: readonly SeenRow[], height: number): string | undefined {
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (!r.streaming && r.bottom <= height + SLACK) return r.at;
  }
  return undefined;
}

/** How many of `rows` (the messages the hub counts as unread while new) came after `at`. */
export function leftAfter(rows: ReadonlyArray<{ at: string; counted: boolean }>, at: string): number {
  return rows.reduce((n, r) => (r.counted && r.at > at ? n + 1 : n), 0);
}

type Listener = () => void;
const through = new Map<string, string>();
const listeners = new Set<Listener>();

/** The person has seen the chat down to the message created at `at`. Earlier than what is known changes nothing. */
export function sawThrough(conversationId: string, at: string | undefined): void {
  if (!at || (through.get(conversationId) ?? "") >= at) return;
  through.set(conversationId, at);
  for (const l of [...listeners]) l();
}

export function readThrough(conversationId: string | undefined): string | undefined {
  return conversationId ? through.get(conversationId) : undefined;
}

export function onReadThrough(l: Listener): () => void {
  listeners.add(l);
  return () => void listeners.delete(l);
}

/** Signing out, and tests. */
export function forgetReadThrough(): void {
  through.clear();
}
