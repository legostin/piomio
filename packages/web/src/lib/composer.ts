// Small rules of the composer, kept apart so they can be tested: what the Up arrow brings back, when pasted text is
// long enough to travel as a file, and where on a line the caret roughly is.

import type { Message } from "@piomio/shared";

/** The person's own latest message with words in it (not a teammate writing in a thread): what Up brings back. */
export function lastOwnText(messages: Message[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "user" || m.agentId) continue;
    const text = m.parts
      .flatMap((p) => (p.type === "text" ? [p.text] : []))
      .join("\n")
      .trim();
    if (text) return text;
  }
  return undefined;
}

/** Pasted text from this size on is attached as a file instead of filling the field. */
export const LONG_PASTE_CHARS = 4000;
export const LONG_PASTE_LINES = 60;

export function isLongPaste(text: string): boolean {
  if (text.length >= LONG_PASTE_CHARS) return true;
  let lines = 1;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) if (++lines >= LONG_PASTE_LINES) return true;
  return false;
}

/**
 * How far along its line the caret is, 0…1 of the field's width: the characters since the last line break, wrapped at
 * the field's width. Rough on purpose (no measuring): it only tells a face where to look.
 */
export function caretShare(text: string, caret: number, fieldWidth: number, charWidth = 7.4): number {
  if (fieldWidth <= 0) return 0;
  const line = text.slice(text.lastIndexOf("\n", Math.max(0, caret - 1)) + 1, caret);
  const px = line.length * charWidth;
  return Math.min(1, (px % fieldWidth) / fieldWidth);
}
