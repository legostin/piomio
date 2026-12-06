// The Projects tab: the projects (made and set up in the chat with an agent), one project's tasks and terminals, and
// how its tasks are grouped for the person: what needs them, what works, what waits in line, what is over.

import type { FolderCheck, Project, Task, TerminalInfo } from "@piomio/shared";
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

/** The projects in the list, and those in the archive (the latest archived first). */
export function splitProjects(list: readonly Project[]): { active: Project[]; archived: Project[] } {
  return {
    active: list.filter((p) => !p.archivedAt),
    archived: list.filter((p) => p.archivedAt).sort((a, b) => b.archivedAt!.localeCompare(a.archivedAt!)),
  };
}

export const isArchived = (p: Pick<Project, "archivedAt">): boolean => !!p.archivedAt;

/** New shell tabs: commands on on the project's computer, and the project not in the archive (it is read only). */
export const canOpenShell = (v: Pick<ProjectView, "project" | "shell">): boolean => v.shell && !isArchived(v.project);

export interface FolderList {
  machine: string;
  path: string;
  parent?: string;
  entries: Array<{ name: string; path: string; repo: boolean; projectId?: string }>;
}

const q = (o: Record<string, string | undefined>) =>
  Object.entries(o)
    .flatMap(([k, v]) => (v ? [`${k}=${encodeURIComponent(v)}`] : []))
    .join("&");

/** The subfolders of one folder on a computer (the add sheet's picker). */
export function listFolders(machine: string, path?: string): Promise<FolderList> {
  return api.get<FolderList>(`/api/projects/folders?${q({ machine, path })}`);
}

/** What adding a folder would do: as it is, made a repository, allowed first on its computer, or why not. */
export function checkFolder(machine: string, path: string): Promise<FolderCheck> {
  return api.get<FolderCheck>(`/api/projects/check?${q({ machine, path })}`);
}

export async function addProject(o: { machine: string; path: string; name?: string; init?: boolean; allow?: boolean }): Promise<Project> {
  const p = await api.post<Project>("/api/projects", o);
  projects.set((list) => (list ? upsert(list, p) : [p]));
  return p;
}

export interface ArchiveSummary {
  atWork: number;
  worktrees: number;
  branches: number;
  unmerged: number;
  reachable: boolean;
}

export function archiveSummary(id: string): Promise<ArchiveSummary> {
  return api.get<ArchiveSummary>(`/api/projects/${encodeURIComponent(id)}/archive-summary`);
}

export async function archiveProject(id: string, removeFiles: boolean): Promise<Project> {
  const p = await api.post<Project>(`/api/projects/${encodeURIComponent(id)}/archive`, { removeFiles });
  onProjectEvent({ type: "project.updated", data: p });
  return p;
}

export async function restoreProject(id: string): Promise<Project> {
  const p = await api.post<Project>(`/api/projects/${encodeURIComponent(id)}/restore`, {});
  onProjectEvent({ type: "project.updated", data: p });
  return p;
}

export async function deleteProject(id: string, forgetFolder: boolean): Promise<void> {
  await api.del(`/api/projects/${encodeURIComponent(id)}${forgetFolder ? "?forgetFolder=1" : ""}`);
  onProjectEvent({ type: "project.removed", data: { id } });
}

/** A shell tab in a task's worktree: a plain shell, or one of the project's run commands. */
export function openShell(taskId: string, command?: string): Promise<TerminalInfo> {
  return api.post<TerminalInfo>("/api/terminals", { taskId, ...(command ? { command } : {}) });
}

/** The hub's events for the tab (state/app.ts passes them on). */
export function onProjectEvent(
  e: { type: "project.updated"; data: Project } | { type: "project.removed"; data: { id: string } } | { type: "terminal.updated"; data: TerminalInfo } | { type: "task.updated"; data: Task },
): void {
  const v = projectView.get();
  if (e.type === "project.removed") {
    projects.set((list) => (list ? list.filter((p) => p.id !== e.data.id) : list));
    if (v?.project.id === e.data.id) projectView.set(null);
    return;
  }
  if (e.type === "project.updated") {
    projects.set((list) => (list ? upsert(list, e.data) : list));
    if (v?.project.id === e.data.id) projectView.set({ ...v, project: e.data });
    return;
  }
  if (!v) return;
  if (e.type === "terminal.updated" && e.data.projectId === v.project.id) projectView.set({ ...v, terminals: upsert(v.terminals, e.data) });
  if (e.type === "task.updated" && e.data.projectId === v.project.id) projectView.set({ ...v, tasks: upsert(v.tasks, e.data) });
}
