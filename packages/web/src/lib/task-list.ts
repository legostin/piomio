// The Tasks page's list, the part that only computes: what is shown at once, what waits behind "Show more" and
// behind "Earlier". How its tasks are grouped is lib/agent-tasks.ts.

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

/**
 * The Tasks page's finished group (newest first), folded in two steps: the latest `few` at once, the rest of the last
 * month behind "Show N more" (`all`: it was pressed), and what finished before that behind "Earlier" (`earlier`: it
 * was opened). `more` and `behind` are how many each of those rows still hides; "Earlier" is offered once nothing of
 * the last month is hidden. `old`: what "Delete them" beside it takes. A search (`searching`) shows every match.
 */
export function foldOver<T extends { status: string; updatedAt: string }>(
  over: readonly T[],
  o: { few: number; all?: boolean; earlier?: boolean; searching?: boolean; active: readonly string[]; now?: number },
): { rows: T[]; more: number; behind: number; old: T[] } {
  if (o.searching) return { rows: [...over], more: 0, behind: 0, old: [] };
  const cut = splitEarlier(over, o.active, o.now);
  if (!o.all && cut.recent.length > o.few) return { rows: cut.recent.slice(0, o.few), more: cut.recent.length - o.few, behind: 0, old: [] };
  return o.earlier ? { rows: [...cut.recent, ...cut.earlier], more: 0, behind: 0, old: cut.earlier } : { rows: cut.recent, more: 0, behind: cut.earlier.length, old: cut.earlier };
}

/** "Delete" is offered for a task that is over (the hub refuses the rest); a workflow's step goes with its task. */
export function canDelete(task: { status: string; kind?: string }, active: readonly string[]): boolean {
  return !active.includes(task.status) && task.kind !== "stage";
}

/**
 * A list without a deleted task; the tasks it started stay and no longer point at it. The same list when the task
 * was not in it and nothing pointed at it.
 */
export function withoutTask<T extends { id: string; parentTaskId?: string; parentConversationId?: string }>(list: T[], gone: { id: string; conversationId: string }): T[] {
  let changed = false;
  const out: T[] = [];
  for (const task of list) {
    if (task.id === gone.id) {
      changed = true;
      continue;
    }
    if (task.parentTaskId !== gone.id && task.parentConversationId !== gone.conversationId) {
      out.push(task);
      continue;
    }
    changed = true;
    const { parentTaskId, parentConversationId, ...rest } = task;
    out.push({
      ...rest,
      ...(parentTaskId !== undefined && parentTaskId !== gone.id ? { parentTaskId } : {}),
      ...(parentConversationId !== undefined && parentConversationId !== gone.conversationId ? { parentConversationId } : {}),
    } as T);
  }
  return changed ? out : list;
}

/** What POST /api/tasks/delete answered, as the person is told: how many went, how many stayed and why the first one did. */
export function manyDeleted(r: { deleted: string[]; kept: Array<{ id: string; error: string }> }): { deleted: number; kept: number; why?: string } {
  return { deleted: r.deleted.length, kept: r.kept.length, ...(r.kept[0] ? { why: r.kept[0].error } : {}) };
}
