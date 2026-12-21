// The projects in the side column, as folders: each project with its open tasks inside, marked with the brain each
// thinks with. A folder's name opens the project, its arrow folds it (kept for this browser); folded, it says how many
// tasks are open and whether one waits for the person or is at work, and still shows the task that is on screen. The
// archive is folded away at the end, and "+" adds a project: the folder picker sheet (the chat is the other way, from
// the sheet or any dialog). Each project has its menu (right click, a long press, "⋯" on hover): archive, or restore
// and delete for an archived one.

import { useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import { ChevronDown, ChevronRight, FolderGit2, Plus } from "lucide-react";
import type { Project, ProjectSession } from "@piomio/shared";
import { useStore } from "../../lib/store";
import { cx } from "../../components/ui";
import { menuAnchorFor, useLongPress } from "../../components/ContextMenu";
import { ensureProjects, groupOf, loadProjectSessions, projects, projectSessions, sessionsOf, splitProjects } from "../../state/projects";
import { reconnected } from "../../state/app";
import { setSidebarFolded, sidebarFolded } from "../../state/prefs";
import { BrainMark } from "./BrainMark";
import { StatusDot } from "./workflows/Pipeline";
import { statusName } from "./workflows/kinds";
import { MoreButton } from "../chat/AgentMenu";
import { SectionHead } from "../chat/SectionHead";
import { AddProjectSheet } from "./AddProjectSheet";
import { useProjectMenu, type ProjectMenuApi } from "./ProjectMenu";
import { t } from "../../i18n";

export function ProjectFolders({ onNavigate }: { onNavigate?: () => void }) {
  const list = useStore(projects);
  const [loc] = useLocation();
  const [adding, setAdding] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const menu = useProjectMenu();
  const sessions = useStore(projectSessions);
  const folded = useStore(sidebarFolded);
  useEffect(() => {
    ensureProjects();
    const load = () => void loadProjectSessions().catch(() => {});
    load();
    return reconnected.on(load);
  }, []);
  const [, active, activeTask] = /^\/projects\/([^/]+)(?:\/([^/]+))?/.exec(loc) ?? [];
  const { active: shown, archived } = splitProjects(list ?? []);
  if (!list) return null;
  const needsYou = (sessions ?? []).filter((s) => groupOf(s) === "needsYou").length;
  return (
    <div className="pt-2">
      <SectionHead
        id="projects"
        label={t("projects.title")}
        mark={needsYou > 0 ? <span className="size-1.5 shrink-0 rounded-full bg-warning" title={t("projects.group.needsYou")} /> : undefined}
        action={
          <button
            type="button"
            title={t("projects.new")}
            aria-label={t("projects.new")}
            onClick={() => setAdding(true)}
            className="press flex size-7 shrink-0 items-center justify-center rounded-md text-muted hover:bg-row-hover hover:text-fg"
          >
            <Plus className="size-4" />
          </button>
        }
      />
      {!folded.includes("projects") && (
        <nav aria-label={t("projects.title")} className="flex flex-col gap-0.5">
          {shown.map((p) => (
            <Folder key={p.id} p={p} sessions={sessionsOf(sessions ?? [], p.id)} open={!folded.includes(p.id)} active={active === p.id ? (activeTask ?? true) : undefined} menu={menu} onNavigate={onNavigate} />
          ))}
          {archived.length > 0 && (
            <div className="mt-1">
              <button
                type="button"
                aria-expanded={archiveOpen}
                onClick={() => setArchiveOpen((v) => !v)}
                className="press flex h-8 w-full items-center gap-1 rounded-md px-2 text-[13px] text-muted hover:text-fg"
              >
                <ChevronRight className={cx("size-3.5 transition-transform", (archiveOpen || archived.some((p) => p.id === active)) && "rotate-90")} />
                {t("projects.archiveSection", { n: archived.length })}
              </button>
              {(archiveOpen || archived.some((p) => p.id === active)) &&
                archived.map((p) => <Folder key={p.id} p={p} sessions={[]} open active={active === p.id ? true : undefined} menu={menu} onNavigate={onNavigate} dim />)}
            </div>
          )}
        </nav>
      )}
      {menu.element}
      <AddProjectSheet open={adding} onClose={() => setAdding(false)} onNavigate={onNavigate} />
    </div>
  );
}

/**
 * One project: its row (the name opens it, the arrow folds it), and under it its open tasks. Folded, the row carries
 * what the tasks would say (how many, and a dot when one waits for the person or works), and the task on screen stays.
 * `active`: true while the project's own page is open, a task's id while that task is.
 */
function Folder({
  p,
  sessions,
  open,
  active,
  menu,
  onNavigate,
  dim,
}: {
  p: Project;
  sessions: ProjectSession[];
  open: boolean;
  active?: string | true;
  menu: ProjectMenuApi;
  onNavigate?: () => void;
  dim?: boolean;
}) {
  const press = useLongPress((anchor) => menu.open(p.id, anchor));
  const menuOpen = menu.openFor === p.id;
  const shown = open ? sessions : sessions.filter((s) => s.id === active);
  const waits = sessions.some((s) => groupOf(s) === "needsYou");
  const works = sessions.some((s) => groupOf(s) === "working");
  return (
    <div className={cx("rounded-xl", shown.length > 0 && "bg-row-hover/60 pb-0.5")}>
      <div className={cx("group/agent relative flex h-8 items-center rounded-lg", active === true ? "bg-row-active" : menuOpen ? "bg-row-hover" : "hover:bg-row-hover")}>
        <Link
          href={`/projects/${encodeURIComponent(p.id)}`}
          onClick={onNavigate}
          aria-current={active === true ? "page" : undefined}
          {...press}
          onContextMenu={(e) => {
            e.preventDefault();
            menu.open(p.id, menuAnchorFor(e));
          }}
          className={cx("press flex min-w-0 flex-1 items-center gap-2 self-stretch pl-2 text-[13.5px] font-medium", dim ? "text-muted" : "text-fg/90")}
        >
          <span className="flex w-[22px] shrink-0 justify-center">
            <FolderGit2 className="size-4 text-muted" />
          </span>
          <span className="min-w-0 flex-1 truncate">{p.name}</span>
        </Link>
        {!open && sessions.length > 0 && (
          <span className="flex shrink-0 items-center gap-1.5 pl-1 text-[11px] text-muted tabular-nums group-hover/agent:opacity-0 group-has-[:focus-visible]/agent:opacity-0" title={t("projects.openTasks", { n: sessions.length })}>
            {waits ? <span className="size-1.5 rounded-full bg-warning" /> : works && <span className="size-1.5 animate-pulse rounded-full bg-success" />}
            {sessions.length}
          </span>
        )}
        {sessions.length > 0 ? (
          <button
            type="button"
            aria-expanded={open}
            aria-label={t(open ? "projects.fold" : "projects.unfold", { name: p.name })}
            title={t(open ? "projects.fold" : "projects.unfold", { name: p.name })}
            onClick={() => setSidebarFolded(p.id, open)}
            className="press flex size-7 shrink-0 items-center justify-center rounded-md text-muted hover:text-fg"
          >
            <ChevronDown className={cx("size-3.5 transition-transform", !open && "-rotate-90")} />
          </button>
        ) : (
          <span className="w-1.5 shrink-0" />
        )}
        <MoreButton label={t("projects.menu.more", { name: p.name })} open={menuOpen} onOpen={(a) => menu.toggle(p.id, a)} className={cx("inset-y-0 my-auto", sessions.length > 0 ? "right-7" : "right-1.5")} />
      </div>
      {shown.map((s) => (
        <SessionRow key={s.id} s={s} active={active === s.id} onNavigate={onNavigate} />
      ))}
    </div>
  );
}

/**
 * A project's open task: the brain's mark, its title, the workflow stage it is at, and a dot: the stage's (red when a
 * step failed and it waits for the person), else amber when it needs the person, pulsing while at work.
 */
function SessionRow({ s, active, onNavigate }: { s: ProjectSession; active: boolean; onNavigate?: () => void }) {
  const group = groupOf(s);
  const stage = s.stage && s.stage.status !== "pending" && s.stage.status !== "passed" && s.stage.status !== "skipped" ? s.stage : undefined;
  return (
    <Link
      href={`/projects/${encodeURIComponent(s.projectId)}/${encodeURIComponent(s.id)}`}
      onClick={onNavigate}
      className={cx("press mx-0.5 flex h-7 items-center gap-2 rounded-lg pr-2 pl-2.5 text-[13px]", active ? "bg-row-active text-fg" : "text-fg/80 hover:bg-row-active/70")}
    >
      <BrainMark brain={s.brain} />
      <span className="min-w-0 flex-1 truncate">{s.title}</span>
      {s.stage && group !== "queued" && <span className="max-w-[38%] shrink-0 truncate text-[11px] text-muted">{s.stage.title}</span>}
      {stage ? (
        <StatusDot status={stage.status} className="size-1.5" title={`${stage.title} · ${statusName(stage.status)}`} />
      ) : (
        <>
          {group === "needsYou" && <span className="size-1.5 shrink-0 rounded-full bg-warning" title={s.stage ? `${s.stage.title} · ${t("projects.group.needsYou")}` : t("projects.group.needsYou")} />}
          {group === "working" && <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-success" title={s.stage ? `${s.stage.title} · ${t("projects.group.working")}` : t("projects.group.working")} />}
        </>
      )}
    </Link>
  );
}
