// Which messages of the person's Telegram start a trigger: rules per kind of chat and per chat, mentions, muted chats.

import { describe, expect, it } from "vitest";
import { passes, ruleFor, rulesOf } from "../server/rules.ts";
import type { TgChat } from "../server/client.ts";

const ANNA: TgChat = { id: "501", kind: "private", title: "Anna" };
const WORK: TgChat = { id: "-100", kind: "group", title: "Work" };
const NOISY: TgChat = { id: "-200", kind: "group", title: "Noisy", muted: true };
const NEWS: TgChat = { id: "-300", kind: "channel", title: "News" };
const plain = { mentioned: false, replyToMe: false };

describe("chat rules", () => {
  it("keeps today's meaning without kinds", () => {
    const r = rulesOf({});
    for (const c of [ANNA, WORK, NOISY, NEWS]) expect(passes(r, c, plain)).toBe(true);
  });

  it("lets a group through only when the person is mentioned or replied to", () => {
    const r = rulesOf({ kinds: { private: "all", group: "mentions", channel: "off", bot: "off" } });
    expect(passes(r, WORK, plain)).toBe(false);
    expect(passes(r, WORK, { mentioned: true, replyToMe: false })).toBe(true);
    expect(passes(r, WORK, { mentioned: false, replyToMe: true })).toBe(true);
    expect(passes(r, NEWS, { mentioned: true, replyToMe: true })).toBe(false);
  });

  it("a single chat's rule wins over its kind", () => {
    const r = rulesOf({ kinds: { private: "all" }, chats: { "501": "off", "-100": "all" } });
    expect(passes(r, ANNA, plain)).toBe(false);
    expect(passes(r, WORK, plain)).toBe(true);
    expect(ruleFor(r, ANNA)).toBe("off");
  });

  it("skips muted chats for \"all\" but not for a mention", () => {
    const r = rulesOf({ kinds: { group: "all" }, muted: "skip" });
    expect(passes(r, NOISY, plain)).toBe(false);
    expect(passes(r, NOISY, { mentioned: true, replyToMe: false })).toBe(true);
    expect(passes(rulesOf({ kinds: { group: "all" }, muted: "include" }), NOISY, plain)).toBe(true);
  });

  it("a kind left out of kinds is off, and muted chats are skipped by default with kinds", () => {
    const r = rulesOf({ kinds: { private: "all" } });
    expect(passes(r, WORK, { mentioned: true, replyToMe: false })).toBe(false);
    expect(r.muted).toBe("skip");
  });

  it("passes the one chat of the old chat config alone", () => {
    const r = rulesOf({ chat: "501" });
    expect(passes(r, ANNA, plain)).toBe(true);
    expect(passes(r, WORK, { mentioned: true, replyToMe: true })).toBe(false);
  });
});
