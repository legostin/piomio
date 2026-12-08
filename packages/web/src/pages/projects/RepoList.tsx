// A project's repositories in the order their work merges (the add sheet, the Info panel): a row each with its folder,
// its base branch and whether it has a remote. With `onOrder` the rows move: dragged, or Alt+↑/↓ on a focused row.

import { useEffect, useRef, useState } from "react";
import { ExternalLink, GitBranch, GripVertical } from "lucide-react";
import { cx } from "../../components/ui";
import { t } from "../../i18n";

export interface RepoRow {
  path: string;
  baseBranch: string;
  remote: boolean;
  url?: string;
}

export function RepoList({ repos, onOrder }: { repos: RepoRow[]; onOrder?: (order: string[]) => void }) {
  const [dragged, setDragged] = useState<number>();
  // A row moved with the keys keeps the focus when the list comes back in its new order.
  const moved = useRef<string>(undefined);
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (!moved.current) return;
    list.current?.querySelector<HTMLElement>(`li[data-path="${CSS.escape(moved.current)}"]`)?.focus();
    moved.current = undefined;
  }, [repos]);
  const move = (from: number, to: number) => {
    if (!onOrder || to < 0 || to >= repos.length || from === to) return;
    const next = repos.map((r) => r.path);
    const [x] = next.splice(from, 1);
    next.splice(to, 0, x);
    onOrder(next);
  };
  return (
    <div>
      <ol ref={list} className="overflow-hidden rounded-xl border border-hairline">
        {repos.map((r, i) => (
          <li
            key={r.path}
            data-path={r.path}
            tabIndex={onOrder ? 0 : undefined}
            draggable={!!onOrder}
            onDragStart={() => setDragged(i)}
            onDragEnd={() => setDragged(undefined)}
            onDragOver={(e) => onOrder && e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (dragged !== undefined) move(dragged, i);
              setDragged(undefined);
            }}
            onKeyDown={(e) => {
              if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
              e.preventDefault();
              moved.current = r.path;
              move(i, e.key === "ArrowUp" ? i - 1 : i + 1);
            }}
            aria-label={r.path}
            className={cx(
              "group flex h-9 items-center gap-2 px-3 text-[13px] outline-none focus-visible:bg-row-hover",
              i > 0 && "border-t border-hairline",
              onOrder && "cursor-grab",
              dragged === i && "opacity-50",
            )}
          >
            {onOrder ? <GripVertical className="size-3.5 shrink-0 text-muted/60 group-hover:text-muted" aria-hidden /> : <GitBranch className="size-3.5 shrink-0 text-muted" aria-hidden />}
            <span className="min-w-0 truncate font-mono text-[12.5px]">{r.path === "." ? t("projects.repos.root") : r.path}</span>
            <span className="shrink-0 font-mono text-[11.5px] text-muted">{r.baseBranch}</span>
            <span className="flex-1" />
            {!r.remote && <span className="shrink-0 text-[11.5px] text-muted">{t("projects.repos.noRemote")}</span>}
            {r.url && (
              <a href={r.url} target="_blank" rel="noreferrer" aria-label={r.url} className="shrink-0 text-link" onClick={(e) => e.stopPropagation()}>
                <ExternalLink className="size-3" />
              </a>
            )}
          </li>
        ))}
      </ol>
      <p className="mt-1 text-[11.5px] text-muted">{onOrder ? t("projects.repos.orderHint") : t("projects.repos.order")}</p>
    </div>
  );
}
