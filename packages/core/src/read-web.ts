// "Read any site" for one task (docs/superpowers/specs/2026-12-13-read-any-site-design.md). The person grants it on a
// network or link card, in their own words (task_read_web) or from the task's line; its sessions then reach any public
// host with no card (egress.ts readWeb) and fetch any page whose address carries no data (gateway egressGiven). The
// person's own network, the vault and actions still ask.
import type { ApprovalVia, Task } from "@piomio/shared";
import type { Store } from "./store.ts";
import type { AuditLog } from "./audit.ts";
import type { EventBus } from "./bus.ts";

export function setReadWeb(d: { store: Store; audit: AuditLog; bus: EventBus }, taskId: string, on: boolean, via: ApprovalVia | "api" | "tool"): Task | undefined {
  if (!d.store.getTask(taskId)) return undefined;
  const task = d.store.updateTask(taskId, { readWeb: on });
  d.audit.append("user", "task.read_web", taskId, { on, via });
  return task;
}
