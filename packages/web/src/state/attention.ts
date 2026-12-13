// What waits for the person (GET /api/attention): approval cards, questions a turn is held on, an agent's quick
// replies nobody tapped, tasks that wait for them, secrets to type, questions notifications asked (until answered or
// put away), choices an agent went on without. One list for the Inbox, the
// floating card, the counts and the sidebar's marks; each item is answered in place with the route that already
// answers its kind. An answer takes the item away at once; if it did not go through, the person is told and the hub's
// list comes back.

import type { AttentionItem, AttentionLater, AttentionView } from "@piomio/shared";
import { api, errorText } from "../lib/api";
import { canPutAway, noticeOf, putAwayRoute, waitingCount } from "../lib/attention";
import { createStore, useStore } from "../lib/store";
import { t } from "../i18n";
import { toast } from "./toast";

/** The items, the oldest first; null until the hub's list is in. */
export const attention = createStore<AttentionItem[] | null>(null);
/** How many wait: the hub's count until the list is in, then the list's own (what the person answers: lib/attention.ts). */
export const waiting = createStore(0);
/** What was put off with "Later" and until when, on every device (the hub keeps it). */
export const later = createStore<NonNullable<AttentionView["later"]>>([]);

/** How long an item answered here stays hidden while the hub still lists it (it may not have taken the answer yet). */
const GRACE_MS = 5000;
/** Answered here: id → when the answer went through (Infinity while it is on its way). */
const answered = new Map<string, number>();
/** What the person typed into an item's reply field and has not sent: the same in the floating card and the Inbox. */
const drafts = new Map<string, string>();
let latest = 0;
let recheck: ReturnType<typeof setTimeout> | undefined;

attention.subscribe(() => {
  const list = attention.get();
  if (list) waiting.set(waitingCount(list));
});

const enc = encodeURIComponent;

export const useAttention = (): AttentionItem[] | null => useStore(attention);
export const useWaiting = (): number => useStore(waiting);
export const useLater = (): NonNullable<AttentionView["later"]> => useStore(later);

export function attentionCount(): number {
  return waiting.get();
}

export function itemsFor(conversationId: string): AttentionItem[] {
  return (attention.get() ?? []).filter((i) => i.conversationId === conversationId);
}

/** The count the hub sent (the bootstrap answer, "attention.changed"): shown until the list itself is in. */
export function hubCount(n: number | undefined): void {
  if (!attention.get()) waiting.set(Math.max(0, n ?? 0));
}

/** The hub's list as the page shows it: without what was answered here a moment ago. */
function apply(list: AttentionItem[]): void {
  const now = Date.now();
  const listed = new Set(list.map((i) => i.id));
  for (const [id, at] of answered) if (!listed.has(id) || now - at > GRACE_MS) answered.delete(id);
  for (const id of drafts.keys()) if (!listed.has(id)) drafts.delete(id);
  attention.set(list.filter((i) => !answered.has(i.id)));
  if (answered.size) recheckSoon();
}

/** An answered item the hub still lists is looked at once more: it shows again if the hub keeps it. */
function recheckSoon(): void {
  if (recheck) return;
  recheck = setTimeout(() => {
    recheck = undefined;
    void refreshAttention();
  }, GRACE_MS + 200);
}

/** Read the list again (the page started, "attention.changed", the socket came back). An older answer never replaces a newer one. */
export async function refreshAttention(): Promise<void> {
  const mine = ++latest;
  try {
    const view = await api.get<AttentionView>("/api/attention");
    if (mine === latest && Array.isArray(view?.items)) {
      apply(view.items);
      // An older hub has no "Later".
      later.set(Array.isArray(view.later) ? view.later : []);
    }
  } catch {
    /* what is shown stays: the next change or reconnect asks again */
  }
}

/** Signed out: nothing of the hub's stays. */
export function clearAttention(): void {
  latest++;
  clearTimeout(recheck);
  recheck = undefined;
  answered.clear();
  drafts.clear();
  attention.set(null);
  later.set([]);
  waiting.set(0);
}

export function replyDraft(id: string): string {
  return drafts.get(id) ?? "";
}

export function setReplyDraft(id: string, text: string): void {
  if (text) drafts.set(id, text);
  else drafts.delete(id);
}

/** The item leaves at once and `send` goes out; false when it failed (said in a toast, and the list is read again). */
async function answer(item: AttentionItem, send: () => Promise<unknown>): Promise<boolean> {
  answered.set(item.id, Infinity);
  attention.set((list) => (list ? list.filter((i) => i.id !== item.id) : list));
  try {
    await send();
    answered.set(item.id, Date.now());
    drafts.delete(item.id);
    recheckSoon();
    return true;
  } catch (e) {
    answered.delete(item.id);
    toast(t("message.approval.failed", { error: errorText(e) }), "error");
    await refreshAttention();
    return false;
  }
}

const say = (conversationId: string, text: string) => api.post(`/api/conversations/${enc(conversationId)}/messages`, { text });

