// The side column in Projects mode: the projects, the archive folded away at the bottom, and a way to add one: the
// folder picker sheet (the chat is the other way, from the sheet or any dialog). Each row has its menu (right click,
// a long press, "⋯" on hover): archive, or restore and delete for an archived one.

import { useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import { ChevronRight, FolderGit2, Plus } from "lucide-react";
import type { Project } from "@piomio/shared";
import { useStore } from "../../lib/store";
import { cx } from "../../components/ui";
import { menuAnchorFor, useLongPress } from "../../components/ContextMenu";
import { ensureProjects, projects, splitProjects } from "../../state/projects";
import { MoreButton } from "../chat/AgentMenu";
import { AddProjectSheet } from "./AddProjectSheet";
import { useProjectMenu, type ProjectMenuApi } from "./ProjectMenu";
import { t } from "../../i18n";

export function ProjectsColumn({ onNavigate }: { onNavigate?: () => void }) {
  const list = useStore(projects);
  const [loc] = useLocation();
  const [adding, setAdding] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const menu = useProjectMenu();
  useEffect(() => ensureProjects(), []);
  const active = /^\/projects\/([^/]+)/.exec(loc)?.[1];
  const { active: shown, archived } = splitProjects(list ?? []);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center justify-between px-4">
        <span className="text-[12px] font-semibold tracking-wide text-muted uppercase">{t("projects.title")}</span>
        <button
          type="button"
          title={t("projects.new")}
          aria-label={t("projects.new")}
          onClick={() => setAdding(true)}
          className="press flex size-7 items-center justify-center rounded-md text-muted hover:bg-row-hover hover:text-fg"
        >
          <Plus className="size-4" />
        </button>
      </div>
      <nav className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {list && !shown.length && <div className="px-2 py-3 text-[13px] text-muted">{t("projects.emptyHint")}</div>}
        {shown.map((p) => (
          <ProjectRow key={p.id} p={p} active={active === p.id} menu={menu} onNavigate={onNavigate} />
        ))}
        {archived.length > 0 && (
          <div className="mt-3">
            <button
              type="button"
              aria-expanded={archiveOpen}
              onClick={() => setArchiveOpen((v) => !v)}
              className="press flex h-7 w-full items-center gap-1 rounded-md px-2 text-[12px] font-semibold tracking-wide text-muted uppercase hover:text-fg"
            >
              <ChevronRight className={cx("size-3.5 transition-transform", (archiveOpen || archived.some((p) => p.id === active)) && "rotate-90")} />
              {t("projects.archiveSection", { n: archived.length })}
            </button>
            {(archiveOpen || archived.some((p) => p.id === active)) &&
              archived.map((p) => <ProjectRow key={p.id} p={p} active={active === p.id} menu={menu} onNavigate={onNavigate} dim />)}
          </div>
        )}
      </nav>
      {menu.element}
      <AddProjectSheet open={adding} onClose={() => setAdding(false)} onNavigate={onNavigate} />
    </div>
  );
}

function ProjectRow({ p, active, menu, onNavigate, dim }: { p: Project; active: boolean; menu: ProjectMenuApi; onNavigate?: () => void; dim?: boolean }) {
  const press = useLongPress((anchor) => menu.open(p.id, anchor));
  return (
    <div className="group/agent relative">
      <Link
        href={`/projects/${encodeURIComponent(p.id)}`}
        onClick={onNavigate}
        {...press}
        onContextMenu={(e) => {
          e.preventDefault();
          menu.open(p.id, menuAnchorFor(e));
        }}
        className={cx(
          "press flex h-8 items-center gap-2 rounded-lg px-2 pr-8 text-[13.5px]",
          active ? "bg-row-active text-fg" : dim ? "text-muted hover:bg-row-hover" : "text-fg/90 hover:bg-row-hover",
        )}
      >
        <FolderGit2 className="size-4 shrink-0 text-muted" />
        <span className="min-w-0 flex-1 truncate">{p.name}</span>
      </Link>
      <MoreButton label={t("projects.menu.more", { name: p.name })} open={menu.openFor === p.id} onOpen={(a) => menu.toggle(p.id, a)} className="top-1 right-1" />
    </div>
  );
}
