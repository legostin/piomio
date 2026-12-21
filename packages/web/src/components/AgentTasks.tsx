// An agent's tasks in the pane beside its chat: what it handed out and what it does itself, each with how it goes —
// what waits for the person first, then what works (with its live step), what waits in line, and the latest that are
// over. A row opens the task where the app shows it: a project's task on its page in the project. Which tasks these
// are and how they are grouped is lib/agent-tasks.ts.

import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { FolderGit2 } from "lucide-react";
import type { AgentDef, Task } from "@piomio/shared";
import { useStore } from "../lib/store";
import { AGENT_TASK_GROUPS, agentTaskGroup, agentTasks, groupAgentTasks, OVER_SHOWN, type AgentTaskGroup } from "../lib/agent-tasks";
import { relativeTime, taskStatus } from "../lib/format";
import { taskPath } from "../lib/task-path";
import { agents, ensureTasks, tasks, team } from "../state/app";
import { ensureProjects, projects } from "../state/projects";
import { openPanel } from "../state/panel";
import { stepText, useWork } from "../pages/chat/LiveStep";
import { AgentAvatar } from "./AgentAvatar";
import { cx } from "./ui";
import { t, type MessageKey } from "../i18n";

const GROUP_TITLE: Record<AgentTaskGroup, MessageKey> = {
  needsYou: "agentTasks.group.needsYou",
  working: "agentTasks.group.working",
  queued: "agentTasks.group.queued",
  over: "agentTasks.group.over",
};

/** The agent's tasks as the pane lists them, kept current by the task list. */
export function useAgentTasks(agentId: string | undefined): Task[] {
  const list = useStore(tasks);
  const members = useStore(team);
  useEffect(() => ensureTasks(), []);
  const dialogId = members?.find((m) => m.agentId === agentId)?.conversationId;
  return useMemo(() => (agentId ? agentTasks(list ?? [], agentId, dialogId) : []), [list, agentId, dialogId]);
}

export function AgentTasks({ agentId, name, onOpen }: { agentId: string; name: string; /** A task was opened (the pane steps aside on a phone). */ onOpen?: () => void }) {
  const mine = useAgentTasks(agentId);
  const loaded = useStore(tasks) !== null;
  const team_ = useStore(agents);
  const projectList = useStore(projects);
  const [all, setAll] = useState(false);
  const groups = useMemo(() => groupAgentTasks(mine), [mine]);
  const inProject = mine.some((x) => x.projectId);
  useEffect(() => {
    if (inProject) ensureProjects();
  }, [inProject]);
  const title = (
    <div className="flex items-center gap-2 px-1 text-[11.5px] font-medium text-muted">
      <span>{t("agentTasks.title")}</span>
      <button type="button" onClick={() => openPanel("tasks")} className="ml-auto rounded hover:text-fg hover:underline">
        {t("agentTasks.all")}
      </button>
    </div>
  );
  if (!mine.length)
    return (
      <section className="flex flex-col gap-1.5">
        {title}
        {loaded && <p className="px-1 text-[12.5px] leading-relaxed text-muted">{t("agentTasks.empty", { name })}</p>}
      </section>
    );
  return (
    <section className="flex flex-col gap-1.5">
      {title}
      {AGENT_TASK_GROUPS.filter((g) => groups[g].length).map((g) => {
        const rows = g === "over" && !all ? groups[g].slice(0, OVER_SHOWN) : groups[g];
        const more = groups[g].length - rows.length;
        return (
          <div key={g} className="flex flex-col">
            <div className="flex items-center gap-1.5 px-1.5 pt-1 text-[11.5px] text-muted">
              <span className={cx(g === "needsYou" && "font-medium text-warning")}>{t(GROUP_TITLE[g])}</span>
              <span className="text-muted/70 tabular-nums">{groups[g].length}</span>
            </div>
            {rows.map((task) => (
              <TaskRow
                key={task.id}
                task={task}
                by={task.agentId !== agentId ? (team_?.find((a) => a.id === task.agentId) ?? { id: task.agentId, name: task.agentId }) : undefined}
                project={task.projectId ? projectList?.find((p) => p.id === task.projectId)?.name : undefined}
                onOpen={onOpen}
              />
            ))}
            {more > 0 && (
              <button type="button" onClick={() => setAll(true)} className="self-start rounded px-1.5 py-1 text-[12px] text-muted hover:text-fg hover:underline">
                {t("agentTasks.more", { n: more })}
              </button>
            )}
          </div>
        );
      })}
    </section>
  );
}

const DOT: Record<string, string> = {
  running: "live-dot",
  queued: "ring-1 ring-muted/60",
  done: "bg-success",
  failed: "bg-danger",
  cancelled: "bg-muted/50",
};

/** One task: its dot, its title, how it goes now (its live step while it works, its question while it asks), and when it last changed. */
function TaskRow({ task, by, project, onOpen }: { task: Task; by?: Pick<AgentDef, "id" | "name"> & { avatar?: AgentDef["avatar"] }; project?: string; onOpen?: () => void }) {
  const work = useWork({ taskId: task.id });
  const group = agentTaskGroup(task.status);
  const st = taskStatus(task.status, task.question);
  const now = group === "working" ? (work ? stepText(work) : task.progress?.text) : group === "needsYou" ? task.question : undefined;
  const line = [project, now ?? st.label].filter(Boolean).join(" · ");
  return (
    <Link href={taskPath(task)} onClick={onOpen} title={task.title || task.goal} className="press flex items-start gap-2.5 rounded-lg px-1.5 py-1.5 hover:bg-surface-2">
      <span className={cx("mt-[7px] size-1.5 shrink-0 rounded-full", DOT[task.status] ?? "bg-warning")} />
      <span className="min-w-0 flex-1">
        <span className={cx("block truncate text-[13.5px] font-medium", task.status === "cancelled" && "text-muted")}>{task.title || task.goal}</span>
        <span className={cx("flex min-w-0 items-center gap-1 text-[12px]", group === "needsYou" ? "text-warning" : task.status === "failed" ? "text-danger" : "text-muted")}>
          {project && <FolderGit2 className="size-3 shrink-0 text-muted" />}
          <span className="truncate">{line}</span>
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-1.5 pt-0.5 text-[11.5px] text-muted tabular-nums">
        {by && (
          <span title={t("agentTasks.by", { name: by.name })} className="flex">
            <AgentAvatar avatar={by.avatar} id={by.id} name={by.name} size={16} running={task.status === "running"} />
          </span>
        )}
        {relativeTime(task.updatedAt)}
      </span>
    </Link>
  );
}
