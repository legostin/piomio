// The "new" line in a dialog and the count on the button that leads to the latest message: what came from the others
// (an agent, the hub) after the last message the person has seen.

export interface Row {
  id: string;
  /** Written by the person here. */
  own: boolean;
  /** Drawn at all (a message of only hidden details is not). */
  shown: boolean;
}

/**
 * The rows after `seen` that count as new: shown, and not the person's own. `seen`: the id of the last message seen at
 * the bottom, "" for "nothing yet" (everything counts); an id that is gone (history was reloaded) counts nothing.
 */
export function newSince<R extends Row>(rows: R[], seen: string | undefined): R[] {
  if (seen === undefined) return [];
  const from = seen === "" ? 0 : rows.findIndex((r) => r.id === seen) + 1;
  if (seen !== "" && from === 0) return [];
  return rows.slice(from).filter((r) => r.shown && !r.own);
}

/**
 * A dialog opened with `unread` messages waiting: the id of the last message seen before them ("" when all of what is
 * loaded is new), and the first unread one, where the line goes. Undefined with nothing unread.
 */
export function unreadStart<R extends Row>(rows: R[], unread: number): { seen: string; first: string } | undefined {
  if (unread <= 0) return undefined;
  const theirs = rows.filter((r) => r.shown && !r.own);
  const first = theirs[Math.max(0, theirs.length - unread)];
  if (!first) return undefined;
  const at = rows.findIndex((r) => r.id === first.id);
  return { seen: at > 0 ? rows[at - 1].id : "", first: first.id };
}
