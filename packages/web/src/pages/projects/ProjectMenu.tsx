// A project's menu (a right click on its row, a long press on a touch screen, "⋯" on its row or its page) and what
// follows it: the archive confirmation (with the choice to also delete what Piomio made for it), restoring, deleting
// for good, and the bar an archived project's page shows. The chat does the same with project_archive & co.

import { useEffect, useState, type ReactNode } from "react";
import { useLocation } from "wouter";
import { Archive, ArchiveRestore, Star, StarOff, Trash2 } from "lucide-react";
import type { Machine, Project } from "@piomio/shared";
import { useStore } from "../../lib/store";
import { api } from "../../lib/api";
import type { MenuAnchor } from "../../lib/menu";
import { archiveProject, archiveSummary, deleteProject, projects, restoreProject, type ArchiveSummary } from "../../state/projects";
import { ensureFavorites, favorites, isFavorite, removeFavorite, setFavorite } from "../../state/favorites";
import { ContextMenu, type MenuItem } from "../../components/ContextMenu";
import { Button, Modal, Spinner } from "../../components/ui";
import { run } from "../chat/AgentMenu";
import { t } from "../../i18n";

export interface ProjectMenuApi {
  open: (projectId: string, anchor: MenuAnchor) => void;
  toggle: (projectId: string, anchor: MenuAnchor) => void;
  openFor?: string;
  requestArchive: (p: Project) => void;
  requestDelete: (p: Project) => void;
  element: ReactNode;
}

export function useProjectMenu(): ProjectMenuApi {
  const list = useStore(projects);
  const favs = useStore(favorites);
  useEffect(ensureFavorites, []);
  const [loc, navigate] = useLocation();
  const [menu, setMenu] = useState<{ projectId: string; anchor: MenuAnchor } | null>(null);
  const [archiving, setArchiving] = useState<Project>();
  const [deleting, setDeleting] = useState<Project>();
  const p = menu ? list?.find((x) => x.id === menu.projectId) : undefined;

  const items: MenuItem[] = !p
    ? []
    : p.archivedAt
      ? [
          { id: "restore", label: t("projects.menu.restore"), icon: <ArchiveRestore className="size-4" />, onSelect: () => void run(restoreProject(p.id), t("projects.menu.restored", { name: p.name })) },
          { id: "delete", label: t("projects.menu.delete"), icon: <Trash2 className="size-4" />, danger: true, divider: true, onSelect: () => setDeleting(p) },
        ]
      : [
          ...(favs
            ? [
                isFavorite(favs, { kind: "project", ref: p.id })
                  ? { id: "unpin", label: t("favorites.remove"), icon: <StarOff className="size-4" />, onSelect: () => void removeFavorite({ kind: "project", ref: p.id }, favs) }
                  : { id: "pin", label: t("favorites.add"), icon: <Star className="size-4" />, onSelect: () => void setFavorite({ kind: "project", ref: p.id }, favs) },
              ]
            : []),
          { id: "archive", label: t("projects.menu.archive"), icon: <Archive className="size-4" />, divider: !!favs, onSelect: () => setArchiving(p) },
        ];

  const element = (
    <>
      {menu && p && <ContextMenu key={p.id} anchor={menu.anchor} items={items} label={p.name} onClose={() => setMenu(null)} />}
      <ArchiveDialog project={archiving} onClose={() => setArchiving(undefined)} />
      <DeleteDialog
        project={deleting}
        onClose={() => setDeleting(undefined)}
        onDeleted={(id) => {
          projects.set((l) => (l ? l.filter((x) => x.id !== id) : l));
          if (loc.startsWith(`/projects/${encodeURIComponent(id)}`)) navigate("/projects");
        }}
      />
    </>
  );

  return {
    open: (projectId, anchor) => setMenu({ projectId, anchor }),
    toggle: (projectId, anchor) => setMenu((m) => (m?.projectId === projectId ? null : { projectId, anchor })),
    openFor: menu?.projectId,
    requestArchive: setArchiving,
    requestDelete: setDeleting,
    element,
  };
}

/** What would go, read when a dialog opens. */
function useSummary(project?: Project): ArchiveSummary | undefined {
  const [s, setS] = useState<ArchiveSummary>();
  useEffect(() => {
    setS(undefined);
    if (!project) return;
    let alive = true;
    archiveSummary(project.id)
      .then((v) => alive && setS(v))
      .catch(() => alive && setS({ atWork: 0, worktrees: 0, branches: 0, unmerged: 0, reachable: false }));
    return () => {
      alive = false;
    };
  }, [project?.id]);
  return s;
}

function Check({ checked, onChange, disabled, children }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; children: ReactNode }) {
  return (
    <label className={disabled ? "flex gap-2.5 opacity-50" : "flex cursor-pointer gap-2.5"}>
      <input type="checkbox" className="mt-[3px] size-4 shrink-0 accent-[var(--color-fg)]" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>{children}</span>
    </label>
  );
}

