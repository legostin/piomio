// The desktop app signs its own window in: it hands the hub one-time tickets over the hub's stdin, a pipe only the
// app that started the hub holds (PIOMIO_DESKTOP=1). The window then posts its ticket to POST /api/auth/desktop.

import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import type { AttentionAsk } from "./attention.ts";

const TICKET_TTL_MS = 60_000;
const hash = (ticket: string) => createHash("sha256").update(ticket).digest("hex");

/** One-time sign-in tickets, in memory only: a restart forgets them. */
export class DesktopTickets {
  private tickets = new Map<string, number>();
  private now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  add(ticket: string): void {
    if (!/^[\w-]{32,128}$/.test(ticket)) return;
    const now = this.now();
    for (const [h, expires] of this.tickets) if (expires <= now) this.tickets.delete(h);
    this.tickets.set(hash(ticket), now + TICKET_TTL_MS);
  }

  /** True once per ticket, while it is fresh. */
  consume(ticket: string): boolean {
    const h = hash(ticket);
    const expires = this.tickets.get(h);
    this.tickets.delete(h);
    return expires !== undefined && expires > this.now();
  }
}

/**
 * Two of the hub's lines for the app on its stdout, beside the banners' own (push.ts desktopNotifyLine and its
 * neighbours; src-tauri/src/notify.rs reads them all). `unanswered`: an answer from a banner was not taken (the item
 * is gone, the hub refused it, it failed): the app brings its window forward there and the page says why.
 */
export const DESKTOP_UNANSWERED_PREFIX = "\u001epiomio-unanswered ";
const UNANSWERED_MAX = 500;
/** JSON keeps a line break out of a string, but not the two Unicode ones, which end a line for the app's reader too. */
const oneLine = (json: string) => json.replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
export function desktopUnansweredLine(id: string, message: string): string {
  return `${DESKTOP_UNANSWERED_PREFIX}${oneLine(JSON.stringify({ id, message: message.slice(0, UNANSWERED_MAX) }))}\n`;
}

/**
 * `feed`: whether this hub shows the app its banners and its count. Only the leader does: while another replica leads,
 * the app takes them from the page in its window instead (web lib/banners.ts), and it must not show both.
 */
export const DESKTOP_FEED_PREFIX = "\u001epiomio-feed ";
export function desktopFeedLine(on: boolean): string {
  return `${DESKTOP_FEED_PREFIX}${JSON.stringify({ on })}\n`;
}

/** What the person did with a banner of the desktop app (its buttons, its text field): src-tauri/src/notify.rs. */
export interface DesktopAnswer {
  /** The notice the banner showed. */
  id: string;
  action: "approve" | "deny" | "reply" | "choose";
  /**
   * The `ask` the hub sent with that notice, as the app got it. There is none when the banner outlived the app that
   * showed it (`"late":true` on the line: a Windows toast left in the notification centre, clicked after a restart):
   * the hub then answers only what still stands under that id in its own list of what waits, as that item offers it now.
   */
  ask?: AttentionAsk;
  /** What the person typed (`reply`). */
  text?: string;
  /** Which of the ask's options the person picked (`choose`). */
  index?: number;
}

const ANSWER_TEXT_MAX = 8000;
const ANSWER_ACTIONS = new Set<DesktopAnswer["action"]>(["approve", "deny", "reply", "choose"]);
const word = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 300;

function askFrom(v: unknown): AttentionAsk | undefined {
  if (!v || typeof v !== "object") return undefined;
  const a = v as Record<string, unknown>;
  if (a.kind === "approval") return word(a.approval) ? { kind: "approval", approval: a.approval } : undefined;
  if (a.kind === "reply") return word(a.conversation) ? { kind: "reply", conversation: a.conversation } : undefined;
  if (a.kind === "choices") {
    if (!word(a.message) || !word(a.conversation) || !Array.isArray(a.options) || !a.options.length) return undefined;
    if (!a.options.every((o) => typeof o === "string")) return undefined;
    return { kind: "choices", message: a.message, conversation: a.conversation, options: a.options as string[] };
  }
  return undefined;
}

/**
 * The `answer {json}` line's JSON as an answer, or undefined for anything that is not one: an unknown action, an ask
 * of the wrong shape, an action its ask does not offer, an index that is no option. A long text is cut. A late answer
 * (`"late":true`) names only its item and carries no ask: the hub reads what that item offers itself.
 */
export function parseDesktopAnswer(json: string): DesktopAnswer | undefined {
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  const action = o.action as DesktopAnswer["action"];
  if (!word(o.id) || typeof action !== "string" || !ANSWER_ACTIONS.has(action)) return undefined;
  if (o.late === true) {
    if (action === "approve" || action === "deny") return { id: o.id, action };
    if (action === "reply") return typeof o.text === "string" && o.text.trim() ? { id: o.id, action, text: o.text.slice(0, ANSWER_TEXT_MAX) } : undefined;
    return Number.isInteger(o.index) && (o.index as number) >= 0 ? { id: o.id, action, index: o.index as number } : undefined;
  }
  const ask = askFrom(o.ask);
  if (!ask) return undefined;
  if (action === "approve" || action === "deny") return ask.kind === "approval" ? { id: o.id, action, ask } : undefined;
  if (action === "reply") {
    if (ask.kind === "approval" || typeof o.text !== "string" || !o.text.trim()) return undefined;
    return { id: o.id, action, ask, text: o.text.slice(0, ANSWER_TEXT_MAX) };
  }
  if (ask.kind !== "choices" || !Number.isInteger(o.index)) return undefined;
  const index = o.index as number;
  return index >= 0 && index < ask.options.length ? { id: o.id, action, ask, index } : undefined;
}

/**
 * The app's lines on stdin: `stop` (Windows has no SIGTERM for a windowless child), `ticket <t>`,
 * `update-failed <why>` (the Update button's install did not happen: self-update.ts), `install-update [version]` (the
 * person picked "Install update" in the app's menu: the hub waits for running turns, then has the app install) and
 * `answer {json}` (the person answered a banner: DesktopAnswer). The app closing the pipe (it quit or crashed) stops the hub too, so the hub never
 * outlives it.
 */
export function readDesktopCommands(
  input: Readable,
  on: {
    stop: () => void;
    ticket: (t: string) => void;
    updateFailed?: (why: string) => void;
    installUpdate?: (version?: string) => void;
    answer?: (a: DesktopAnswer) => void;
  },
): void {
  const lines = createInterface({ input });
  lines.on("line", (line) => {
    const [, cmd, arg = ""] = /^(\S+)\s*(.*)$/.exec(line.trim()) ?? [];
    if (cmd === "stop") on.stop();
    else if (cmd === "ticket" && arg) on.ticket(arg);
    else if (cmd === "update-failed") on.updateFailed?.(arg.slice(0, 500));
    else if (cmd === "install-update") on.installUpdate?.(arg.slice(0, 40) || undefined);
    else if (cmd === "answer") {
      const a = parseDesktopAnswer(arg);
      if (a) on.answer?.(a);
    }
  });
  lines.on("close", () => on.stop());
}
