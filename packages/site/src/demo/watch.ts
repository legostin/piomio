// Any part of the page can play a chapter in the live window at the top: it asks with an event, Stage listens.

import type { ChapterId } from "./protocol";

export const WATCH_EVENT = "piomio:watch";

/** `flow`: asked from a worked example, so on a phone the story it opens is the flows' chapters, not the day's. */
export interface WatchRequest {
  id: ChapterId;
  flow?: boolean;
}

export function watchInDemo(id: ChapterId, flow = false): void {
  window.dispatchEvent(new CustomEvent<WatchRequest>(WATCH_EVENT, { detail: { id, flow } }));
}
