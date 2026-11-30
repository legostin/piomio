// The thread buffer: the recent messages of the chats triggers watch, kept from the update stream on this machine.

import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ThreadBuffer, ensureFilled } from "../server/buffer.ts";
import type { TgClient, TgMessage } from "../server/client.ts";

const dir = () => mkdtempSync(join(tmpdir(), "tg-buffer-"));
const msg = (id: number, o: Partial<TgMessage> = {}): TgMessage => ({ id, chatId: "1", date: new Date(Date.UTC(2026, 10, 29, 10, 0, id)).toISOString(), out: false, sender: "Anna", text: `m${id}`, ...o });
const watched = (d: string, ...ids: string[]) => {
  const b = new ThreadBuffer(d, { writeDelayMs: 0 });
  b.watch(new Set(ids));
  return b;
};

describe("the thread buffer", () => {
  it("keeps the last 30 messages of a watched chat, both directions, newest first", () => {
    const b = watched(dir(), "1");
    for (let i = 1; i <= 35; i++) b.add("1", msg(i, { out: i === 33 }));
    const r = b.recent("1", 50);
    expect(r.length).toBe(30);
    expect(r[0].id).toBe(35);
    expect(r.at(-1)!.id).toBe(6);
    expect(r.find((m) => m.id === 33)!.out).toBe(true);
  });

  it("clips text to 1000 characters", () => {
    const b = watched(dir(), "1");
    b.add("1", msg(1, { text: "x".repeat(5000) }));
    expect(b.recent("1", 1)[0].text.length).toBe(1000);
  });

  it("ignores chats it does not watch, and deletes their files when unwatched", async () => {
    const d = dir();
    const b = watched(d, "1");
    b.add("2", msg(1, { chatId: "2" }));
    expect(b.recent("2", 5)).toEqual([]);
    b.add("1", msg(1));
    await b.flush();
    expect(existsSync(join(d, "threads", "1.json"))).toBe(true);
    b.watch(new Set());
    await b.flush();
    expect(existsSync(join(d, "threads", "1.json"))).toBe(false);
  });

  it("applies edits and deletions; a deletion without a chat looks in every chat but channels", () => {
    const b = watched(dir(), "1", "-1001");
    b.add("1", msg(1));
    b.add("1", msg(2));
    b.add("-1001", msg(2, { chatId: "-1001" }));
    b.edit("1", msg(1, { text: "changed" }));
    expect(b.recent("1", 5).find((m) => m.id === 1)!.text).toBe("changed");
    b.remove(undefined, [2]);
    expect(b.recent("1", 5).map((m) => m.id)).toEqual([1]);
    expect(b.recent("-1001", 5).map((m) => m.id)).toEqual([2]);
    b.remove("-1001", [2]);
    expect(b.recent("-1001", 5)).toEqual([]);
  });

  it("knows a reply to the person's own message", () => {
    const b = watched(dir(), "1");
    b.add("1", msg(7, { out: true }));
    b.add("1", msg(8));
    expect(b.replyToMe("1", 7)).toBe(true);
    expect(b.replyToMe("1", 8)).toBe(false);
    expect(b.replyToMe("1", undefined)).toBe(false);
  });

  it("keeps its messages over a restart, and fills again once, for what came while it was down", async () => {
    const d = dir();
    const b = watched(d, "1");
    b.add("1", msg(1));
    b.fill("1", [msg(3), msg(2)]);
    await b.flush();
    const again = watched(d, "1");
    expect(again.recent("1", 5).map((m) => m.id)).toEqual([3, 2, 1]);
    // Messages may have come while it was down: a page is not answered from it until it is filled again.
    expect(again.filled("1")).toBe(false);
    expect(again.page("1", 3)).toBeUndefined();
    let calls = 0;
    const tg = { history: async () => (calls++, [msg(5), msg(4), msg(3)]) } as unknown as TgClient;
    await ensureFilled(again, tg, "1");
    expect(calls).toBe(1);
    expect(again.recent("1", 5).map((m) => m.id)).toEqual([5, 4, 3, 2, 1]);
  });

  it("fills a chat once however many ask at the same time", async () => {
    const b = watched(dir(), "1");
    let calls = 0;
    const tg = { history: async () => (calls++, await new Promise((r) => setTimeout(r, 20)), [msg(1)]) } as unknown as TgClient;
    await Promise.all([ensureFilled(b, tg, "1"), ensureFilled(b, tg, "1"), ensureFilled(b, tg, "1")]);
    expect(calls).toBe(1);
  });

  it("refuses a chat id that is not a number", () => {
    const b = watched(dir(), "../x");
    b.add("../x", msg(1));
    expect(b.watching("../x")).toBe(false);
  });

  it("pages from what it keeps, and gives up when it cannot cover the page", () => {
    const b = watched(dir(), "1");
    expect(b.page("1", 5)).toBeUndefined(); // never filled
    b.fill("1", Array.from({ length: 30 }, (_, i) => msg(40 - i)));
    expect(b.page("1", 5)!.map((m) => m.id)).toEqual([40, 39, 38, 37, 36]);
    expect(b.page("1", 5, 20)!.map((m) => m.id)).toEqual([19, 18, 17, 16, 15]);
    expect(b.page("1", 10, 15)).toBeUndefined(); // only 4 kept before #15, and more may exist
    const whole = watched(dir(), "1");
    whole.fill("1", [msg(2), msg(1)]); // less than a full request: the chat has no more
    expect(whole.page("1", 10)!.map((m) => m.id)).toEqual([2, 1]);
    whole.add("1", msg(3, { text: "y".repeat(2000) }));
    expect(whole.page("1", 10)).toBeUndefined(); // a clipped message is read from Telegram whole
  });

  it("stops calling a chat whole once new messages pushed its oldest out", () => {
    const b = watched(dir(), "1");
    b.fill("1", [msg(2), msg(1)]); // the whole chat
    for (let id = 3; id <= 32; id++) b.add("1", msg(id)); // 30 newer: #1 and #2 leave the buffer
    expect(b.page("1", 5, 3)).toBeUndefined(); // older than #3 is in Telegram, not "nothing"
    expect(b.page("1", 5)!.map((m) => m.id)).toEqual([32, 31, 30, 29, 28]);
  });

  it("fills an empty chat with one history request, once", async () => {
    const b = watched(dir(), "1");
    let calls = 0;
    const tg = { history: async (_id: string, o: { limit: number }) => (calls++, expect(o.limit).toBe(30), [msg(2), msg(1)]) } as unknown as TgClient;
    await ensureFilled(b, tg, "1");
    await ensureFilled(b, tg, "1");
    expect(calls).toBe(1);
    expect(b.recent("1", 5).map((m) => m.id)).toEqual([2, 1]);
  });
});
