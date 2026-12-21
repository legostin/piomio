// Tasks a chat's lines name that the loaded list does not have (state/app.ts keeps the newest, and never a workflow
// step's own task): each is read once by its id. A change to one later arrives as "task.updated": it goes into the
// loaded list, and a step's task, which the list leaves out, is kept current here (changedOlderTask).

import type { Task } from "@piomio/shared";
import { api } from "../lib/api";
import { createStore } from "../lib/store";
import { withChange } from "../lib/task-line";

export const olderTasks = createStore<ReadonlyMap<string, Task>>(new Map());
const asked = new Set<string>();

/** Read one task by its id, once. A task that is gone (deleted) leaves its line empty, as before. */
export function readOlderTask(id: string): void {
  if (asked.has(id)) return;
  asked.add(id);
  api
    .get<Task>(`/api/tasks/${encodeURIComponent(id)}`)
    .then((task) => {
      // A change that came while this was read is the newer one: it stays.
      if (task?.id === id) olderTasks.set((m) => (m.has(id) ? withChange(m, task) : new Map(m).set(id, task)));
    })
    .catch(() => {});
}

/** A task the loaded list leaves out changed ("task.updated"): a line that names it shows its new state. */
export function changedOlderTask(task: Task): void {
  // Asked for and not read yet: the change is what the line shows, and the read keeps it unless it is newer.
  if (asked.has(task.id) && !olderTasks.get().has(task.id)) olderTasks.set((m) => new Map(m).set(task.id, task));
  else olderTasks.set((m) => withChange(m, task));
}