/** "Piomio made for it: 4 task copies and 6 branches (2 not merged: their work is lost)". */
function madeLine(s: ArchiveSummary): ReactNode {
  return (
    <>
      {t("projects.archive.made", { copies: s.worktrees, branches: s.branches })}
      {s.unmerged > 0 && <span className="text-danger"> {t("projects.archive.unmerged", { n: s.unmerged })}</span>}
    </>
  );
}

function ArchiveDialog({ project, onClose }: { project?: Project; onClose: () => void }) {
  const s = useSummary(project);
  const [removeFiles, setRemoveFiles] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => setRemoveFiles(false), [project?.id]);
  const go = async () => {
    if (!project) return;
    setBusy(true);
    const ok = await run(archiveProject(project.id, removeFiles), t("projects.menu.archived", { name: project.name }));
    setBusy(false);
    if (ok) onClose();
  };
  const files = !!s && (s.worktrees > 0 || s.branches > 0);
  return (
    <Modal
      open={!!project}
      onClose={onClose}
      title={project ? t("projects.archive.title", { name: project.name }) : ""}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" loading={busy} disabled={!s} onClick={() => void go()}>
            {t("projects.menu.archive")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-[13.5px] leading-relaxed">
        <p>{t("projects.archive.body")}</p>
        {!s && <Spinner />}
        {s && s.atWork > 0 && <p>{t("projects.archive.stops", { n: s.atWork })}</p>}
        {files && (
          <Check checked={removeFiles} onChange={setRemoveFiles} disabled={!s.reachable}>
            {t("projects.archive.removeFiles")} {madeLine(s)}
            {!s.reachable && <span className="block text-muted">{t("projects.archive.offline")}</span>}
          </Check>
        )}
      </div>
    </Modal>
  );
}

function DeleteDialog({ project, onClose, onDeleted }: { project?: Project; onClose: () => void; onDeleted: (id: string) => void }) {
  const s = useSummary(project);
  const [machine, setMachine] = useState<Machine>();
  const [forget, setForget] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setForget(false);
    setMachine(undefined);
    if (!project || project.machine === "local") return;
    void api
      .get<Machine[]>("/api/machines")
      .then((l) => setMachine(l.find((m) => m.id === project.machine)))
      .catch(() => {});
  }, [project?.id]);
  const allowed = !!project && !!machine?.info?.projectRepos?.includes(project.path);
  const blocked = !!s && !s.reachable && s.worktrees > 0;
  const go = async () => {
    if (!project) return;
    setBusy(true);
    const ok = await run(deleteProject(project.id, allowed && forget), t("projects.menu.deleted", { name: project.name }));
    setBusy(false);
    if (ok) {
      onDeleted(project.id);
      onClose();
    }
  };
  return (
    <Modal
      open={!!project}
      onClose={onClose}
      title={project ? t("projects.delete.title", { name: project.name }) : ""}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button variant="danger" loading={busy} disabled={!s || blocked} onClick={() => void go()}>
            {t("projects.menu.delete")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-[13.5px] leading-relaxed">
        <p>{t("projects.delete.body")}</p>
        {!s && <Spinner />}
        {s && (s.worktrees > 0 || s.branches > 0) && <p>{t("projects.delete.files")} {madeLine(s)}</p>}
        {blocked && <p className="text-danger">{t("projects.archive.offline")}</p>}
        {allowed && machine && (
          <Check checked={forget} onChange={setForget}>
            {t("projects.delete.forget", { path: project!.path, computer: machine.name })}
          </Check>
        )}
      </div>
    </Modal>
  );
}

/** The bar an archived project's page shows instead of "New task". */
export function ProjectArchivedBar({ project, menu }: { project: Project; menu: ProjectMenuApi }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="mx-auto mb-4 flex w-full max-w-3xl items-center gap-2 rounded-xl border border-hairline bg-surface py-1.5 pr-1.5 pl-4 shadow-pop">
      <Archive className="size-4 shrink-0 text-muted" />
      <span className="min-w-0 flex-1 truncate text-[13.5px] text-muted">{t("projects.archivedBar", { name: project.name })}</span>
      <Button size="sm" variant="ghost" onClick={() => menu.requestDelete(project)} icon={<Trash2 className="size-3.5" />}>
        {t("projects.menu.delete")}
      </Button>
      <Button
        size="sm"
        variant="primary"
        loading={busy}
        icon={<ArchiveRestore className="size-3.5" />}
        onClick={async () => {
          setBusy(true);
          await run(restoreProject(project.id), t("projects.menu.restored", { name: project.name }));
          setBusy(false);
        }}
      >
        {t("projects.menu.restore")}
      </Button>
    </div>
  );
}
