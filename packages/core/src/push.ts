// Waking the person's devices when something reached them: every agent's message in their chats, and what the notifier
// delivers. Phones through the push relay (packages/push-relay), the desktop app that runs this hub with a line on
// stdout.
//
// A phone's push carries nothing personal: the relay hears an opaque handle and the message's or notification's id,
// Apple hears that there is a new message. The app's notification extension fetches the words from this hub
// (GET /api/devices/notifications/:id) and shows them; when it cannot reach the hub the push says "New message".
//
// What a phone was woken for and no longer waits (answered on another device, in a channel, expired, put away) is
// taken down there: a background push names the ids of the pushes to remove, and nothing else.

import type { Conversation, DeskBanner, Message, Notification } from "@piomio/shared";
import { truncate } from "@piomio/shared";
import type { Db } from "./db.ts";
import type { EventBus } from "./bus.ts";
import type { Store } from "./store.ts";
import { LocalizedError } from "./i18n.ts";
import type { AttentionAsk } from "./attention.ts";

const TIMEOUT_MS = 10_000;
/** What the phone's banner shows of a long body; the chat has the rest. */
const PUSH_BODY_MAX = 600;

/** The desktop app reads the hub's stdout: a line starting with this is a notification for it, not log. */
export const DESKTOP_NOTIFY_PREFIX = "\u001epiomio-notify ";

export interface PushNote {
  id: string;
  /** A notification's kind, or "message": an agent's message in a chat. */
  kind: Notification["kind"] | "message";
  title: string;
  body: string;
  agentId?: string;
  /** Who wrote it, when the title does not say (a group chat's message, a notification). */
  agentName?: string;
  taskId?: string;
  /** The chat a message is in. */
  conversationId?: string;
  /** Where the hub's UI shows it: "/agent/<id>", "/chat/<id>" or "/tasks/<id>". */
  path: string;
  /** Something that waits for an answer (attention.ts): the desktop's banner offers it in place. */
  ask?: AttentionAsk;
}

/** The chats whose agents' messages reach the person's devices: dialogs, group chats, setup chats (not task threads). */
const CHAT_KINDS = new Set<Conversation["kind"]>(["main", "chat", "group", "setup"]);

/** What an agent's message says, for a banner: its text, else `file` when it only brings files; "" for nothing to read. */
export function messagePreview(m: Pick<Message, "parts">, file: string): string {
  const text = m.parts
    .flatMap((p) => (p.type === "text" ? [p.text] : []))
    .join("\n")
    .trim();
  if (text) return truncate(text, PUSH_BODY_MAX);
  return m.parts.some((p) => p.type === "attachment") ? file : "";
}

/** An agent's message as the person's device shows it: the agent (or the group) on top, the words below. */
export function messageNote(m: Message, c: Conversation, agentName: (id: string) => string, file: string): PushNote | undefined {
  const body = messagePreview(m, file);
  if (!body) return undefined;
  const agentId = m.agentId ?? c.agentId;
  const group = c.kind === "group";
  return {
    id: m.id,
    kind: "message",
    title: group ? c.title : agentName(agentId),
    body,
    agentId,
    ...(group ? { agentName: agentName(agentId) } : {}),
    conversationId: c.id,
    path: c.kind === "main" ? `/agent/${encodeURIComponent(agentId)}` : `/chat/${c.id}`,
  };
}

/**
 * Calls `on` once for every agent's message that ends in one of the person's chats. Notification cards are left to
 * the notifier, which pushes them itself; a quiet look counts once it is kept.
 */
export function watchAgentMessages(d: { bus: EventBus; store: Store; on: (m: Message, c: Conversation) => void }): () => void {
  const seen = new Set<string>();
  const check = (m: Message) => {
    if (m.role !== "assistant" || m.status !== "complete" || m.quiet || seen.has(m.id)) return;
    if (m.parts.some((p) => p.type === "notification")) return;
    const c = d.store.getConversation(m.conversationId);
    if (!c || !CHAT_KINDS.has(c.kind)) return;
    seen.add(m.id);
    if (seen.size > 2000) seen.delete(seen.values().next().value as string);
    d.on(m, c);
  };
  const offCreated = d.bus.on("message.created", check);
  const offUpdated = d.bus.on("message.updated", check);
  return () => {
    offCreated();
    offUpdated();
  };
}

