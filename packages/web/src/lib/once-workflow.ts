// A workflow made for one task alone (an agent's own stages): what the task page saves to the project when the person
// wants it again — its name, rounds and stages, none of the run's progress.

import type { WorkflowRun, WorkflowStage } from "@piomio/shared/workflows";

export function onceToSave(run: WorkflowRun): { name: string; maxRounds: number; stages: WorkflowStage[] } {
  return { name: run.name, maxRounds: run.maxRounds, stages: structuredClone(run.stages) };
}
