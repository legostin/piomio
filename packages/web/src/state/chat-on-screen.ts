// The chats the person is looking at. For plugins (ui.chat.current()): a live view open over a chat asks whose it is
// (the browser's Teach is a lesson for that agent). For the hub (presence, state/app.ts) and the floating "waiting"
// card: what comes into a chat on screen needs no banner. Every chat view says it is here (ChatView), and a page that
// knows whose dialog it shows says so too; a split view puts two of them here at once.

import { useEffect } from "react";
import type { ChatOnScreen } from "@piomio/ui";
import { createStore, useStore } from "../lib/store";

/** Everything that said it shows a chat, in the order it came. */
const shown: ChatOnScreen[] = [];

/** The conversations on screen, each once, the latest last. */
export const chatsShown = createStore<string[]>([]);

function changed(): void {
  const ids = [...new Set(shown.map((c) => c.conversationId))];
  const now = chatsShown.get();
  if (ids.length !== now.length || ids.some((id, i) => id !== now[i])) chatsShown.set(ids);
}

/** The chat shown last. Its page may name the agent whose dialog it is while its view names only the chat: the fuller one. */
export const chatOnScreen = (): ChatOnScreen | undefined => {
  const last = shown[shown.length - 1];
  if (!last) return undefined;
  for (let i = shown.length - 1; i >= 0; i--) if (shown[i].conversationId === last.conversationId && shown[i].agentId) return shown[i];
  return last;
};

/** A chat came on screen; the function returned is for when it leaves (a chat shown since then stays). */
export function showChat(chat: ChatOnScreen): () => void {
  shown.push(chat);
  changed();
  return () => {
    const i = shown.indexOf(chat);
    if (i < 0) return;
    shown.splice(i, 1);
    changed();
  };
}

/** While the page is mounted its chat is on screen. `agentId`: the agent whose own dialog it is. */
export function useChatOnScreen(conversationId: string | undefined, agentId?: string): void {
  useEffect(() => (conversationId ? showChat({ conversationId, ...(agentId ? { agentId } : {}) }) : undefined), [conversationId, agentId]);
}

/** The conversations on screen now. */
export const useChatsShown = (): string[] => useStore(chatsShown);
