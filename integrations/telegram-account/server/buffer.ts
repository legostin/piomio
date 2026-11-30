// The thread buffer: the recent messages (both directions) of the chats triggers watch, kept from the update stream so
// that a trigger's quick check and the agent's reading need no request to Telegram. One JSON file per chat under the
// plugin's own folder: it stays on this machine (the plugin's storage would replicate it to every hub), and a chat
// that is no longer watched, or no longer open to agents, loses its file.

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MediaKind, TgClient, TgMessage } from "./client.ts";

export interface KeptMessage {
  id: number;
  date: string;
  out: boolean;
  sender?: string;
  text: string;
  replyTo?: number;
  attachment?: MediaKind;
  /** Its text was cut to the buffer's bound: a page that holds it is read from Telegram, whole. */
  clipped?: true;
}

interface Thread {
  /** Oldest first. */
  messages: KeptMessage[];
  /** Filled from the chat's history once since it was watched: what came before the stream is there too. */
  filled: boolean;
  /** The fill brought less than a full request: nothing older exists. */
  whole?: boolean;
}

/** A chat id as a file name: Telegram's marked ids only. */
const CHAT_ID = /^-?\d{1,20}$/;
/** How many messages one history request brings for an empty chat. */
export const FILL = 30;

export class ThreadBuffer {
  private dir: string;
  private keep: number;
  private textMax: number;
  private writeDelayMs: number;
  private threads = new Map<string, Thread>();
  private dirty = new Map<string, NodeJS.Timeout>();

  constructor(dir: string, o: { keep?: number; textMax?: number; writeDelayMs?: number } = {}) {
    this.dir = join(dir, "threads");
    this.keep = o.keep ?? 30;
    this.textMax = o.textMax ?? 1000;
    this.writeDelayMs = o.writeDelayMs ?? 1000;
  }

  /** Keep only these chats: the others are forgotten and their files deleted. */
  watch(chatIds: ReadonlySet<string>): void {
    const ids = new Set([...chatIds].filter((id) => CHAT_ID.test(id)));
    for (const id of [...this.threads.keys()]) if (!ids.has(id)) this.drop(id);
    if (existsSync(this.dir)) for (const f of readdirSync(this.dir)) if (f.endsWith(".json") && !ids.has(f.slice(0, -5))) rmSync(join(this.dir, f), { force: true });
    for (const id of ids) if (!this.threads.has(id)) this.threads.set(id, this.load(id));
  }

  /** Watch one more chat (a new chat whose first message just came). */
  include(chatId: string): void {
    if (CHAT_ID.test(chatId) && !this.threads.has(chatId)) this.threads.set(chatId, this.load(chatId));
  }

  /** The chats watched now. */
  watched(): string[] {
    return [...this.threads.keys()];
  }

  watching(chatId: string): boolean {
    return this.threads.has(chatId);
  }

  add(chatId: string, m: TgMessage): void {
    const t = this.threads.get(chatId);
    if (!t || t.messages.some((x) => x.id === m.id)) return;
    t.messages.push(this.kept(m));
    t.messages.sort((a, b) => a.id - b.id);
    this.trim(t);
    this.touch(chatId);
  }

  edit(chatId: string, m: TgMessage): void {
    const t = this.threads.get(chatId);
    const at = t?.messages.findIndex((x) => x.id === m.id) ?? -1;
    if (!t || at < 0) return;
    t.messages[at] = this.kept(m);
    this.touch(chatId);
  }

  /** Telegram names the chat of a deletion only for channels and supergroups; otherwise every other chat is looked in. */
  remove(chatId: string | undefined, ids: number[]): void {
    const gone = new Set(ids);
    for (const [id, t] of this.threads) {
      if (chatId ? id !== chatId : id.startsWith("-100")) continue;
      const before = t.messages.length;
      t.messages = t.messages.filter((m) => !gone.has(m.id));
      if (t.messages.length !== before) this.touch(id);
    }
  }

  filled(chatId: string): boolean {
    return this.threads.get(chatId)?.filled ?? false;
  }

  fill(chatId: string, newestFirst: TgMessage[]): void {
    const t = this.threads.get(chatId);
    if (!t) return;
    t.filled = true;
    if (newestFirst.length < FILL) t.whole = true;
    for (const m of newestFirst) if (!t.messages.some((x) => x.id === m.id)) t.messages.push(this.kept(m));
    t.messages.sort((a, b) => a.id - b.id);
    this.trim(t);
    this.touch(chatId);
  }

  /** Down to the bound: once the oldest leave, the chat is no longer held from its start. */
  private trim(t: Thread): void {
    if (t.messages.length <= this.keep) return;
    t.messages.splice(0, t.messages.length - this.keep);
    delete t.whole;
  }