/** An approval card: yes (`remember`: always, a rule from the card; `readWeb`: and its task reads any site) or no. */
export function answerApproval(item: AttentionItem, decision: "approve" | "deny", remember = false, readWeb = false): Promise<boolean> {
  const id = item.approval?.id;
  if (!id) return Promise.resolve(false);
  return answer(item, () => api.post(`/api/approvals/${enc(id)}`, { decision, remember, ...(readWeb && decision === "approve" ? { readWeb } : {}) }));
}

/**
 * One of the item's options. A question's quick reply is chosen on its message (the buttons there rest on it); a
 * decision's goes to the task: the agent's own pick confirms it, another one sends the work back.
 */
export function chooseOption(item: AttentionItem, option: string): Promise<boolean> {
  if (item.decision) return answerDecision(item, option);
  const index = (item.options ?? []).indexOf(option);
  if (index < 0) return Promise.resolve(false);
  const messageId = item.messageId;
  return answer(item, () => (messageId ? api.post(`/api/messages/${enc(messageId)}/choose`, { index }) : say(item.conversationId, option)));
}

/** A decision: no answer (or the agent's own pick) leaves it as assumed; anything else is the person's own answer. */
export function answerDecision(item: AttentionItem, text?: string): Promise<boolean> {
  const d = item.decision;
  if (!d || !item.taskId) return Promise.resolve(false);
  const own = text?.trim();
  return answer(item, () => api.post(`/api/tasks/${enc(item.taskId!)}/decisions/${enc(d.id)}`, own && own !== d.assumed ? { answer: own } : {}));
}

/**
 * Typed words: the person's message in the item's chat (for a gate that sends the work back), or a decision's own
 * answer. A notification's question is done with that.
 */
export function answerReply(item: AttentionItem, text: string): Promise<boolean> {
  const words = text.trim();
  if (!words) return Promise.resolve(false);
  if (item.decision) return answerDecision(item, words);
  const notice = noticeOf(item);
  return answer(item, async () => {
    await say(item.conversationId, words);
    if (notice) await api.post("/api/inbox/done", { ids: [notice] }).catch(() => {});
  });
}

/**
 * "Done": a notification's question, or an agent's quick replies, put away with no answer. Seeing one does not take
 * it off the list, this does; the buttons in the chat still work.
 */
export function putAway(item: AttentionItem): Promise<boolean> {
  const route = canPutAway(item) ? putAwayRoute(item) : undefined;
  if (!route) return Promise.resolve(false);
  return answer(item, () => api.post(route.path, route.body));
}

/**
 * "Later": the item leaves the list and the counts on every device for an hour (or until the morning), then comes
 * back by itself. What it waits for goes on meanwhile.
 */
export function putOff(item: AttentionItem, until: AttentionLater = "hour"): Promise<boolean> {
  return answer(item, async () => {
    await api.post(`/api/attention/${enc(item.id)}/later`, { until });
    void refreshAttention();
  });
}

/** Everything that was put off waits again, now. */
export async function bringBack(): Promise<void> {
  // One put off a moment ago is not held back as "answered here".
  for (const x of later.get()) answered.delete(x.item.id);
  try {
    await api.del("/api/attention/later");
  } catch (e) {
    toast(errorText(e), "error");
  }
  await refreshAttention();
}

/** An action auto mode stopped: allowed, once (the same yes as on its line in the chat). */
export function allowStopped(item: AttentionItem, readWeb = false): Promise<boolean> {
  const id = item.stop?.id;
  if (!id) return Promise.resolve(false);
  return answer(item, () => api.post(`/api/approvals/${enc(id)}`, { decision: "approve", ...(readWeb ? { readWeb } : {}) }));
}

/** A workflow's gate: passed. */
export function approveGate(item: AttentionItem): Promise<boolean> {
  if (!item.taskId) return Promise.resolve(false);
  return answer(item, () => api.post(`/api/tasks/${enc(item.taskId!)}/flow`, { action: "approve" }));
}

/** Work held before delivery: the open decisions stay as the agent assumed, lines of "done" nobody showed are let go. */
export function confirmAll(item: AttentionItem): Promise<boolean> {
  if (!item.taskId) return Promise.resolve(false);
  return answer(item, () => api.post(`/api/tasks/${enc(item.taskId!)}/flow`, { action: "approve" }));
}

/** A task stopped at its budget: it goes on with the budget's step more, or stays stopped. */
export function answerBudget(item: AttentionItem, action: "extend" | "stop"): Promise<boolean> {
  // An agent's own work stopped at today's budget: "+$N today" for its goals.
  if (item.kind === "goal" && item.budget) {
    if (action !== "extend") return Promise.resolve(false);
    const usd = item.budget.step;
    return answer(item, () => api.post(`/api/agents/${enc(item.agentId)}/autonomy/today`, { usd }));
  }
  if (!item.taskId) return Promise.resolve(false);
  return answer(item, () => api.post(`/api/tasks/${enc(item.taskId!)}/budget`, { action }));
}

/** A goal the agent proposed: started, or "not now". */
export function answerGoal(item: AttentionItem, action: "approve" | "decline"): Promise<boolean> {
  if (!item.goal) return Promise.resolve(false);
  return answer(item, () => api.post(`/api/goals/${enc(item.goal!.id)}/status`, { action }));
}
