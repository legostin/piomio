// "Waiting for you" and message search, the parts that only compute: which item the floating card shows, which rows
// of the sidebar have something waiting, where "next waiting" leads, how a found message's snippet is cut by its marks.

import type { AttentionItem, AttentionPast, SearchHit } from "@piomio/shared";
import { attentionCounts } from "@piomio/shared/types";
import type { MessageKey } from "../i18n";

/**
 * What may come up by itself (the floating card, a system notification): everything but a decision and a quiet row.
 * A decision holds nobody up (the agent went on with its own pick), so it waits in the Inbox and in the count only;
 * a quiet row (an action auto mode stopped, a long wait for a brain) is news that stands in the list.
 */
export function interrupts(item: Pick<AttentionItem, "kind" | "quiet">): boolean {
  return item.kind !== "decision" && !item.quiet;
}

/**
 * How many of the items the person answers: the number on the badges. A long wait for a brain or a computer is shown
 * and not counted (nothing to answer there).
 */
export function waitingCount(items: readonly Pick<AttentionItem, "kind">[]): number {
  return items.filter(attentionCounts).length;
}

/** The items that were not waiting a moment ago. Before the first list (`known` undefined) nothing is new. */
export function arrivals(known: ReadonlySet<string> | undefined, items: readonly AttentionItem[]): AttentionItem[] {
  return known ? items.filter((i) => !known.has(i.id)) : [];
}

export interface DockView {
  /** The items the card walks through, the oldest first. */
  list: AttentionItem[];
  /** The one it shows now. */
  index: number;
}

/**
 * The floating card's items: those that may come up and whose chat (or task page) is not on screen (`hidden`: ids
 * left out besides). One put off with "Later" is not in the hub's list at all.
 * It stays on the item it shows (`current`) while that one waits; when that one goes, on the item that took its
 * place (`was`: where it stood).
 */
