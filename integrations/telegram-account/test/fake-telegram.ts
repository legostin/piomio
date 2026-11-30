// A fake Telegram for the tests: a client of the same shape as the real one (server/client.ts), run inside the
// plugin's process (TELEGRAM_ACCOUNT_TEST_CLIENT names this file). What the account holds comes from a fixture file;
// the test drives what Telegram would do (the code is scanned, a message arrives, the session is ended elsewhere)
// and looks at what the plugin did (what it sent, whether it signed out) through a small control server on
// 127.0.0.1, whose port is written beside the fixture.

import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { FileTooLarge, RateLimited } from "../server/client.ts";
import type { TgChat, TgClient, TgClientFactory, TgMessage } from "../server/client.ts";

export interface FakeMessage extends TgMessage {
  /** The attachment's bytes, base64. */
  file?: string;
}

export interface Fixture {
  account: { id: string; name: string; username?: string };
  /** Two-step verification, when the account has it. */
  password?: string;
  chats: TgChat[];
  messages: Record<string, FakeMessage[]>;
  /** Session keys Telegram still knows. */
  sessions: string[];
}

interface State {
  fixture: Fixture;
  sent: Array<{ chatId: string; text?: string; file?: string; caption?: string; replyTo?: number }>;
  loggedOut: number;
  /** How many clients are open now. */
  open: number;
  scan?: () => void;
  passwords: string[];
  /** How many search requests Telegram got. */
  searches: number;
  /** How many times a chat's messages were asked for. */
  histories: number;
  /** Telegram refuses to give messages: "wait this many seconds". */
  flood?: number;
  /** It refuses the list of chats too. */
  floodList?: boolean;
  /** The list of chats takes this long. */
  slowList?: number;
  /** The list is still loading: only this many of the most recent chats are known without waiting. */
  partial?: number;
  /** A chat's messages take this long. */
  slowHistory?: number;
  onMessage: Set<(m: TgMessage, chat: TgChat) => void>;
  onEdit: Set<(m: TgMessage, chat: TgChat) => void>;
  onDelete: Set<(chatId: string | undefined, ids: number[]) => void>;
  onSignedOut: Set<() => void>;
  nextId: number;
}

const file = process.env.TELEGRAM_ACCOUNT_TEST_FIXTURE!;
const state: State = { fixture: JSON.parse(readFileSync(file, "utf8")), sent: [], loggedOut: 0, open: 0, passwords: [], searches: 0, histories: 0, onMessage: new Set(), onEdit: new Set(), onDelete: new Set(), onSignedOut: new Set(), nextId: 9000 };

const body = (req: import("node:http").IncomingMessage) =>
  new Promise<any>((resolve) => {
    let text = "";
    req.on("data", (c) => (text += c));
    req.on("end", () => resolve(text ? JSON.parse(text) : {}));
  });

const control = createServer(async (req, res) => {
  const send = (v: unknown) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(v));
  const b = await body(req);
  switch (req.url) {
    case "/scan":
      state.scan?.();
      return send({ ok: !!state.scan });
    case "/incoming": {
      const chat = state.fixture.chats.find((c) => c.id === b.chatId)!;
      const m: TgMessage = { id: state.nextId++, chatId: chat.id, date: new Date().toISOString(), out: false, sender: "Someone", text: "", ...b.message };
      (state.fixture.messages[chat.id] ??= []).push(m);
      if (!m.out) chat.unread = (chat.unread ?? 0) + 1;
      for (const cb of state.onMessage) cb(m, chat);
      return send({ id: m.id });
    }
    case "/edit": {
      const chat = state.fixture.chats.find((c) => c.id === b.chatId)!;
      const m = (state.fixture.messages[chat.id] ?? []).find((x) => x.id === b.id)!;
      m.text = b.text;
      for (const cb of state.onEdit) cb({ ...m }, chat);
      return send({ ok: true });
    }
    case "/delete": {
      // A deletion as Telegram sends it: the chat named only for channels and supergroups.
      for (const list of Object.values(state.fixture.messages)) for (let i = list.length - 1; i >= 0; i--) if (b.ids.includes(list[i].id) && (!b.chatId || list[i].chatId === b.chatId)) list.splice(i, 1);
      for (const cb of state.onDelete) cb(b.chatId ?? undefined, b.ids);
      return send({ ok: true });
    }
    case "/flood":
      state.flood = b.seconds || undefined;
      state.floodList = !!b.seconds && b.list === true;
      return send({ ok: true });
    case "/partial":
      state.partial = b.count || undefined;
      return send({ ok: true });
    case "/slow":
      state.slowList = b.ms || undefined;
      state.slowHistory = b.history || undefined;
      return send({ ok: true });
    case "/revoke":
      state.fixture.sessions = [];
      for (const cb of [...state.onSignedOut]) cb();
      return send({ ok: true });
    case "/state":
      return send({ sent: state.sent, loggedOut: state.loggedOut, open: state.open, sessions: state.fixture.sessions, passwords: state.passwords, searches: state.searches, histories: state.histories });
    default:
      res.writeHead(404).end();
  }
});
control.unref();
control.listen(0, "127.0.0.1", () => writeFileSync(`${file}.port`, String((control.address() as any).port)));

