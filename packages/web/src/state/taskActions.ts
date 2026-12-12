// Deleting tasks on the hub: one from its menu, many from the Tasks page's "Earlier" row. Each call updates the lists
// itself (the hub's "task.deleted" events come too, but not always first).

import { api } from "../lib/api";
import { forgetTask } from "./app";

/**
 * A task that is over, gone for good with its thread. `gone` runs once the hub has deleted it, before the lists forget
 * it (to leave its page first).
 */
export async function deleteTask(task: { id: string; conversationId: string; projectId?: string }, gone?: () => void): Promise<void> {
  await api.del(`/api/tasks/${encodeURIComponent(task.id)}`);
  gone?.();
  forgetTask(task);
}

/** Many at once: each goes on its own; the ones that stay come back with the reason. */
export async function deleteTasks(list: Array<{ id: string; conversationId: string; projectId?: string }>): Promise<{ deleted: string[]; kept: Array<{ id: string; error: string }> }> {
  const r = await api.post<{ deleted: string[]; kept: Array<{ id: string; error: string }> }>("/api/tasks/delete", { ids: list.map((x) => x.id) });
  for (const task of list) if (r.deleted.includes(task.id)) forgetTask(task);
  return r;
}
