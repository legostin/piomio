// The desktop app's banners when no hub of the app's shows them: the app's window looks at a hub on another computer,
// or its own hub is a standby replica, so nothing reaches the app over a hub's stdout. The page in the hub window
// then hands the app what waits for the person (`<scheme>://banners`, src-tauri/src/notify/page.rs), and the app shows
// the same banners with the same buttons and sets its Dock badge. A button on such a banner answers nothing by
// itself: the app tells this page (`window.piomioBanner`), and the page answers through its own session, for an item
// on its own list, and only for a banner it handed over itself (its nonce). This file is the part that only
// computes; state/banners.ts does the sending and the answering.
//
// Plain banners come the same way: an agent's message, a notification the hub delivered now. The hub decides which
// (not for a chat being read somewhere, not from an agent kept quiet, without a sound in quiet hours) and says so in
// an event ("banner.show", "banner.clear": core app.ts `banner`), the same words its own app reads on its stdout.
// The page hands each over once, unless the person has this window in front of them. What the hub said while the
// page's connection was away is asked for when it is back (`missedHandOver`).

import type { AttentionItem, DeskBanner } from "@piomio/shared";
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
  /** Who wrote it, when the title does not say (a plain banner's second line). */
  agent?: string;
  /** Without a sound (quiet hours). */
  silent?: boolean;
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

/** How many plain banners the page remembers handing over: none of them is shown twice, and each can be taken back. */
export const SEEN_MAX = 200;

/** One of the hub's plain banners as the app takes it, cut to a link's worth; undefined for what is not one. */
export function plainNote(data: unknown): BannerNote | undefined {
  if (!data || typeof data !== "object") return undefined;
  const d = data as Partial<Record<keyof DeskBanner, unknown>>;
  if (!str(d.id, 200) || !str(d.title, 2000) || typeof d.body !== "string" || !str(d.path, 600)) return undefined;
  return {
    id: d.id,
    title: d.title.slice(0, 120),
    body: d.body.length > BODY_MAX ? `${d.body.slice(0, BODY_MAX - 1).trimEnd()}…` : d.body,
    path: d.path,
    ...(str(d.agent, 2000) ? { agent: d.agent.slice(0, 120) } : {}),
    ...(d.silent === true ? { silent: true } : {}),
  };
}

/**
 * What to hand the app for one of the hub's words about plain banners. "banner.show": the banner, unless the page
 * handed it over before (`seen`: a socket that came back, a reload, a hub that says it twice) or the person has this
 * window in front of them (`looking`: the page shows it already; the banner is not kept for later either).
 * "banner.clear": the banners among them that this page handed over. `send` is undefined when there is nothing to say.
 */
export function plainHandOver(
  seen: readonly string[],
  e: { type: "banner.show"; data: unknown } | { type: "banner.clear"; data: unknown },
  o: { looking: boolean },
): { seen: readonly string[]; send?: Pick<HandOver, "show" | "clear"> } {
  if (e.type === "banner.clear") {
    const ids = (e.data as { ids?: unknown } | undefined)?.ids;
    const clear = Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string" && seen.includes(id)) : [];
    return clear.length ? { seen, send: { show: [], clear } } : { seen };
  }
  const note = plainNote(e.data);
  if (!note || seen.includes(note.id)) return { seen };
  const now = [...seen, note.id].slice(-SEEN_MAX);
  return o.looking ? { seen: now } : { seen: now, send: { show: [note], clear: [] } };
}

/** How many banners the page missed come up each by itself; more than that come up as one that says how many. */
export const MISSED_EACH = 3;

/** One banner that stands for several the page missed, and the banners it stands for: it goes when the last of them does. */
export interface MissedGroup {
  id: string;
  ids: readonly string[];
}

/**
 * What to hand the app when the page's connection to its hub is back (the page loaded, the socket came back, the
 * computer woke up): `banners` is the hub's answer (GET /api/banners/recent), the plain banners it said in the last
 * minutes that nothing took down since. The events for them are not said again, so this is how the page hears of
 * what it missed. The rules are the live ones (`plainHandOver`): none the page handed over before, none while the
 * person has this window in front of them, and each counts as seen from now on. `gone`: what the hub took down while
 * the answer was on its way. Up to `MISSED_EACH` come up as themselves, the oldest first; more come up as one banner
 * (`summary` writes its words) that leads to their chat when they share one and to the start page otherwise, so that
 * a long absence does not end in a row of banners. The hub has no bursts for plain banners to follow (it holds only
 * approval cards of one task together), hence the page's own rule here.
 */
export function missedHandOver(
  seen: readonly string[],
  banners: unknown,
  o: { looking: boolean; gone?: ReadonlySet<string>; summary: (n: number) => string },
): { seen: readonly string[]; send?: Pick<HandOver, "show" | "clear">; group?: MissedGroup } {
  const fresh: BannerNote[] = [];
  for (const b of Array.isArray(banners) ? banners : []) {
    const note = plainNote(b);
    if (note && !seen.includes(note.id) && !o.gone?.has(note.id) && !fresh.some((f) => f.id === note.id)) fresh.push(note);
  }
  if (!fresh.length) return { seen };
  const now = [...seen, ...fresh.map((n) => n.id)].slice(-SEEN_MAX);
  if (o.looking) return { seen: now };
  if (fresh.length <= MISSED_EACH) return { seen: now, send: { show: fresh, clear: [] } };
  const newest = fresh[fresh.length - 1]!;
  const who = [...new Set(fresh.map((n) => n.title))].join(", ");
  const one: BannerNote = {
    id: `missed:${newest.id}`,
    title: o.summary(fresh.length).slice(0, 120),
    body: who.length > BODY_MAX ? `${who.slice(0, BODY_MAX - 1).trimEnd()}…` : who,
    path: fresh.every((n) => n.path === newest.path) ? newest.path : "/",
    ...(fresh.every((n) => n.silent) ? { silent: true } : {}),
  };
  return { seen: now, send: { show: [one], clear: [] }, group: { id: one.id, ids: fresh.map((n) => n.id) } };
}

/**
 * The hub took `ids` down: the banners that stood for several missed ones lose those, and one with none left is to be
 * taken back (`clear`).
 */
export function missedLeft(groups: readonly MissedGroup[], ids: unknown): { groups: readonly MissedGroup[]; clear: string[] } {
  const gone = new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : []);
  if (!groups.length || !gone.size) return { groups, clear: [] };
  const next = groups.map((g) => ({ id: g.id, ids: g.ids.filter((id) => !gone.has(id)) }));
  return { groups: next.filter((g) => g.ids.length), clear: next.filter((g) => !g.ids.length).map((g) => g.id) };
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

const NONCE = "ob.banner.nonce";

/**
 * The page's mark on its banners, kept in `store` (the page's own, for this hub's address in this app): the same
 * across a reload of the window and across a restart of the app, so a banner left in the system's notification centre
 * still answers afterwards (macOS keeps what a banner answers in the banner; a Windows toast carries it in its
 * arguments). A page of another hub has another mark, and takes no answer meant for this one.
 */
export function keptNonce(store: Pick<Storage, "getItem" | "setItem"> | undefined, fresh: () => string = newNonce): string {
  try {
    const kept = store?.getItem(NONCE);
    if (kept && /^[0-9a-f]{32}$/.test(kept)) return kept;
    const made = fresh();
    store?.setItem(NONCE, made);
    return made;
  } catch {
    return fresh();
  }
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
