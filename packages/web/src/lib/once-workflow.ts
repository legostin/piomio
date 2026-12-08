// A workflow made for one task alone (an agent's own stages): what the task page saves to the project when the person
// wants it again — its name, rounds and stages, none of the run's progress.

import { QUICK_WORKFLOW, type Workflow, type WorkflowRun, type WorkflowStage } from "@piomio/shared/workflows";

export function onceToSave(run: WorkflowRun): { name: string; maxRounds: number; stages: WorkflowStage[] } {
  return { name: run.name, maxRounds: run.maxRounds, stages: structuredClone(run.stages) };
}

/**
 * What "Save to project" saves, in order. A one-off never becomes the project's default: a project still on Quick (no
 * workflows of its own) gets Quick saved first as its default, so tasks that name no workflow keep coding.
 */
export function onceSaves(project: { workflows?: Workflow[] }, run: WorkflowRun): Workflow[] {
  const once: Workflow = { id: "", ...onceToSave(run) };
  return project.workflows?.length ? [once] : [{ ...structuredClone(QUICK_WORKFLOW), id: "", isDefault: true }, once];
}
