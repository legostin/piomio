// The Projects tab: the projects (made and set up in the chat with an agent), one project's tasks and terminals, and
// how its tasks are grouped for the person: what needs them, what works, what waits in line, what is over.

import type { Project, Task, TerminalInfo } from "@piomio/shared";
import { createStore } from "../lib/store";
import { api } from "../lib/api";

export type ProjectGroup = "needsYou" | "working" | "queued" | "done";
export const PROJECT_GROUPS: readonly ProjectGroup[] = ["needsYou", "working", "queued", "done"];

export function groupOf(t: Task): ProjectGroup {
  if (t.status === "running") return "working";
  if (t.status === "queued") return "queued";
  if (t.status === "done" || t.status === "cancelled") return "done";
  // A question, a card, a pause, a failure: the person decides.
  return "needsYou";
}

export function groupTasks(tasks: readonly Task[]): Record<ProjectGroup, Task[]> {
  const out: Record<ProjectGroup, Task[]> = { needsYou: [], working: [], queued: [], done: [] };
  for (const t of [...tasks].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) out[groupOf(t)].push(t);
  return out;
}

export interface ProjectView {
  project: Project;
  tasks: Task[];
  terminals: TerminalInfo[];
  /** Shell tabs can open: commands are on on the project's computer. */
  shell: boolean;
}

export const projects = createStore<Project[] | null>(null);
/** The project open in the tab, kept current by the hub's events. */
export const projectView = createStore<ProjectView | null>(null);

const upsert = <T extends { id: string }>(list: T[], item: T): T[] => (list.some((x) => x.id === item.id) ? list.map((x) => (x.id === item.id ? item : x)) : [...list, item]);

export async function refreshProjects(): Promise<Project[]> {
  const list = await api.get<Project[]>("/api/projects");
  projects.set(list);
  return list;
}

export function ensureProjects(): void {
  if (!projects.get()) void refreshProjects().catch(() => {});
}

export async function loadProject(id: string): Promise<ProjectView> {
  const v = await api.get<ProjectView>(`/api/projects/${encodeURIComponent(id)}`);
  projectView.set(v);
  return v;
}

/** A shell tab in a task's worktree: a plain shell, or one of the project's run commands. */
export function openShell(taskId: string, command?: string): Promise<TerminalInfo> {
  return api.post<TerminalInfo>("/api/terminals", { taskId, ...(command ? { command } : {}) });
}

/** The hub's events for the tab (state/app.ts passes them on). */
export function onProjectEvent(e: { type: "project.updated"; data: Project } | { type: "terminal.updated"; data: TerminalInfo } | { type: "task.updated"; data: Task }): void {
  const v = projectView.get();
  if (e.type === "project.updated") {
    projects.set((list) => (list ? upsert(list, e.data) : list));
    if (v?.project.id === e.data.id) projectView.set({ ...v, project: e.data });
    return;
  }
  if (!v) return;
  if (e.type === "terminal.updated" && e.data.projectId === v.project.id) projectView.set({ ...v, terminals: upsert(v.terminals, e.data) });
  if (e.type === "task.updated" && e.data.projectId === v.project.id) projectView.set({ ...v, tasks: upsert(v.tasks, e.data) });
}
