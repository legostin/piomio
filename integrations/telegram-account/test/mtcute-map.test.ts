// How the real client turns mtcute's objects into the integration's plain data: mentions, and the chat of a deletion.

import { describe, expect, it } from "vitest";
import { deletedChatId, messageOf } from "../server/mtcute.ts";

const base = { id: 5, chat: { id: 42 }, date: new Date("2026-11-29T10:00:00Z"), isOutgoing: false, text: "hi @me", sender: { displayName: "Anna" } };

describe("the mtcute mapping", () => {
  it("marks a message that mentions the person, and leaves the flag out otherwise", () => {
    expect(messageOf({ ...base, isMention: true }).mentioned).toBe(true);
    expect("mentioned" in messageOf({ ...base, isMention: false })).toBe(false);
  });

  it("names the channel of a deletion by its marked id, and no chat for a private one", () => {
    expect(deletedChatId({ channelId: 1234567890, messageIds: [1] })).toBe("-1001234567890");
    expect(deletedChatId({ channelId: null, messageIds: [1] })).toBeUndefined();
  });
});
