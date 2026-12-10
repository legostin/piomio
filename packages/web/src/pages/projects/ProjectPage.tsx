// A project: the composer on top ("What should be done?" with its workflow and agent), its tasks grouped by what they
// need — the person first, then what works, what waits, what is over — each with its pipeline in dots, the project's
// workflows (as strips; the builder opens from them and from the template gallery) and the triggers that start tasks
// here. The Info button opens the project's facts and settings on the right. The chat does all of it too.

import { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import { GitBranch, Info, MessageSquare } from "lucide-react";
import type { Task } from "@piomio/shared";
import type { Workflow } from "@piomio/shared/workflows";
import { useStore } from "../../lib/store";
import { errorText } from "../../lib/api";
import { taskStatus } from "../../lib/format";
import { runPosition } from "../../lib/workflows";
import { agents, ensureAgents, reconnected, session } from "../../state/app";
import { ensureProjects, groupTasks, loadProject, PROJECT_GROUPS, projectView, type ProjectGroup } from "../../state/projects";
import { Badge, cx, ErrorNote, IconButton, Loading } from "../../components/ui";
import { AgentAvatar } from "../../components/AgentAvatar";
import { TopBar } from "../../components/Layout";
import { MoreButton } from "../chat/AgentMenu";
import { ProjectArchivedBar, useProjectMenu } from "./ProjectMenu";
import { ProjectInfoPanel } from "./ProjectInfoPanel";
import { typeInChat } from "./type-in-chat";
import { stageLabel, statusName } from "./workflows/kinds";
import { PipelineStrip, StatusDot } from "./workflows/Pipeline";
import { HistorySection, RunsSection, SectionTitle, TaskComposer, WorkflowsSection } from "./workflows/ProjectSections";
import { TemplateGallery } from "./workflows/TemplateGallery";
import { WorkflowBuilder } from "./workflows/WorkflowBuilder";
import { t } from "../../i18n";

const GROUP_TITLE = {
  needsYou: "projects.group.needsYou",
  working: "projects.group.working",
  queued: "projects.group.queued",
  done: "projects.group.done",
} as const satisfies Record<ProjectGroup, string>;

const INFO_KEY = "piomio.projects.info";
const infoOpen = (): boolean => {
  try {
    return localStorage.getItem(INFO_KEY) === "1";
  } catch {
    return false;
  }
};

export function ProjectPage({ id }: { id: string }) {
  const view = useStore(projectView);
  const s = useStore(session);
  const [error, setError] = useState<string>();
  const [, navigate] = useLocation();
  const menu = useProjectMenu();
  const [info, setInfo] = useState(infoOpen);
  const [gallery, setGallery] = useState(false);
  const [editing, setEditing] = useState<Workflow>();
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
  const toggleInfo = () =>
    setInfo((v) => {
      try {
        localStorage.setItem(INFO_KEY, v ? "0" : "1");
      } catch {
        /* private mode */
      }
      return !v;
    });
  const current = view?.project.id === id ? view : undefined;
  const groups = useMemo(() => groupTasks(current?.tasks ?? []), [current?.tasks]);
  if (error && !current) return <ErrorNote onRetry={() => void loadProject(id).catch((e) => setError(errorText(e)))}>{error}</ErrorNote>;
  if (!current) return <Loading />;
  const p = current.project;
  const any = PROJECT_GROUPS.some((g) => groups[g].length);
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
          <IconButton label={t("projects.askInChat")} onClick={() => void typeInChat(p.lead ?? s?.defaultAgent, t("projects.newTaskRequest", { project: p.name }), navigate)}>
            <MessageSquare className="size-[17px]" />
          </IconButton>
        )}
        <IconButton label={t("projects.info.button")} onClick={toggleInfo} active={info}>
          <Info className="size-[18px]" />
        </IconButton>
        <span className="group/agent relative size-7 shrink-0">
          <MoreButton label={t("projects.menu.more", { name: p.name })} open={menu.openFor === p.id} onOpen={(a) => menu.toggle(p.id, a)} className="pointer-events-auto inset-0.5 opacity-100" />
        </span>
      </TopBar>
      <div className="relative flex min-h-0 flex-1">
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex max-w-3xl flex-col gap-7 px-4 pt-5 pb-10">
            {!p.archivedAt && <TaskComposer project={p} />}
            {!any ? (
              <p className="-mt-3 px-2 text-[12.5px] leading-relaxed text-muted">{t("projects.noTasksHint")}</p>
            ) : (
              PROJECT_GROUPS.filter((g) => groups[g].length).map((g) => (
                <section key={g}>
                  <SectionTitle>
                    {t(GROUP_TITLE[g])} · {groups[g].length}
                  </SectionTitle>
                  <div className="flex flex-col">
                    {groups[g].map((task) => (
                      <TaskRow key={task.id} projectId={p.id} task={task} />
                    ))}
                  </div>
                </section>
              ))
            )}
            <HistorySection project={p} ended={current.tasks.filter((x) => x.status === "done" || x.status === "failed" || x.status === "cancelled").length} />
            <WorkflowsSection project={p} onOpen={setEditing} onNew={() => setGallery(true)} />
            <RunsSection project={p} />
          </div>
        </div>
        {info && (
          <div className="absolute inset-y-0 right-0 z-30 w-[min(360px,100%)] border-l border-hairline shadow-pop lg:static lg:shadow-none">
            <ProjectInfoPanel project={p} onClose={toggleInfo} />
          </div>
        )}
      </div>
      {p.archivedAt && (
        <div className="shrink-0 px-4">
          <ProjectArchivedBar project={p} menu={menu} />
        </div>
      )}
      {menu.element}
      <TemplateGallery
        project={p}
        open={gallery}
        onClose={() => setGallery(false)}
        onPick={(w) => {
          setGallery(false);
          setEditing(w);
        }}
      />
      {editing && <WorkflowBuilder key={editing.id || "new"} project={p} initial={editing} onClose={() => setEditing(undefined)} />}
    </div>
  );
}

function TaskRow({ projectId, task }: { projectId: string; task: Task }) {
  const agent = useStore(agents)?.find((a) => a.id === task.agentId);
  const st = taskStatus(task.status, task.question);
  const flow = task.flow;
  const pos = flow ? runPosition(flow) : undefined;
  const line = task.question ?? (pos?.stage ? undefined : task.branch);
  return (
    <Link href={`/projects/${encodeURIComponent(projectId)}/${encodeURIComponent(task.id)}`} className="press group flex min-h-12 items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-row-hover">
      <AgentAvatar id={task.agentId} name={agent?.name ?? task.agentId} avatar={agent?.avatar} size={24} running={task.status === "running"} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13.5px]">{task.title}</div>
        {pos?.stage && !task.question ? (
          <div className="flex min-w-0 items-center gap-1.5 text-[12px] text-muted">
            <StatusDot status={pos.status} className="size-1.5" />
            <span className="truncate">
              {stageLabel(pos.stage)} · {statusName(pos.status)}
            </span>
          </div>
        ) : (
          line && <div className={cx("truncate text-[12px] text-muted", !task.question && "font-mono")}>{line}</div>
        )}
      </div>
      {flow && <PipelineStrip stages={flow.stages} jobs={flow.jobs} at={flow.at} size="dots" className="shrink-0 max-sm:hidden" />}
      <Badge tone={st.tone}>{st.label}</Badge>
    </Link>
  );
}