  /** The newest `n`, newest first. */
  recent(chatId: string, n: number): KeptMessage[] {
    const t = this.threads.get(chatId);
    return t ? t.messages.slice(-Math.max(0, n)).reverse() : [];
  }

  /**
   * A page as a read of Telegram would give it (newest first, `limit` of them, older than `beforeId`), when the buffer
   * holds all of it unclipped; undefined when Telegram has to be asked.
   */
  page(chatId: string, limit: number, beforeId?: number): KeptMessage[] | undefined {
    const t = this.threads.get(chatId);
    if (!t?.filled) return undefined;
    const older = t.messages.filter((m) => beforeId === undefined || m.id < beforeId).reverse();
    const page = older.slice(0, limit);
    if (page.length < limit && !t.whole) return undefined;
    return page.some((m) => m.clipped) ? undefined : page;
  }

  /** `replyTo` is one of the person's own messages kept in the chat. */
  replyToMe(chatId: string, replyTo: number | undefined): boolean {
    if (replyTo === undefined) return false;
    return !!this.threads.get(chatId)?.messages.some((m) => m.id === replyTo && m.out);
  }

  drop(chatId: string): void {
    clearTimeout(this.dirty.get(chatId));
    this.dirty.delete(chatId);
    this.threads.delete(chatId);
    if (CHAT_ID.test(chatId)) rmSync(this.file(chatId), { force: true });
  }

  clear(): void {
    for (const id of [...this.threads.keys()]) this.drop(id);
    rmSync(this.dir, { recursive: true, force: true });
  }

  /** Pending writes, now. */
  async flush(): Promise<void> {
    for (const id of [...this.dirty.keys()]) this.write(id);
  }

  private kept(m: TgMessage): KeptMessage {
    return {
      id: m.id,
      date: m.date,
      out: m.out,
      ...(m.sender ? { sender: m.sender } : {}),
      text: m.text.length > this.textMax ? m.text.slice(0, this.textMax) : m.text,
      ...(m.replyTo !== undefined ? { replyTo: m.replyTo } : {}),
      ...(m.media ? { attachment: m.media.kind } : {}),
      ...(m.text.length > this.textMax ? { clipped: true as const } : {}),
    };
  }

  private file(chatId: string): string {
    return join(this.dir, `${chatId}.json`);
  }

  private load(chatId: string): Thread {
    try {
      const v = JSON.parse(readFileSync(this.file(chatId), "utf8"));
      // Not filled: what came while the plugin was down is not in it (the stream does not bring it back), so the
      // first need fills it again, once, and the two are merged.
      if (v && Array.isArray(v.messages)) return { messages: v.messages.slice(-this.keep), filled: false };
    } catch {
      // No file yet, or one that cannot be read: the chat starts empty and is filled again.
    }
    return { messages: [], filled: false };
  }

  private touch(chatId: string): void {
    if (this.dirty.has(chatId)) return;
    const timer = setTimeout(() => this.write(chatId), this.writeDelayMs);
    timer.unref?.();
    this.dirty.set(chatId, timer);
  }

  private write(chatId: string): void {
    clearTimeout(this.dirty.get(chatId));
    this.dirty.delete(chatId);
    const t = this.threads.get(chatId);
    if (!t) return;
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(this.file(chatId), JSON.stringify(t));
  }
}

/** A kept message as the client's own shape, for the lines the tools write. */
export function asMessage(chatId: string, m: KeptMessage): TgMessage {
  return {
    id: m.id,
    chatId,
    date: m.date,
    out: m.out,
    ...(m.sender ? { sender: m.sender } : {}),
    text: m.text,
    ...(m.replyTo !== undefined ? { replyTo: m.replyTo } : {}),
    ...(m.attachment ? { media: { kind: m.attachment } } : {}),
  };
}

/** Fills under way, by buffer and chat: who asks meanwhile waits for the same one. */
const filling = new WeakMap<ThreadBuffer, Map<string, Promise<void>>>();

/** A watched chat with nothing from before the stream: one history request, once, however many ask at a time. */
export async function ensureFilled(buf: ThreadBuffer, tg: TgClient, chatId: string): Promise<void> {
  if (!buf.watching(chatId) || buf.filled(chatId)) return;
  const going = filling.get(buf) ?? new Map<string, Promise<void>>();
  filling.set(buf, going);
  const already = going.get(chatId);
  if (already) return already;
  const work = (async () => buf.fill(chatId, await tg.history(chatId, { limit: FILL })))().finally(() => going.delete(chatId));
  going.set(chatId, work);
  return work;
}
