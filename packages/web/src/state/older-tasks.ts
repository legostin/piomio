// Tasks a chat's lines name that are older than the loaded list (state/app.ts keeps the newest): each is read once by
// its id. A change to one later arrives as "task.updated", which puts it in the loaded list, and the line takes that.

import type { Task } from "@piomio/shared";
import { api } from "../lib/api";
import { createStore } from "../lib/store";

export const olderTasks = createStore<ReadonlyMap<string, Task>>(new Map());
const asked = new Set<string>();

/** Read one task by its id, once. A task that is gone (deleted) leaves its line empty, as before. */
export function readOlderTask(id: string): void {
  if (asked.has(id)) return;
  asked.add(id);
  api
    .get<Task>(`/api/tasks/${encodeURIComponent(id)}`)
    .then((task) => {
      if (task?.id === id) olderTasks.set((m) => new Map(m).set(id, task));
    })
    .catch(() => {});
}