/** A delivered notification as the person's device shows it. */
export function pushNote(n: Notification, recipient: string, agentName: (id: string) => string): PushNote {
  const agentId = n.agentId ?? recipient;
  return {
    id: n.id,
    kind: n.kind,
    title: n.title,
    body: truncate(n.body.trim(), PUSH_BODY_MAX),
    agentId,
    agentName: agentName(agentId),
    ...(n.taskId ? { taskId: n.taskId } : {}),
    path: n.taskId && n.kind !== "report" ? `/tasks/${n.taskId}` : `/agent/${encodeURIComponent(agentId)}`,
  };
}

/**
 * A push's id as it travels through the relay and Apple: letters, digits, "_" and "-" only (the relay refuses anything
 * else). A message's or a notification's id goes as it is. The id of something that waits ("approval:a1",
 * "question:m_2": attention.ts) goes as "i-approval-a1": the phone's app turns it back. Undefined for an id that
 * cannot go: the push then says only that there is something new.
 */
export function pushId(id: string): string | undefined {
  const wire = id.includes(":") ? (id.includes("-") ? "" : `i-${id.replaceAll(":", "-")}`) : id.startsWith("i-") ? "" : id;
  return /^[\w-]{1,64}$/.test(wire) ? wire : undefined;
}

/** The hub's id a push's id stands for (`pushId` backwards). */
export function fromPushId(wire: string): string {
  return wire.startsWith("i-") ? wire.slice(2).replaceAll("-", ":") : wire;
}

/** How many pushes one "clear" names: the relay takes no more. */
const CLEAR_MAX = 20;
/** The pushes remembered as sent: what a "clear" may name later. */
const SENT_MAX = 2000;
/** A relay from before "clear" is asked again after this long (it may have been updated meanwhile). */
const CLEAR_RETRY_MS = 3600_000;

/** The relay's API: register a phone's APNs token, push to its handle, take delivered pushes down. */
export class PushRelay {
  url: string;
  private fetch: typeof fetch;
  constructor(url: string, fetchImpl: typeof fetch = fetch) {
    this.url = url.replace(/\/$/, "");
    this.fetch = fetchImpl;
  }

