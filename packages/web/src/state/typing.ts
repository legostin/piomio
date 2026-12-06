// Where the person is typing right now: the conversation and the caret's place on the screen. The face in the dialog's
// header looks there (AgentHeader); a moment after the last key it looks back.

import { createStore } from "../lib/store";

export interface Typing {
  conversationId: string;
  /** The caret, in viewport pixels (roughly: the end of the line being typed). */
  x: number;
  y: number;
}

export const typing = createStore<Typing | null>(null);

/** How long the face keeps looking after the last key. */
const LINGER_MS = 1400;
let timer: ReturnType<typeof setTimeout> | undefined;

export function noteTyping(at: Typing): void {
  typing.set(at);
  clearTimeout(timer);
  timer = setTimeout(() => typing.set(null), LINGER_MS);
}

export function stopTyping(conversationId: string): void {
  if (typing.get()?.conversationId !== conversationId) return;
  clearTimeout(timer);
  typing.set(null);
}

/**
 * Where a face at (`fx`, `fy`) turns its eyes to look at (`x`, `y`): a shift in the avatar's own 40-unit box, at most
 * `reach` units. A point right on the face moves nothing.
 */
export function lookToward(fx: number, fy: number, x: number, y: number, reach = 4): { x: number; y: number } {
  const dx = x - fx;
  const dy = y - fy;
  const d = Math.hypot(dx, dy);
  if (d < 1) return { x: 0, y: 0 };
  return { x: Math.round((dx / d) * reach * 100) / 100, y: Math.round((dy / d) * reach * 100) / 100 };
}
