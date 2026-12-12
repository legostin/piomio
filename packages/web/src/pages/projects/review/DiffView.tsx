// A change as the review page shows it: one block per file (collapsible, +/− counts), a gutter with the old and the
// new line numbers, added and removed lines on their colour. Long files and changes of many files start collapsed.

import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { parseDiff, startsCollapsed, type DiffFile } from "../../../lib/diff";
import { cx } from "../../../components/ui";
import { t } from "../../../i18n";

export function DiffView({ diff, truncated }: { diff: string; truncated?: boolean }) {
  const files = useMemo(() => parseDiff(diff), [diff]);
  if (!files.length) return <pre className="overflow-x-auto rounded-xl border border-hairline bg-code-bg px-3 py-2.5 font-mono text-[12px] whitespace-pre">{diff.trim() || "—"}</pre>;
  return (
    <div className="flex flex-col gap-2">
      {files.map((f, i) => (
        <FileBlock key={`${f.path}:${i}`} file={f} collapsed={startsCollapsed(f, files.length, i)} />
      ))}
      {truncated && <p className="text-[12px] text-muted">{t("review.diff.truncated")}</p>}
    </div>
  );
}

function FileBlock({ file, collapsed }: { file: DiffFile; collapsed: boolean }) {
  const [open, setOpen] = useState(!collapsed);
  return (
    <section className="overflow-hidden rounded-xl border border-hairline">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="press flex w-full items-center gap-2 bg-surface-2 px-3 py-2 text-left">
        {open ? <ChevronDown className="size-3.5 shrink-0 text-muted" /> : <ChevronRight className="size-3.5 shrink-0 text-muted" />}
        <span className="min-w-0 flex-1 truncate font-mono text-[12.5px]">
          {file.path}
          {file.oldPath && <span className="ml-2 text-muted">{t("review.diff.renamed", { path: file.oldPath })}</span>}
        </span>
        <span className="shrink-0 font-mono text-[12px] tabular-nums">
          <span className="text-success">+{file.added}</span> <span className="text-danger">−{file.removed}</span>
        </span>
      </button>
      {open &&
        (file.binary ? (
          <p className="px-3 py-2 text-[12.5px] text-muted">{t("review.diff.binary")}</p>
        ) : (
          <div className="overflow-x-auto bg-code-bg">
            <table className="w-full border-collapse font-mono text-[12px] leading-[1.55]">
              <tbody>
                {file.lines.map((l, k) =>
                  l.kind === "hunk" ? (
                    <tr key={k} className="bg-info-soft/40 text-muted">
                      <td colSpan={3} className="px-3 py-0.5 whitespace-pre">
                        {l.text}
                      </td>
                    </tr>
                  ) : (
                    <tr key={k} className={cx(l.kind === "add" && "bg-success-soft/60", l.kind === "del" && "bg-danger-soft/60")}>
                      <td className="w-10 px-2 text-right text-muted/70 select-none tabular-nums">{l.old ?? ""}</td>
                      <td className="w-10 px-2 text-right text-muted/70 select-none tabular-nums">{l.new ?? ""}</td>
                      <td className="px-2 whitespace-pre">
                        <span className="text-muted select-none">{l.kind === "add" ? "+" : l.kind === "del" ? "−" : " "}</span>
                        {l.text}
                      </td>
                    </tr>
                  ),
                )}
              </tbody>
            </table>
          </div>
        ))}
    </section>
  );
}
