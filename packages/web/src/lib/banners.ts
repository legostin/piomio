// The desktop app's banners when no hub of the app's shows them: the app's window looks at a hub on another computer,
// or its own hub is a standby replica, so nothing reaches the app over a hub's stdout. The page in the hub window
// then hands the app what waits for the person (`<scheme>://banners`, src-tauri/src/notify/page.rs), and the app shows
// the same banners with the same buttons and sets its Dock badge. A button on such a banner answers nothing by
// itself: the app tells this page (`window.piomioBanner`), and the page answers through its own session, for an item
// on its own list, and only for a banner it handed over itself (its nonce). This file is the part that only
// computes; state/banners.ts does the sending and the answering.

import type { AttentionItem } from "@piomio/shared";
import { arrivals, interrupts } from "./attention";
import type { DesktopApp } from "./desktop";

/** What a banner offers besides its click (core attention.ts AttentionAsk, as the app reads it). */
export type BannerAsk = { kind: "approval"; approval: string } | { kind: "choices"; message: string; conversation: string; options: string[] } | { kind: "reply"; conversation: string };

/** A banner as the app takes it (the shape of the hub's own `notify` line). */
export interface BannerNote {
  id: string;
  title: string;
  body: string;
  path: string;
  ask?: BannerAsk;
}

/** The page hands over what waits: in the app's hub window (not a conversation's own, not Pio's), in an app that takes it. */
export function handsOver(app: DesktopApp | undefined): app is DesktopApp & { banners: string } {
  return !!app?.banners && !app.solo && !app.pio;
}

/** What an item's banner offers: yes or no, quick replies, a typed answer (the hub's `askOf`). */
export function bannerAsk(item: AttentionItem): BannerAsk | undefined {
  if (item.approval) return { kind: "approval", approval: item.approval.id };
  // A decision's answer is not a chat message: it is given in the app (the banner opens it).
  if (item.kind === "decision") return undefined;
  if (item.kind === "question" && item.messageId && item.options?.length) return { kind: "choices", message: item.messageId, conversation: item.conversationId, options: item.options };
  if (item.reply) return { kind: "reply", conversation: item.conversationId };
  return undefined;
}

const BODY_MAX = 400;
const OPTION_MAX = 120;

/** An item as its banner: the agent on top, what it asks below (the hub's `attentionNote`), cut to a link's worth. */
export function bannerNote(item: AttentionItem, agentName: (id: string) => string): BannerNote {
  const ask = bannerAsk(item);
  const body = [item.title, item.body].filter(Boolean).join("\n");
  return {
    id: item.id,
    title: agentName(item.agentId).slice(0, 120) || item.agentId,
    body: body.length > BODY_MAX ? `${body.slice(0, BODY_MAX - 1).trimEnd()}…` : body,
    path: item.path,
    // The buttons answer by their place in the list: an option is cut, never dropped.
    ...(ask ? { ask: ask.kind === "choices" ? { ...ask, options: ask.options.map((o) => o.slice(0, OPTION_MAX)) } : ask } : {}),
  };
}