const factory: TgClientFactory = () => {
  let closed = false;
  const offs: Array<() => void> = [];
  state.open++;
  const chatById = (id: string) => state.fixture.chats.find((c) => c.id === id);
  const sorted = (chatId: string) => [...(state.fixture.messages[chatId] ?? [])].sort((a, b) => b.id - a.id);
  const strip = ({ file: _file, ...m }: FakeMessage): TgMessage => m;
  /** As Telegram does: each chat comes with its last message. */
  const listed = (limit: number): TgChat[] =>
    state.fixture.chats.slice(0, limit).map((c) => {
      const last = sorted(c.id)[0];
      return last ? { lastMessageAt: last.date, ...c, last: strip(last) } : c;
    });
  const client: TgClient = {
    async resume(session) {
      return state.fixture.sessions.includes(session) ? state.fixture.account : undefined;
    },
    async signInQr(h) {
      h.onUrl("tg://login?token=fake-token-1", new Date(Date.now() + 30_000));
      await new Promise<void>((resolve, reject) => {
        state.scan = resolve;
        h.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
      state.scan = undefined;
      h.onScanned();
      if (state.fixture.password) {
        for (let wrong = false; ; wrong = true) {
          const given = await h.password(wrong);
          state.passwords.push(given);
          if (given === state.fixture.password) break;
        }
      }
      return state.fixture.account;
    },
    async exportSession() {
      const s = `session-${state.fixture.sessions.length + 1}`;
      state.fixture.sessions.push(s);
      return s;
    },
    async logOut() {
      state.loggedOut++;
      state.fixture.sessions = [];
    },
    async close() {
      if (closed) return;
      closed = true;
      state.open--;
      for (const off of offs) off();
    },
    async chats(limit) {
      if (state.slowList) await new Promise((r) => setTimeout(r, state.slowList));
      if (state.flood && state.floodList) throw new RateLimited(state.flood);
      return listed(limit);
    },
    async recentChats() {
      if (state.flood && state.floodList) throw new RateLimited(state.flood);
      return state.partial ? { chats: listed(state.partial), complete: false } : { chats: listed(Infinity), complete: true };
    },
    async chat(ref) {
      const name = ref.replace(/^@/, "").toLowerCase();
      return state.fixture.chats.find((c) => c.id === ref || c.username?.toLowerCase() === name);
    },
    async history(chatId, { limit, beforeId }) {
      state.histories++;
      if (state.slowHistory) await new Promise((r) => setTimeout(r, state.slowHistory));
      if (state.flood) throw new RateLimited(state.flood);
      return sorted(chatId).filter((m) => !beforeId || m.id < beforeId).slice(0, limit).map(strip);
    },
    async search(query, { chatId, limit, from }) {
      const all = chatId ? sorted(chatId) : Object.keys(state.fixture.messages).flatMap(sorted).sort((a, b) => b.date.localeCompare(a.date));
      const hits = all.filter((m) => m.text.toLowerCase().includes(query.toLowerCase()));
      const at = typeof from === "number" ? from : 0;
      state.searches++;
      return { messages: hits.slice(at, at + limit).map(strip), ...(at + limit < hits.length ? { next: at + limit } : {}) };
    },
    async download(chatId, messageId, maxBytes) {
      const m = (state.fixture.messages[chatId] ?? []).find((x) => x.id === messageId);
      if (!m?.media || !m.file) return undefined;
      const data = Buffer.from(m.file, "base64");
      if ((m.media.size ?? data.length) > maxBytes) throw new FileTooLarge(m.media.size ?? data.length);
      return { data, fileName: m.media.fileName ?? `file-${messageId}`, ...(m.media.mime ? { mime: m.media.mime } : {}) };
    },
    async sendText(chatId, text, o) {
      if (!chatById(chatId)) throw new Error("PEER_ID_INVALID");
      state.sent.push({ chatId, text, ...(o?.replyTo ? { replyTo: o.replyTo } : {}) });
      return { id: state.nextId++, chatId, date: new Date().toISOString(), out: true, text };
    },
    async sendFile(chatId, f, o) {
      state.sent.push({ chatId, file: f.fileName, ...(o?.caption ? { caption: o.caption } : {}), ...(o?.replyTo ? { replyTo: o.replyTo } : {}) });
      return { id: state.nextId++, chatId, date: new Date().toISOString(), out: true, text: o?.caption ?? "" };
    },
    onMessage(cb) {
      state.onMessage.add(cb);
      const off = () => state.onMessage.delete(cb);
      offs.push(off);
      return off;
    },
    onEdit(cb) {
      state.onEdit.add(cb);
      const off = () => state.onEdit.delete(cb);
      offs.push(off);
      return off;
    },
    onDelete(cb) {
      state.onDelete.add(cb);
      const off = () => state.onDelete.delete(cb);
      offs.push(off);
      return off;
    },
    onSignedOut(cb) {
      state.onSignedOut.add(cb);
      const off = () => state.onSignedOut.delete(cb);
      offs.push(off);
      return off;
    },
  };
  return client;
};

export default factory;
