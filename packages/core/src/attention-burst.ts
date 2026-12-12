// Bursts: one task (or one turn) that asks for several approvals in a row tells the person once, not once per card.
// The first card goes out at once, as always. What the same task asks within the next BURST_MS is held; when that
// time is up, a single follower goes out as itself, several go out as one note ("3 more requests from <agent>").
// The list of what waits shows every card either way. Used for the devices' banners and pushes and for the channels'
// approval messages (app.ts), each with its own Bursts.

import type { AttentionItem } from "@piomio/shared";
import type { PushNote } from "./push.ts";

/** How long after a card the same task's next cards are folded into one note. */
export const BURST_MS = 20_000;

export class Bursts<T> {
  private open = new Map<string, { held: T[]; timer: NodeJS.Timeout }>();
  private windowMs: () => number;
  private flush: (held: T[]) => void;

  /** `flush`: the followers of a burst whose time is up (never empty). `windowMs` is read when a burst opens. */
  constructor(o: { windowMs?: () => number; flush: (held: T[]) => void }) {
    this.windowMs = o.windowMs ?? (() => BURST_MS);
    this.flush = o.flush;
  }

  /** True: tell of it now (it opens a burst for `key`). False: it is held and comes with the burst's flush. */
  take(key: string, item: T): boolean {
    const cur = this.open.get(key);
    if (cur) {
      cur.held.push(item);
      return false;
    }
    const entry = {
      held: [] as T[],
      timer: setTimeout(() => {
        this.open.delete(key);
        if (entry.held.length) this.flush(entry.held);
      }, this.windowMs()),
    };
    entry.timer.unref?.();
    this.open.set(key, entry);
    return true;
  }

  /** Nothing held is told any more (the hub stops, or stops leading): the cards still wait in the list. */
  stop(): void {
    for (const e of this.open.values()) clearTimeout(e.timer);
    this.open.clear();
  }
}

/** One note for several cards of a burst: the agent on top, how many more below. It opens where they were asked. */
export function burstNote(items: AttentionItem[], agentName: (id: string) => string, body: string): PushNote {
  const first = items[0]!;
  return {
    id: `burst:${first.id}`,
    // A plain banner: it answers nothing in place, it opens the chat with the cards.
    kind: "question",
    title: agentName(first.agentId),
    body,
    agentId: first.agentId,
    ...(first.taskId ? { taskId: first.taskId } : {}),
    conversationId: first.conversationId,
    path: first.path,
  };
}

/** How long a burst's note is kept for the phones that ask what a push was about. */
const NOTE_KEPT_MS = 24 * 60 * 60_000;

/** The notes that spoke for several cards: what a push with that id says, and which banner goes once its cards did. */
export class BurstNotes {
  private notes = new Map<string, { note: PushNote; items: Set<string>; at: number }>();

  add(note: PushNote, items: AttentionItem[]): void {
    const now = Date.now();
    for (const [id, n] of this.notes) if (now - n.at > NOTE_KEPT_MS) this.notes.delete(id);
    this.notes.set(note.id, { note, items: new Set(items.map((i) => i.id)), at: now });
  }

  get(id: string): PushNote | undefined {
    return this.notes.get(id)?.note;
  }

  /** Items left the list: the ids of the notes that have no card left to speak for (their banners go). */
  left(itemIds: string[]): string[] {
    const out: string[] = [];
    for (const [id, n] of this.notes) {
      const before = n.items.size;
      for (const i of itemIds) n.items.delete(i);
      // Its words are kept for a phone that asks late; its banner goes once.
      if (before && !n.items.size) out.push(id);
    }
    return out;
  }
}
