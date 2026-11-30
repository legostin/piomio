// The update stream into the thread buffer: every new, edited and deleted message of a watched chat, both directions,
// before anyone else hears of it (a trigger's signal then sees the conversation with the new message in it). Which
// chats are watched is what the live subscriptions want, narrowed to the chats open to agents; a chat the person
// closes, and everything when the account is signed out, leaves the buffer.

import { canRead } from "./access.ts";
import type { Account } from "./account.ts";
import type { ThreadBuffer } from "./buffer.ts";
import type { TgChat, TgClient, TgMessage } from "./client.ts";

type Listener = (m: TgMessage, chat: TgChat, tg: TgClient) => void;
/** A chat one subscription wants kept (its rules let something through there). */
export type Wanted = (chat: TgChat) => boolean;

/** States in which the account's session is gone for good: what was kept from it goes too. */
const GONE = new Set(["signed-out", "revoked"]);

export class ThreadFeed {
  private account: Account;
  readonly buffer: ThreadBuffer;
  private log: (msg: string) => void;
  private attachedTo?: TgClient;
  private offs: Array<() => void> = [];
  private listeners = new Set<Listener>();
  /** What each subscription wants watched, by its id. */
  private wanted = new Map<string, Wanted>();
  private refreshing = Promise.resolve();
  private onClosed: (chatId: string) => void;

  /** `onClosed`: a watched chat was closed to agents (its buffer is gone). */
  constructor(account: Account, buffer: ThreadBuffer, log: (msg: string) => void, onClosed: (chatId: string) => void = () => {}) {
    this.account = account;
    this.buffer = buffer;
    this.log = log;
    this.onClosed = onClosed;
    account.onChange(() => {
      this.attach();
      this.refresh();
    });
    this.attach();
  }

  /** New messages of every chat, after the buffer took them. Returns the unsubscribe. */
  onMessage(cb: Listener): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** The chats one subscription wants kept (undefined: none any more). */
  want(subscriptionId: string, wanted: Wanted | undefined): void {
    if (wanted) this.wanted.set(subscriptionId, wanted);
    else this.wanted.delete(subscriptionId);
    void this.refresh();
  }

  private wants(chat: TgChat): boolean {
    if (!canRead(this.account.access, chat)) return false;
    for (const w of this.wanted.values()) if (w(chat)) return true;
    return false;
  }

  /** The watched set again: what is wanted and open to agents. Resolves once applied. */
  refresh(): Promise<void> {
    this.refreshing = this.refreshing.then(async () => {
      if (GONE.has(this.account.status().state)) return this.buffer.clear();
      if (!this.account.connected) return; // resuming, locked: what is kept stays until it is known again
      const tg = this.account.client();
      let chats: TgChat[];
      let complete: boolean;
      try {
        // The chats known now: no request waits for the whole list (a chat that writes later joins on its message).
        ({ chats, complete } = await tg.recentChats());
      } catch (e: any) {
        this.log(`telegram-account: the chats could not be looked at for the buffer: ${e?.message ?? e}`);
        return;
      }
      const keep = new Set(chats.filter((c) => this.wants(c)).map((c) => c.id));
      // While the list still loads, a watched chat not in it yet is not known to be gone: it stays.
      if (!complete) {
        const known = new Set(chats.map((c) => c.id));
        for (const id of this.buffer.watched()) if (!known.has(id)) keep.add(id);
      }
      const closed = chats.filter((c) => this.buffer.watching(c.id) && !canRead(this.account.access, c)).map((c) => c.id);
      this.buffer.watch(keep);
      for (const id of closed) this.onClosed(id);
    });
    return this.refreshing;
  }

  private attach(): void {
    if (!this.account.connected) {
      for (const off of this.offs.splice(0)) off();
      this.attachedTo = undefined;
      return;
    }
    const tg = this.account.client();
    if (tg === this.attachedTo) return;
    for (const off of this.offs.splice(0)) off();
    this.attachedTo = tg;
    this.offs.push(
      tg.onMessage((m, chat) => {
        if (!this.buffer.watching(chat.id) && this.wants(chat)) this.buffer.include(chat.id);
        this.buffer.add(chat.id, m);
        for (const cb of this.listeners) cb(m, chat, tg);
      }),
      tg.onEdit((m, chat) => this.buffer.edit(chat.id, m)),
      tg.onDelete((chatId, ids) => this.buffer.remove(chatId, ids)),
    );
  }
}
