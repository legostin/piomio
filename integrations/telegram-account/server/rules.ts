// Which messages of the person's Telegram start a trigger: a rule per kind of chat and per chat ("all", only when the
// person is mentioned or replied to, or never), and whether muted chats count. A subscription without `kinds` keeps
// the old meaning: every message of every open chat (or of its one `chat`). Whether a chat is open to agents at all is
// asked separately (access.ts), and wins.

import { CHAT_KINDS } from "./access.ts";
import type { ChatKind, TgChat } from "./client.ts";

export type ChatRule = "all" | "mentions" | "off";
export const CHAT_RULES: readonly ChatRule[] = ["all", "mentions", "off"];

export interface ChatRules {
  kinds: Record<ChatKind, ChatRule>;
  chats: Record<string, ChatRule>;
  muted: "skip" | "include";
  /** The old `chat` config: this chat alone. */
  only?: string;
}

const isRule = (v: unknown): v is ChatRule => CHAT_RULES.includes(v as ChatRule);

/** A subscription's config as rules; what it does not say well is left at its default. */
export function rulesOf(config: Record<string, unknown>): ChatRules {
  const only = typeof config.chat === "string" && config.chat.trim() ? config.chat.trim() : undefined;
  const given = config.kinds && typeof config.kinds === "object" ? (config.kinds as Record<string, unknown>) : undefined;
  const kinds = Object.fromEntries(CHAT_KINDS.map((k) => [k, given ? (isRule(given[k]) ? given[k] : "off") : "all"])) as Record<ChatKind, ChatRule>;
  const chats: Record<string, ChatRule> = {};
  if (config.chats && typeof config.chats === "object") for (const [id, v] of Object.entries(config.chats as Record<string, unknown>)) if (/^-?\d{1,20}$/.test(id) && isRule(v)) chats[id] = v;
  const muted = config.muted === "skip" || config.muted === "include" ? config.muted : given ? "skip" : "include";
  return { kinds, chats, muted, ...(only ? { only } : {}) };
}

export function ruleFor(r: ChatRules, chat: TgChat): ChatRule {
  if (r.only !== undefined) return chat.id === r.only ? "all" : "off";
  return r.chats[chat.id] ?? r.kinds[chat.kind];
}

/** A message starts the trigger: its chat's rule lets it through. A mention passes in a muted chat too. */
export function passes(r: ChatRules, chat: TgChat, m: { mentioned: boolean; replyToMe: boolean }): boolean {
  const rule = ruleFor(r, chat);
  if (rule === "off") return false;
  const forMe = m.mentioned || m.replyToMe;
  if (rule === "mentions") return forMe;
  return forMe || !(chat.muted && r.muted === "skip");
}
