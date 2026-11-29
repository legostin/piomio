// The state a trigger keeps about one thread (a conversation its signals belong to: a chat): the question waiting for
// the person, the research running on it, and a short history of what was decided, kept 7 days. It sits in the
// trigger's own state, which replicates: so it holds ids, times and the quick model's summaries, never the messages.

import { clockTime } from "../clock.ts";

export const threadKey = (thread: string) => `__thread:${thread}`;
/** A thread of no conversation: a signal on its own. */
export const isLoneThread = (thread: string) => thread.startsWith("signal:");
/** The trigger's questions not settled yet: ask id → thread. */
export const ASKS_KEY = "__asks";
/** Questions settled lately: ask id → how it went (a second tap answers with it), the newest 200. */
export const ASKS_DONE_KEY = "__asks_done";
export const ASKS_DONE_MAX = 200;
/** When the trigger's question messages went out, the last hour's (ISO). */
export const ASKS_SENT_KEY = "__asks_sent";

export const THREAD_PREFIX = "__thread:";
/** How long the person's last reply in a thread is worth keeping when nothing else is. */
export const PERSON_MS = 24 * 3600_000;
export const HISTORY_MAX = 10;
export const HISTORY_MS = 7 * 24 * 3600_000;

export interface ThreadEntry {
  at: string;
  what: "asked" | "researched" | "dismissed" | "answered" | "noted" | "dropped";
  summary?: string;
}

export interface PendingAsk {
  id: string;
  status: "waiting" | "sent";
  createdAt: string;
  sendAt: string;
  summary: string;
  title: string;
  /** No quick model summed it up: its summary is what came in, as it came. */
  plain?: boolean;
  signals: Array<{ id: string; type: string }>;
  messageId?: string;
  notificationId?: string;
}

export interface ThreadState {
  thread: string;
  /** The signal type its signals come as (its source). */
  type: string;
  title?: string;
  ask?: PendingAsk;
  /** The research task started on it. */
  taskId?: string;
  history: ThreadEntry[];
  /** When the person last wrote in it. */
  personAt?: string;
}

/** The history within its bounds: the newest 10, none older than 7 days. */
export function pruned(history: ThreadEntry[], now: number): ThreadEntry[] {
  return history.filter((h) => now - Date.parse(h.at) <= HISTORY_MS).slice(-HISTORY_MAX);
}

const WHAT: Record<ThreadEntry["what"], string> = {
  asked: "the person was asked about it",
  researched: "the person asked for research on it",
  dismissed: "the person said it needs nothing",
  answered: "the person answered there themselves",
  noted: "kept as a note",
  dropped: "judged not worth anything",
};

/** The thread as the quick model reads it: English lines, oldest first. */
export function threadLines(s: ThreadState, now: Date, tz: string): string[] {
  const at = (iso: string) => clockTime(iso, tz);
  const lines = pruned(s.history, now.getTime()).map((h) => `- ${at(h.at)}: ${WHAT[h.what]}${h.summary ? ` (${h.summary})` : ""}`);
  if (s.ask) lines.push(`- A question about this conversation is waiting for the person: ${s.ask.summary}`);
  if (s.taskId) lines.push("- Research on this conversation was started");
  if (s.personAt) lines.push(`- The person last wrote here at ${at(s.personAt)}`);
  return lines;
}