export function dockView(items: readonly AttentionItem[], o: { hidden?: ReadonlySet<string>; onScreen: ReadonlySet<string>; loc?: string; current?: string; was?: number }): DockView {
  // The page of the item's own task (its work, its review) is where it is answered: no card over it.
  const parts = (o.loc ?? "").split(/[/?#]/);
  const here = (i: AttentionItem) => o.onScreen.has(i.conversationId) || (!!o.loc && (i.path === o.loc || (!!i.taskId && parts.includes(i.taskId))));
  const list = items.filter((i) => interrupts(i) && !o.hidden?.has(i.id) && !here(i));
  const at = o.current ? list.findIndex((i) => i.id === o.current) : -1;
  return { list, index: at >= 0 ? at : Math.max(0, Math.min(o.was ?? 0, list.length - 1)) };
}

/** How many items wait in each row of the sidebar: a group chat's own, the rest by their agent (its dialog, tasks and chats). */
export function waitingByRow(items: readonly AttentionItem[], groupIds: ReadonlySet<string>): { agents: Map<string, number>; groups: Map<string, number> } {
  const agents = new Map<string, number>();
  const groups = new Map<string, number>();
  for (const i of items) {
    if (!attentionCounts(i)) continue;
    if (groupIds.has(i.conversationId)) groups.set(i.conversationId, (groups.get(i.conversationId) ?? 0) + 1);
    else agents.set(i.agentId, (agents.get(i.agentId) ?? 0) + 1);
  }
  return { agents, groups };
}

/**
 * Where "next waiting" leads from `loc`: the chat of the item that has waited longest; from a chat that has one, the
 * next chat after it (round and round). Undefined when nothing waits anywhere else. `defaultAgent`: whose dialog "/" is.
 */
export function nextWaitingPath(items: readonly AttentionItem[], loc: string, defaultAgent?: string): string | undefined {
  // The hub names every agent's dialog "/agent/<id>"; the page shows the default agent's at "/". Compared as the hub
  // wrote them, the key "led" from that dialog to itself.
  const own = defaultAgent ? `/agent/${encodeURIComponent(defaultAgent)}` : undefined;
  // A wait for a brain is not answered anywhere: the key does not lead to it.
  const paths = [...new Set(items.filter(attentionCounts).map((i) => (i.path === own ? "/" : i.path)))];
  if (loc === own) loc = "/";
  const here = paths.indexOf(loc);
  if (here < 0) return paths[0];
  return paths.length > 1 ? paths[(here + 1) % paths.length] : undefined;
}

/** The notification a "notice" item speaks for (its id is "notice:<notification id>"). */
export function noticeOf(item: Pick<AttentionItem, "id" | "kind">): string | undefined {
  return item.kind === "notice" ? item.id.slice("notice:".length) : undefined;
}

/**
 * What "Done" puts away with no answer: a notification's question, an agent's quick replies nobody tapped (the
 * question on their message), and a quiet row (an action auto mode stopped, a long wait for a brain). The rest leaves
 * only with its own answer.
 */
export function canPutAway(item: Pick<AttentionItem, "kind" | "messageId" | "quiet">): boolean {
  return !!item.quiet || item.kind === "notice" || (item.kind === "question" && !!item.messageId);
}

/** How "Done" puts an item away: each kind has its own route (state/attention.ts). */
export function putAwayRoute(item: Pick<AttentionItem, "id" | "kind" | "messageId" | "quiet">): { path: string; body: unknown } | undefined {
  if (item.quiet) return { path: `/api/attention/${encodeURIComponent(item.id)}/done`, body: {} };
  const notice = noticeOf(item);
  if (notice) return { path: "/api/inbox/done", body: { ids: [notice] } };
  if (item.kind === "question" && item.messageId) return { path: `/api/messages/${encodeURIComponent(item.messageId)}/dismiss`, body: {} };
  return undefined;
}

/**
 * The line under the list for what was put off with "Later": how many, and when the first of them is back. Undefined
 * when nothing was put off.
 */
export function laterLine(later: ReadonlyArray<{ until: string }>): { n: number; next: string } | undefined {
  if (!later.length) return undefined;
  return { n: later.length, next: later.map((x) => x.until).sort()[0]! };
}

/** Where an answer came from, as far as the page has a word for it. */
const SURFACES = new Set(["web", "phone", "telegram", "console"]);

/** The catalog keys of an "Earlier" row: what waited, how it ended, and from where it was answered when that is known. */
export function pastKeys(e: Pick<AttentionPast, "kind" | "outcome" | "via">): { kind: MessageKey; outcome: MessageKey; via?: MessageKey } {
  const via = e.via && SURFACES.has(e.via) ? (`inbox.earlier.via.${e.via}` as MessageKey) : undefined;
  return { kind: `inbox.earlier.kind.${e.kind}`, outcome: `inbox.earlier.outcome.${e.outcome}`, ...(via ? { via } : {}) };
}

/** A decision's options with the agent's own pick first. */
export function decisionOptions(item: Pick<AttentionItem, "options" | "decision">): string[] {
  const assumed = item.decision?.assumed;
  const rest = (item.options ?? []).filter((o) => o !== assumed);
  return assumed ? [assumed, ...rest] : rest;
}

/** A snippet in pieces, the marked ones flagged: [start, end) ranges, taken in order, clipped to the text and to each other. */
export function snippetParts(snippet: string, marks: ReadonlyArray<readonly [number, number]>): Array<{ text: string; mark: boolean }> {
  const out: Array<{ text: string; mark: boolean }> = [];
  let at = 0;
  for (const [s, e] of marks.slice().sort((a, b) => a[0] - b[0])) {
    const start = Math.max(at, Math.min(snippet.length, Math.floor(s)));
    const end = Math.min(snippet.length, Math.floor(e));
    if (!(end > start)) continue;
    if (start > at) out.push({ text: snippet.slice(at, start), mark: false });
    out.push({ text: snippet.slice(start, end), mark: true });
    at = end;
  }
  if (at < snippet.length) out.push({ text: snippet.slice(at), mark: false });
  return out;
}

/** Where a found message opens: its chat, with the message named so the chat brings it into view. */
export function hitHref(hit: Pick<SearchHit, "path" | "messageId">): string {
  return `${hit.path}${hit.path.includes("?") ? "&" : "?"}m=${encodeURIComponent(hit.messageId)}`;
}

/** The message a chat's address asks to show ("?m=<id>"). */
export function messageInSearch(search: string): string | undefined {
  return new URLSearchParams(search).get("m") || undefined;
}

/** The same query without the message, as it goes back into the address ("" or "a=b"). */
export function searchWithoutMessage(search: string): string {
  const q = new URLSearchParams(search);
  q.delete("m");
  return q.toString();
}

/** The page's title with what waits in front: "(3) Piomio". */
export function titleWithCount(title: string, n: number): string {
  const base = title.replace(/^\(\d+\+?\)\s+/, "");
  return n > 0 ? `(${n > 99 ? "99+" : n}) ${base}` : base;
}
