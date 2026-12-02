// The "new" line in a dialog and the count on the button that leads to the latest message: what came from the others
// (an agent, the hub) after the last message the person has seen.

export interface Row {
  id: string;
  /** Written by the person here. */
  own: boolean;
  /** Drawn at all (a message of only hidden details is not). */
  shown: boolean;
  /** The hub counts it as unread while it is new: not the person's, finished, not quiet; drawn or not (Store.unreadCount). */
  counted: boolean;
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
 * A dialog opened with `unread` messages waiting, as the hub counts them (hidden ones too): the first of them that is
 * drawn, where the line goes, and the id of the message before it ("" when all of what is loaded is new). Undefined
 * with nothing unread, or nothing of it to draw.
 */
export function unreadStart<R extends Row>(rows: R[], unread: number): { seen: string; first: string } | undefined {
  if (unread <= 0) return undefined;
  // Where the unread ones begin: the `unread`-th counted row from the end, or the top when fewer are loaded.
  let from = 0;
  for (let i = rows.length - 1, left = unread; i >= 0; i--) {
    if (rows[i].counted && --left === 0) {
      from = i;
      break;
    }
  }
  const at = rows.findIndex((r, i) => i >= from && r.shown && !r.own);
  if (at < 0) return undefined;
  return { seen: at > 0 ? rows[at - 1].id : "", first: rows[at].id };
}
