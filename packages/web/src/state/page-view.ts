// The page (one an agent made) opened from outside a chat: a favorite's tile. It shows over everything, like one
// opened from its card (pages/chat/PageCard.tsx PageViewer); components/OpenedPage.tsx draws it.

import { createStore } from "../lib/store";

export const openedPage = createStore<string | null>(null);

export function openPage(id: string): void {
  openedPage.set(id);
}

export function closePage(): void {
  openedPage.set(null);
}
