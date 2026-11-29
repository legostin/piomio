// The update stream into the thread buffer: every new, edited and deleted message of a watched chat, both directions,
// before anyone else hears of it (a trigger's signal then sees the conversation with the new message in it). Which
// chats are watched is what the live subscriptions want, narrowed to the chats open to agents; a chat the person
// closes, and everything when the account is signed out, leaves the buffer.

import { canRead } from "./access.ts";
import type { Account } from "./account.ts";
import type { ThreadBuffer } from "./buffer.ts";
import type { TgChat, TgClient, TgMessage } from "./client.ts";

type Listener = (m: TgMessage, chat: TgChat, tg: TgClient) => void;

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
  private wanted = new Map<string, ReadonlySet<string>>();
  private refreshing = Promise.resolve();

  constructor(account: Account, buffer: ThreadBuffer, log: (msg: string) => void) {
    this.account = account;
    this.buffer = buffer;
    this.log = log;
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
  want(subscriptionId: string, chatIds: ReadonlySet<string> | undefined): void {
    if (chatIds?.size) this.wanted.set(subscriptionId, chatIds);
    else this.wanted.delete(subscriptionId);
    this.refresh();
  }

  /** The watched set again: what is wanted and open to agents. Resolves once applied. */
  refresh(): Promise<void> {
    this.refreshing = this.refreshing.then(async () => {
      if (GONE.has(this.account.status().state)) return this.buffer.clear();
      if (!this.account.connected) return; // resuming, locked: what is kept stays until it is known again
      const tg = this.account.client();
      const ids = new Set<string>();
      for (const set of this.wanted.values()) for (const id of set) ids.add(id);
      const open = new Set<string>();
      for (const id of ids) {
        try {
          const chat = await tg.chat(id);
          if (chat && canRead(this.account.access, chat)) open.add(id);
        } catch (e: any) {
          // Not known now: kept as it is until the next look.
          if (this.buffer.watching(id)) open.add(id);
          this.log(`telegram-account: chat ${id} could not be looked up for the buffer: ${e?.message ?? e}`);
        }
      }
      this.buffer.watch(open);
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
        this.buffer.add(chat.id, m);
        for (const cb of this.listeners) cb(m, chat, tg);
      }),
      tg.onEdit((m, chat) => this.buffer.edit(chat.id, m)),
      tg.onDelete((chatId, ids) => this.buffer.remove(chatId, ids)),
    );
  }
}
