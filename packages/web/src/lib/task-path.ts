// Where the app shows a task: the one rule every link to a task follows. A project's task opens on its page in the
// project (its workflow, its review); a workflow step's own task (kind "stage") opens that page on the step; any
// other task opens as its conversation. "/tasks/:id" stays an address for all of them: the page there moves a
// project's task to its place (pages/TaskDetail.tsx), so a link made from an id alone still lands right.

export interface TaskPlace {
  id: string;
  projectId?: string;
  kind?: string;
  parentTaskId?: string;
}

const enc = encodeURIComponent;

export function taskPath(task: TaskPlace): string {
  if (!task.projectId) return `/tasks/${enc(task.id)}`;
  if (task.kind === "stage" && task.parentTaskId) return `/projects/${enc(task.projectId)}/${enc(task.parentTaskId)}?step=${enc(task.id)}`;
  return `/projects/${enc(task.projectId)}/${enc(task.id)}`;
}

/** The link to a task known by its id: by the rule when the task is at hand, else its plain address. */
export function taskHref(id: string, known: readonly TaskPlace[] | null | undefined): string {
  return taskPath(known?.find((x) => x.id === id) ?? { id });
}

/** The workflow node a step's task ran as (`?step=<task id>` on a project task's page). */
export function stepNode(jobs: Record<string, { taskId?: string }> | undefined, step: string | null | undefined): string | undefined {
  if (!jobs || !step) return undefined;
  return Object.keys(jobs).find((id) => jobs[id].taskId === step);
}

/** Tasks as the lists show them: a workflow step's own task is part of its project task, never a row of its own. */
export function listed<T extends { kind?: string }>(task: T): boolean {
  return task.kind !== "stage";
}