  private async post(path: string, body: unknown): Promise<{ status: number; body: any }> {
    const r = await this.fetch(`${this.url}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "Piomio hub" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  }

  async register(token: string, environment: "production" | "sandbox"): Promise<string> {
    const r = await this.post("/v1/register", { token, environment });
    if (r.status !== 200 || typeof r.body?.handle !== "string") throw new Error(`relay answered ${r.status}`);
    return r.body.handle;
  }

  /** "gone": Apple says the app is no longer on that phone. */
  async push(handle: string, p: { id?: string; kind: "message" | "approval"; badge?: number; silent?: boolean }): Promise<"ok" | "gone" | "failed"> {
    try {
      const r = await this.post("/v1/push", { handle, ...p });
      return r.status === 200 ? "ok" : r.status === 410 ? "gone" : "failed";
    } catch {
      return "failed";
    }
  }

  /**
   * Asks the phone's app to take down the pushes with these ids (a background push: nothing is shown).
   * "unsupported": a relay from before this route (it answers 404 and sends nothing).
   */
  async clear(handle: string, p: { ids: string[]; badge?: number }): Promise<"ok" | "gone" | "failed" | "unsupported"> {
    try {
      const r = await this.post("/v1/clear", { handle, ...p });
      return r.status === 200 ? "ok" : r.status === 410 ? "gone" : r.status === 404 ? "unsupported" : "failed";
    } catch {
      return "failed";
    }
  }
}

export class DevicePushes {
  db: Db;
  bus: EventBus;
  relay?: PushRelay;
  /** The pushes that went out, by the hub's id: the id each travelled under, once a phone's push was taken. */
  private sent = new Map<string, Promise<string | undefined>>();
  /** The relay has no "clear" yet: not asked again before this time. */
  private noClearUntil = 0;
  private now: () => number;
  constructor(d: { db: Db; bus: EventBus; relay?: PushRelay; now?: () => number }) {
    this.db = d.db;
    this.bus = d.bus;
    this.relay = d.relay;
    this.now = d.now ?? Date.now;
  }

  /** The phone gave its APNs token: the relay seals it, the hub keeps only the handle. */
  async register(deviceId: string, token: unknown, environment: unknown): Promise<void> {
    if (!this.relay) throw new LocalizedError("push.off", undefined, 409);
    const hex = typeof token === "string" ? token.trim().toLowerCase() : "";
    if (!/^[0-9a-f]{64,400}$/.test(hex)) throw new LocalizedError("push.badToken", undefined, 400);
    let handle: string;
    try {
      handle = await this.relay.register(hex, environment === "sandbox" ? "sandbox" : "production");
    } catch (e) {
      console.log(`[push] relay: ${(e as Error).message}`);
      throw new LocalizedError("push.relayDown", undefined, 502);
    }
    this.db.prepare("update devices set push_handle = ? where id = ? and revoked = 0").run(handle, deviceId);
    this.bus.emit("device.updated", { id: deviceId });
  }

  forget(deviceId: string): void {
    this.db.prepare("update devices set push_handle = null where id = ?").run(deviceId);
    this.bus.emit("device.updated", { id: deviceId });
  }

  /** Wakes every phone that turned pushes on. Never throws: a push that does not go out is not the person's problem. */
  async send(n: { id: string; kind: PushNote["kind"] }, o: { silent: boolean; badge: number }): Promise<void> {
    const relay = this.relay;
    if (!relay) return;
    const rows = this.phones();
    if (!rows.length) return;
    const wire = pushId(n.id);
    const work = Promise.all(
      rows.map(async (r) => {
        const out = await relay.push(r.push_handle, { ...(wire ? { id: wire } : {}), kind: n.kind === "approval" ? "approval" : "message", badge: o.badge, ...(o.silent ? { silent: true } : {}) });
        if (out === "gone") this.forget(r.id);
        else if (out === "failed") console.log(`[push] ${r.id}: not sent`);
        return out === "ok";
      }),
    );
    if (wire) {
      this.sent.delete(n.id);
      this.sent.set(
        n.id,
        work.then((outs) => (outs.some(Boolean) ? wire : undefined)),
      );
      if (this.sent.size > SENT_MAX) this.sent.delete(this.sent.keys().next().value as string);
    }
    await work;
  }

  /**
   * What these ids were pushed for no longer waits (answered elsewhere, expired, put away): the phones take their
   * pushes down. Only what a phone was really woken for is named: with none of that, nothing goes out. Never throws.
   */
  async clear(ids: string[], o: { badge: number }): Promise<void> {
    const waits = [...new Set(ids)].flatMap((id) => {
      const went = this.sent.get(id);
      this.sent.delete(id);
      return went ? [went] : [];
    });
    const relay = this.relay;
    if (!relay || !waits.length) return;
    const wires = (await Promise.all(waits)).filter((w): w is string => !!w);
    if (!wires.length || this.now() < this.noClearUntil) return;
    for (let at = 0; at < wires.length; at += CLEAR_MAX) {
      const part = wires.slice(at, at + CLEAR_MAX);
      const outs = await Promise.all(
        this.phones().map(async (r) => {
          const out = await relay.clear(r.push_handle, { ids: part, badge: o.badge });
          if (out === "gone") this.forget(r.id);
          return out;
        }),
      );
      if (outs.includes("unsupported")) {
        this.noClearUntil = this.now() + CLEAR_RETRY_MS;
        return;
      }
    }
  }

  /** The phones that turned pushes on. */
  private phones(): Array<{ id: string; push_handle: string }> {
    return this.db.prepare("select id, push_handle from devices where revoked = 0 and push_handle is not null").all() as Array<{ id: string; push_handle: string }>;
  }
}

/** The line the desktop app turns into a notification on this computer (src-tauri/src/notify.rs). Its `agent` is the
 * banner's second line: left out when the title already names the agent. */
export function desktopNotifyLine(note: PushNote, silent: boolean): string {
  return `${DESKTOP_NOTIFY_PREFIX}${JSON.stringify({ id: note.id, title: note.title, body: note.body, agent: note.agentName, path: note.path, silent, ...(note.ask ? { ask: note.ask } : {}) })}\n`;
}

/** The same banner for a desktop app whose window looks at this hub from another computer (the "banner.show" event). */
export function deskBanner(note: PushNote, silent: boolean): DeskBanner {
  return { id: note.id, title: note.title, body: note.body, ...(note.agentName ? { agent: note.agentName } : {}), path: note.path, silent };
}

/** Banners that have nothing to say any more (answered, read on another device): the app takes them down. */
export const DESKTOP_CLEAR_PREFIX = "\u001epiomio-clear ";
export function desktopClearLine(ids: string[]): string {
  return `${DESKTOP_CLEAR_PREFIX}${JSON.stringify({ ids })}\n`;
}

/** How many things wait for the person: the app's Dock badge and tray. */
export const DESKTOP_BADGE_PREFIX = "\u001epiomio-badge ";
export function desktopBadgeLine(count: number): string {
  return `${DESKTOP_BADGE_PREFIX}${JSON.stringify({ count })}\n`;
}
