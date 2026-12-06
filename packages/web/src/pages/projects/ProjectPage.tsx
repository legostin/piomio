// A project: its tasks grouped by what they need — the person first, then what works, what waits, what is over.
// "New task" opens the lead's (else the default agent's) chat with the request typed; the agent asks the rest.

import { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import { GitBranch, Plus } from "lucide-react";
import type { Task } from "@piomio/shared";
import { useStore } from "../../lib/store";
import { errorText } from "../../lib/api";
import { taskStatus } from "../../lib/format";
import { agents, ensureAgents, reconnected, session } from "../../state/app";
import { ensureProjects, groupTasks, loadProject, PROJECT_GROUPS, projectView, type ProjectGroup } from "../../state/projects";
import { Badge, Button, EmptyState, ErrorNote, Loading } from "../../components/ui";
import { AgentAvatar } from "../../components/AgentAvatar";
import { TopBar } from "../../components/Layout";
import { MoreButton } from "../chat/AgentMenu";
import { ProjectArchivedBar, useProjectMenu } from "./ProjectMenu";
import { typeInChat } from "./type-in-chat";
import { t } from "../../i18n";

const GROUP_TITLE: Record<ProjectGroup, string> = {
  needsYou: "projects.group.needsYou",
  working: "projects.group.working",
  queued: "projects.group.queued",
  done: "projects.group.done",
};

export function ProjectPage({ id }: { id: string }) {
  const view = useStore(projectView);
  const s = useStore(session);
  const [error, setError] = useState<string>();
  const [, navigate] = useLocation();
  const menu = useProjectMenu();
  useEffect(() => {
    let alive = true;
    const load = () => loadProject(id).then(() => alive && setError(undefined), (e) => alive && setError(errorText(e)));
    void load();
    ensureAgents();
    ensureProjects();
    const off = reconnected.on(() => void load());
    return () => {
      alive = false;
      off();
    };
  }, [id]);
  const current = view?.project.id === id ? view : undefined;
  const groups = useMemo(() => groupTasks(current?.tasks ?? []), [current?.tasks]);
  if (error && !current) return <ErrorNote onRetry={() => void loadProject(id).catch((e) => setError(errorText(e)))}>{error}</ErrorNote>;
  if (!current) return <Loading />;
  const p = current.project;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <TopBar>
        <span className="truncate text-[15px] font-semibold">{p.name}</span>
        <span className="flex min-w-0 items-center gap-1 truncate font-mono text-[12px] text-muted max-sm:hidden">
          <GitBranch className="size-3.5 shrink-0" />
          {p.baseBranch}
        </span>
        <span className="flex-1" />
        {!p.archivedAt && (
          <Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => void typeInChat(p.lead ?? s?.defaultAgent, t("projects.newTaskRequest", { project: p.name }), navigate)}>
            {t("projects.newTask")}
          </Button>
        )}
        <span className="group/agent relative size-7 shrink-0">
          <MoreButton label={t("projects.menu.more", { name: p.name })} open={menu.openFor === p.id} onOpen={(a) => menu.toggle(p.id, a)} className="pointer-events-auto inset-0.5 opacity-100" />
        </span>
      </TopBar>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!current.tasks.length ? (
          <EmptyState icon="list-todo" title={t("projects.noTasks")} hint={t("projects.noTasksHint")} />
        ) : (
          <div className="mx-auto flex max-w-3xl flex-col gap-5 px-4 py-5">
            {PROJECT_GROUPS.filter((g) => groups[g].length).map((g) => (
              <section key={g}>
                <h2 className="mb-1.5 px-2 text-[12px] font-semibold tracking-wide text-muted uppercase">
                  {t(GROUP_TITLE[g])} · {groups[g].length}
                </h2>
                <div className="flex flex-col">
                  {groups[g].map((task) => (
                    <TaskRow key={task.id} projectId={p.id} task={task} />
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
      {p.archivedAt && (
        <div className="shrink-0 px-4">
          <ProjectArchivedBar project={p} menu={menu} />
        </div>
      )}
      {menu.element}
    </div>
  );
}

function TaskRow({ projectId, task }: { projectId: string; task: Task }) {
  const agent = useStore(agents)?.find((a) => a.id === task.agentId);
  const st = taskStatus(task.status, task.question);
  return (
    <Link href={`/projects/${encodeURIComponent(projectId)}/${encodeURIComponent(task.id)}`} className="press flex min-h-11 items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-row-hover">
      <AgentAvatar id={task.agentId} name={agent?.name ?? task.agentId} avatar={agent?.avatar} size={24} running={task.status === "running"} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13.5px]">{task.title}</div>
        {(task.question || task.branch) && <div className="truncate text-[12px] text-muted">{task.question ?? <span className="font-mono">{task.branch}</span>}</div>}
      </div>
      <Badge tone={st.tone}>{st.label}</Badge>
    </Link>
  );
}