/** The item's page is the one at `loc` ("/" is the default agent's dialog, which the hub names "/agent/<id>"). */
export function atItem(item: Pick<AttentionItem, "path">, loc: string, defaultAgent?: string): boolean {
  const own = defaultAgent ? `/agent/${encodeURIComponent(defaultAgent)}` : undefined;
  const norm = (p: string) => (p === own ? "/" : p);
  return norm(item.path) === norm(loc.split(/[?#]/)[0]);
}

/** What the page has handed the app so far. */
export interface Handed {
  /** The items of the last list; undefined before the first one (what waits then is not news). */
  known?: ReadonlySet<string>;
  /** The banners up: taken back when their items go. */
  shown: ReadonlySet<string>;
  /** The count the app has; undefined when it must be said again. */
  count?: number;
}

export interface HandOver {
  show: BannerNote[];
  clear: string[];
  count: number;
}

/**
 * What to hand the app for this list: a banner for each item that started waiting and may come up by itself (not a
 * decision), unless the person is looking at it (`looking`); the banners whose items are gone, taken back; how much
 * waits. `send` is undefined when the app already has all of it.
 */
export function nextHandOver(was: Handed, items: readonly AttentionItem[], o: { agentName: (id: string) => string; looking: (item: AttentionItem) => boolean }): { now: Handed; send?: HandOver } {
  const ids = new Set(items.map((i) => i.id));
  const fresh = arrivals(was.known, items).filter((i) => interrupts(i) && !o.looking(i));
  const clear = [...was.shown].filter((id) => !ids.has(id));
  const shown = new Set([...was.shown].filter((id) => ids.has(id)));
  for (const i of fresh) shown.add(i.id);
  const now: Handed = { known: ids, shown, count: items.length };
  if (!fresh.length && !clear.length && was.count === items.length) return { now };
  return { now, send: { show: fresh.map((i) => bannerNote(i, o.agentName)), clear, count: items.length } };
}

/** Banners per link: the app reads eight at most, and an address has its limits. */
const PER_LINK = 4;

/** The links that hand `send` to the app, in order: the window's key, the page's nonce, and a few banners each. */
export function bannerLinks(app: { scheme: string; banners: string }, nonce: string, send: HandOver): string[] {
  const link = (part: Partial<HandOver>) => `${app.scheme}://banners?key=${encodeURIComponent(app.banners)}&d=${encodeURIComponent(JSON.stringify({ nonce, count: send.count, ...part }))}`;
  const links: string[] = [];
  for (let at = 0; at < send.show.length || at === 0; at += PER_LINK) {
    const show = send.show.slice(at, at + PER_LINK);
    links.push(link({ ...(show.length ? { show } : {}), ...(at === 0 && send.clear.length ? { clear: send.clear.slice(0, 200) } : {}) }));
  }
  return links;
}

/** The page's mark on its banners: 32 hex characters from the system's random numbers. */
export function newNonce(fill: (bytes: Uint8Array<ArrayBuffer>) => void = (b) => void crypto.getRandomValues(b)): string {
  const bytes = new Uint8Array(16);
  fill(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** What the app tells the page (`window.piomioBanner`). */
export type BannerEvent =
  /** The person answered one of the page's banners. */
  | { type: "answer"; id: string; nonce: string; action: "approve" | "deny" | "reply" | "choose"; text?: string; index?: number; path?: string }
  /** A banner's answer was not taken: the hub said why (`message`), or the app could not pass it on. */
  | { type: "failed"; id: string; message?: string }
  /** Who shows the banners: the app's own hub (the page hands nothing over) or nobody (the page does). */
  | { type: "feed"; from: "hub" | "page" };

const ACTIONS = new Set(["approve", "deny", "reply", "choose"]);
const str = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max;

/** The app's word as an event, or undefined for anything else. */
export function bannerEvent(detail: unknown): BannerEvent | undefined {
  if (!detail || typeof detail !== "object") return undefined;
  const d = detail as Record<string, unknown>;
  if (d.type === "feed") return d.from === "hub" || d.from === "page" ? { type: "feed", from: d.from } : undefined;
  if (!str(d.id, 300)) return undefined;
  if (d.type === "failed") return { type: "failed", id: d.id, ...(str(d.message, 2000) ? { message: d.message } : {}) };
  if (d.type !== "answer" || !str(d.nonce, 200) || typeof d.action !== "string" || !ACTIONS.has(d.action)) return undefined;
  return {
    type: "answer",
    id: d.id,
    nonce: d.nonce,
    action: d.action as "approve" | "deny" | "reply" | "choose",
    ...(typeof d.text === "string" ? { text: d.text } : {}),
    ...(Number.isInteger(d.index) ? { index: d.index as number } : {}),
    ...(str(d.path, 600) ? { path: d.path } : {}),
  };
}

/** What the page does with a banner's answer. */
export type AnswerPlan =
  | { do: "approval"; item: AttentionItem; decision: "approve" | "deny" }
  | { do: "choose"; item: AttentionItem; option: string }
  | { do: "reply"; item: AttentionItem; text: string }
  /** Not answered. "foreign": the banner is not one this page handed over. "gone": the item no longer waits, or no
   * longer takes that answer. Either way the person is shown where it is, or was. */
  | { refuse: "foreign" | "gone"; path?: string };

/**
 * A banner's answer against the page's own list: taken only with the page's own nonce, for an item that waits, and
 * only as what that item offers now (the page's own reading of it, not the banner's).
 */
export function answerPlan(e: Extract<BannerEvent, { type: "answer" }>, items: readonly AttentionItem[], nonce: string): AnswerPlan {
  const item = items.find((i) => i.id === e.id);
  const path = item?.path ?? e.path;
  if (e.nonce !== nonce) return { refuse: "foreign", ...(path ? { path } : {}) };
  const gone: AnswerPlan = { refuse: "gone", ...(path ? { path } : {}) };
  if (!item) return gone;
  const ask = bannerAsk(item);
  if (e.action === "approve" || e.action === "deny") return ask?.kind === "approval" ? { do: "approval", item, decision: e.action } : gone;
  if (e.action === "choose") {
    const option = ask?.kind === "choices" && e.index !== undefined && e.index >= 0 ? item.options?.[e.index] : undefined;
    return option !== undefined ? { do: "choose", item, option } : gone;
  }
  const text = e.text?.trim();
  return text && (ask?.kind === "reply" || ask?.kind === "choices") ? { do: "reply", item, text } : gone;
}
