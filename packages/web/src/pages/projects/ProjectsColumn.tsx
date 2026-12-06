// The side column in Projects mode: the projects, and a way to make one, which opens the chat (the agent asks
// the rest: where the repository is, what to run in a new worktree).

import { useEffect } from "react";
import { Link, useLocation } from "wouter";
import { FolderGit2, Plus } from "lucide-react";
import { useStore } from "../../lib/store";
import { cx } from "../../components/ui";
import { session } from "../../state/app";
import { ensureProjects, projects } from "../../state/projects";
import { typeInChat } from "./type-in-chat";
import { t } from "../../i18n";

export function ProjectsColumn({ onNavigate }: { onNavigate?: () => void }) {
  const list = useStore(projects);
  const s = useStore(session);
  const [loc, navigate] = useLocation();
  useEffect(() => ensureProjects(), []);
  const active = /^\/projects\/([^/]+)/.exec(loc)?.[1];
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center justify-between px-4">
        <span className="text-[12px] font-semibold tracking-wide text-muted uppercase">{t("projects.title")}</span>
        <button
          type="button"
          title={t("projects.new")}
          aria-label={t("projects.new")}
          onClick={() => {
            void typeInChat(s?.defaultAgent, t("projects.newRequest"), navigate);
            onNavigate?.();
          }}
          className="press flex size-7 items-center justify-center rounded-md text-muted hover:bg-row-hover hover:text-fg"
        >
          <Plus className="size-4" />
        </button>
      </div>
      <nav className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {list?.length === 0 && <div className="px-2 py-3 text-[13px] text-muted">{t("projects.emptyHint")}</div>}
        {list?.map((p) => (
          <Link
            key={p.id}
            href={`/projects/${encodeURIComponent(p.id)}`}
            onClick={onNavigate}
            className={cx("press flex h-8 items-center gap-2 rounded-lg px-2 text-[13.5px]", active === p.id ? "bg-row-active text-fg" : "text-fg/90 hover:bg-row-hover")}
          >
            <FolderGit2 className="size-4 shrink-0 text-muted" />
            <span className="min-w-0 flex-1 truncate">{p.name}</span>
          </Link>
        ))}
      </nav>
    </div>
  );
}
