// An agent that starts the same work again and again (2026-12-12: "Deploy the sessions fix", seven times in 45 minutes,
// each attempt stopped by something in its surroundings: commands off on a computer, a folder not allowed, the hub's
// tools missing) burns time and the person's trust, and on a live server it is a risk. After two attempts, another one
// starts only once the person has written since the last ended: the agent says what is in the way and the person decides.

import type { Db } from "./db.ts";

/** Attempts at the same work an agent may start before the next one needs the person's word. */
export const ATTEMPTS_ON_ITS_OWN = 2;
/** How far back attempts count: older ones are another day's work. */
const WINDOW_MS = 6 * 3600_000;

/** Words that number or label an attempt rather than say what the work is. */
const ATTEMPT_WORDS = new Set([
  "attempt", "retry", "again", "final", "second", "third", "fourth", "fifth", "try", "once", "more",
  "попытка", "попытки", "снова", "ещё", "еще", "раз", "повтор", "финал", "вторая", "третья", "четвёртая", "четвертая", "пятая", "новая",
]);

/** A title's words that say what the work is: no parentheses, numbers, punctuation or attempt labels. */
export function workWords(title: string): Set<string> {
  const plain = title
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/[«»"'“”„:;,!?—–\-]/g, " ")
    .split(/\s+/)
    .map((w) => w.replace(/^[.]+|[.]+$/g, ""))
    .filter((w) => w && !/^\d+(?:-?[a-zа-я]{0,3})?$/.test(w) && !ATTEMPT_WORDS.has(w));
  return new Set(plain);
}

/** Two titles name the same work: the same words, or nearly (a word or two changed). */
export function sameWork(a: string, b: string): boolean {
  const x = workWords(a);
  const y = workWords(b);
  if (!x.size || !y.size) return false;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / (x.size + y.size - both) >= 0.7;
}

export interface Attempt {
  id: string;
  title: string;
  status: string;
  result?: string;
}

const ENDED = new Set(["done", "failed", "cancelled"]);

/**
 * The attempts at this work an agent started from a conversation within the window, when there are already
 * ATTEMPTS_ON_ITS_OWN and the person has not written there since the last of them ended (or it still runs): the next
 * one waits for the person. Undefined when it may start.
 */
export function repeatedWork(db: Db, o: { conversationId: string; agentId: string; title: string; now?: number }): Attempt[] | undefined {
  const now = o.now ?? Date.now();
  const rows = db
    .prepare("select id, title, status, result, updated_at from tasks where parent_conversation_id = ? and agent_id = ? and created_by = 'agent' and created_at > ? and created_at <= ? order by created_at")
    .all(o.conversationId, o.agentId, new Date(now - WINDOW_MS).toISOString(), new Date(now).toISOString()) as Array<{ id: string; title: string; status: string; result: string | null; updated_at: string }>;
  const same = rows.filter((r) => sameWork(r.title, o.title));
  if (same.length < ATTEMPTS_ON_ITS_OWN) return undefined;
  const last = same.at(-1)!;
  // The person saw how the last one ended and wrote since: their word (a new plan, "try again") lets it start.
  const spoke = (db.prepare("select max(created_at) as at from messages where conversation_id = ? and role = 'user' and created_at <= ?").get(o.conversationId, new Date(now).toISOString()) as { at: string | null } | undefined)?.at;
  if (ENDED.has(last.status) && spoke && spoke > last.updated_at) return undefined;
  return same.map((r) => ({ id: r.id, title: r.title, status: r.status, ...(r.result ? { result: r.result } : {}) }));
}

/** What task_delegate answers instead of a third attempt (English: for the model). */
export function repeatedText(attempts: Attempt[]): string {
  const lines = attempts.map((a) => `- ${a.id} “${a.title}”: ${a.status}${a.result ? ` — ${a.result.replace(/\s+/g, " ").slice(0, 160)}` : ""}`);
  return (
    `Not started: this work was already started ${attempts.length} times, and the user has not written since the last attempt ended (or it still runs). Starting it again the same way will not get past what stopped it.\n${lines.join("\n")}\n` +
    "Tell the user in a few lines what is in the way (a computer's commands off, a folder not allowed, no network or key there, a tool missing) and what would get past it; " +
    "ask for access with hub_access when that is what is missing. Start it again once the user answers."
  );
}
