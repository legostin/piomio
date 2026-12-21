// A project's workflows, its tasks' runs through them and its Info panel, as the hub serves them (the Contracts table
// of docs/superpowers/specs/2026-12-06-project-workflows-design.md). What comes back updates the open project the
// same way the hub's events do (state/projects.ts onProjectEvent).

import type { Project, Task } from "@piomio/shared";
import type { ProjectMeta, ProjectStats, Workflow } from "@piomio/shared/workflows";
import { api } from "../lib/api";
import { createStore } from "../lib/store";
import { onProjectEvent } from "./projects";

export interface WorkflowTemplate {
  id: string;
  name: string;
  description: string;
  workflow: Workflow;
}

export interface ProjectInfo {
  project: Project;
  /** What the hub found in the repository (version, remote, forge, stack, last commit); the person's own values win. */
  detected: ProjectMeta & { lastCommit?: { sha: string; subject: string; at: string } };
  stats: { working: number; needsYou: number; done: number; failed: number };
  /** A project of many repositories: each one as it says of itself, and the files at its folder outside them. */
  repos?: Array<{ path: string; detected: ProjectInfo["detected"] }>;
  loose?: string[];
}

/** What the project's folder holds now (a look, nothing changes). */
export function rescanProject(id: string): Promise<{ repos: Array<{ path: string; baseBranch: string; remote: boolean }>; loose: string[] }> {
  return api.post(`/api/projects/${enc(id)}/rescan`, {});
}

/** The repositories in a new merge order; `switch`: a project of one repository becomes one of all its folder holds. */
export async function setProjectRepos(id: string, order: string[], o: { switch?: boolean } = {}): Promise<Project> {
  return updated(await api.post<Project>(`/api/projects/${enc(id)}/repos`, { order, ...(o.switch ? { switch: true } : {}) }));
}

export type FlowAction = "rework" | "retry" | "skip" | "approve" | "finish";

const enc = encodeURIComponent;

export const workflowTemplates = createStore<WorkflowTemplate[] | null>(null);

let templatesFor: string | undefined;
/** The gallery's templates, made for a project (its remote and its run commands). */
export async function loadTemplates(projectId: string): Promise<WorkflowTemplate[]> {
  if (templatesFor !== projectId) workflowTemplates.set(null);
  templatesFor = projectId;
  const list = await api.get<WorkflowTemplate[]>(`/api/workflow-templates?project=${enc(projectId)}`);
  if (templatesFor === projectId) workflowTemplates.set(list);
  return list;
}

function updated(p: Project): Project {
  onProjectEvent({ type: "project.updated", data: p });
  return p;
}

function taskUpdated(t: Task): Task {
  if (t.projectId) onProjectEvent({ type: "task.updated", data: t });
  return t;
}

/** Saves a workflow: a new one (no id yet) is added, one with an id replaces its old self. */
export async function saveWorkflow(projectId: string, w: Workflow): Promise<Project> {
  if (!w.id) {
    const { id: _none, ...body } = w;
    return updated(await api.post<Project>(`/api/projects/${enc(projectId)}/workflows`, body));
  }
  return updated(await api.put<Project>(`/api/projects/${enc(projectId)}/workflows/${enc(w.id)}`, w));
}

export async function deleteWorkflow(projectId: string, id: string): Promise<Project> {
  return updated(await api.del<Project>(`/api/projects/${enc(projectId)}/workflows/${enc(id)}`));
}

/** The person's words about a workflow → the hub's quick model's version of it (checked, not saved). */
export function draftWorkflow(projectId: string, text: string, workflow?: Workflow): Promise<{ workflow: Workflow; said?: string }> {
  return api.post(`/api/projects/${enc(projectId)}/workflows/draft`, { text, ...(workflow ? { workflow } : {}) });
}

/** A task from the project page's composer. */
export async function startProjectTask(projectId: string, body: { goal: string; title?: string; workflow?: string; agent?: string }): Promise<Task> {
  return taskUpdated(await api.post<Task>(`/api/projects/${enc(projectId)}/tasks`, body));
}

/** The person's say on a task's run: back to rework (with a note), retry, skip, approve a gate, finish now. */
export async function flowAction(taskId: string, action: FlowAction, opts: { node?: string; note?: string } = {}): Promise<Task> {
  return taskUpdated(await api.post<Task>(`/api/tasks/${enc(taskId)}/flow`, { action, ...opts }));
}

/** The person's word to a task stopped at its budget: go on with `usd` more (the budget's own step when none), or stay stopped. */
export async function answerBudget(taskId: string, action: "extend" | "stop", usd?: number): Promise<Task> {
  return taskUpdated(await api.post<Task>(`/api/tasks/${enc(taskId)}/budget`, { action, ...(usd !== undefined ? { usd } : {}) }));
}

/** The person's word on a choice the coder left to them: `answer` (an option or their own words), none for "as assumed"; `decision` "all" confirms every open one. */
export async function answerDecision(taskId: string, decision: string, answer?: string): Promise<Task> {
  return taskUpdated(await api.post<Task>(`/api/tasks/${enc(taskId)}/decisions/${enc(decision)}`, answer ? { answer } : {}));
}

export async function cancelTask(taskId: string): Promise<void> {
  const t = await api.post<Task | { error: string }>(`/api/tasks/${enc(taskId)}/cancel`, {});
  if (t && "id" in t) taskUpdated(t);
}

/** A task tried again as a whole (one with no workflow: a workflow's task is retried step by step). */
export async function retryTask(taskId: string): Promise<void> {
  const t = await api.post<Task | { error: string }>(`/api/tasks/${enc(taskId)}/retry`, {});
  if (t && "id" in t) taskUpdated(t);
}

export function getTask(id: string): Promise<Task> {
  return api.get<Task>(`/api/tasks/${enc(id)}`);
}

export function projectInfo(id: string): Promise<ProjectInfo> {
  return api.get<ProjectInfo>(`/api/projects/${enc(id)}/info`);
}

/** How the project's work went over the last `days` (30 when left out): its finished tasks in numbers, and by who ran what. */
export function projectStats(id: string, days?: number): Promise<ProjectStats> {
  return api.get<ProjectStats>(`/api/projects/${enc(id)}/stats${days ? `?days=${days}` : ""}`);
}

export type ProjectPatch = Partial<Pick<Project, "name" | "description" | "instructions" | "meta" | "agents" | "baseBranch">>;

export async function patchProject(id: string, patch: ProjectPatch): Promise<Project> {
  return updated(await api.patch<Project>(`/api/projects/${enc(id)}`, patch));
}
