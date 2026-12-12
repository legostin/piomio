// A chat's task line names a task by id. The page keeps the newest tasks loaded (state/app.ts); a line about an older
// one reads that task by itself, so old lines in a chat do not vanish.

import type { Task } from "@piomio/shared";

/**
 * The task a line names: from the loaded list, else the one read for this line. `fetch`: the list is in and does not
 * have it, and nobody read it yet.
 */
export function lineTask(list: readonly Task[] | null, older: ReadonlyMap<string, Task>, id: string): { task?: Task; fetch: boolean } {
  const task = list?.find((x) => x.id === id) ?? older.get(id);
  return { ...(task ? { task } : {}), fetch: !task && list !== null };
}
