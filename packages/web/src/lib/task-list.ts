// The Tasks page's list, the part that only computes: what is shown at once and what waits behind "Earlier".

/** Finished tasks stay in sight this long after their last change. */
export const EARLIER_DAYS = 30;

/**
 * A list (newest first) cut in two: what is going on or changed lately, and finished tasks older than that. Work that
 * is still open is never "earlier", whatever its age.
 */
export function splitEarlier<T extends { status: string; updatedAt: string }>(tasks: readonly T[], active: readonly string[], now = Date.now(), days = EARLIER_DAYS): { recent: T[]; earlier: T[] } {
  const edge = now - days * 86_400_000;
  const recent: T[] = [];
  const earlier: T[] = [];
  for (const task of tasks) (active.includes(task.status) || !(Date.parse(task.updatedAt) < edge) ? recent : earlier).push(task);
  return { recent, earlier };
}
