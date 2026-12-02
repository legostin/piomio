import { describe, expect, it } from "vitest";
import type { Message } from "@piomio/shared";
import { caretShare, isLongPaste, lastOwnText, LONG_PASTE_CHARS, LONG_PASTE_LINES } from "./composer.ts";

const msg = (role: Message["role"], text: string, extra: Partial<Message> = {}): Message =>
  ({ id: `${role}-${text}`, conversationId: "c", role, parts: text ? [{ type: "text", text }] : [], status: "complete", createdAt: "2026-12-02T10:00:00.000Z", ...extra }) as Message;

describe("the composer's rules", () => {
  it("Up brings back the person's own last message with words", () => {
    expect(lastOwnText([msg("user", "first"), msg("assistant", "ok"), msg("user", "  second  "), msg("assistant", "done")])).toBe("second");
    expect(lastOwnText([msg("assistant", "hello")])).toBeUndefined();
  });

  it("skips a teammate's line in the thread and a message of files only", () => {
    expect(lastOwnText([msg("user", "mine"), msg("user", "from a teammate", { agentId: "dev" }), msg("user", "")])).toBe("mine");
  });

  it("a long pasted text travels as a file, a short one stays in the field", () => {
    expect(isLongPaste("a few words\nand a second line")).toBe(false);
    expect(isLongPaste("x".repeat(LONG_PASTE_CHARS - 1))).toBe(false);
    expect(isLongPaste("x".repeat(LONG_PASTE_CHARS))).toBe(true);
    expect(isLongPaste(Array.from({ length: LONG_PASTE_LINES - 1 }, () => "line").join("\n"))).toBe(false);
    expect(isLongPaste(Array.from({ length: LONG_PASTE_LINES }, () => "line").join("\n"))).toBe(true);
  });

  it("the caret's share of the field follows the line being typed", () => {
    expect(caretShare("", 0, 600)).toBe(0);
    expect(caretShare("first line\nab", 13, 600, 10)).toBeCloseTo(20 / 600);
    // A line longer than the field wraps: the caret starts from the left again.
    expect(caretShare("x".repeat(70), 70, 600, 10)).toBeCloseTo(100 / 600);
    expect(caretShare("abc", 3, 0)).toBe(0);
  });
});
