// Where the person was reading in each chat, for as long as the page lives: switching to another chat and back opens
// the first one at the same message, not at its end. A chat read to its end has no place to keep.

/** The message at the top of the view, and how far its top stood from the view's top (negative: partly above it). */
export interface Place {
  messageId: string;
  offset: number;
}

const places = new Map<string, Place>();

/** Leaving a chat: its place when the person read above the end, nothing when they were at the end. */
export function keepPlace(conversationId: string, place: Place | undefined): void {
  if (place) places.set(conversationId, place);
  else places.delete(conversationId);
}

export function placeOf(conversationId: string): Place | undefined {
  return places.get(conversationId);
}

/**
 * The place of a view: the first message that is on screen (`rows` in the order shown, positions from the view's
 * top). Undefined when no message is.
 */
export function placeAmong(rows: ReadonlyArray<{ id: string; top: number; bottom: number }>): Place | undefined {
  const first = rows.find((r) => r.bottom > 1);
  return first ? { messageId: first.id, offset: Math.round(first.top) } : undefined;
}

/** The place of a scrolling chat, read from the page. */
export function placeIn(scroller: HTMLElement): Place | undefined {
  const view = scroller.getBoundingClientRect().top;
  const rows: Array<{ id: string; top: number; bottom: number }> = [];
  for (const el of scroller.querySelectorAll<HTMLElement>("[data-message-id]")) {
    const r = el.getBoundingClientRect();
    rows.push({ id: el.dataset.messageId ?? "", top: r.top - view, bottom: r.bottom - view });
    // The rest is below it.
    if (r.bottom - view > 1) break;
  }
  return placeAmong(rows);
}

/** Puts the view back at a kept place. False when its message is not on the page (the chat opens at its end then). */
export function goToPlace(scroller: HTMLElement, place: Place): boolean {
  const el = scroller.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(place.messageId)}"]`);
  if (!el) return false;
  scroller.scrollTop += el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - place.offset;
  return true;
}

/** Signing out, and tests. */
export function forgetPlaces(): void {
  places.clear();
}
