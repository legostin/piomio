// One evidence block of a review item: read from the hub when shown, labelled with where it comes from (git, CI, the
// hub, the code host, or the agent's own words), so the person sees what is a fact and what is a claim.

import { useEffect, useState, type ReactNode } from "react";
import { ExternalLink, FileText, LayoutTemplate } from "lucide-react";
import type { EvidenceContent, EvidenceRef, PageView } from "@piomio/shared";
import type { JobStatus } from "@piomio/shared/workflows";
import { useStore } from "../../../lib/store";
import { errorText } from "../../../lib/api";
import { itemHref, itemMediaKind, libraryMedia } from "../../../lib/library";
import { evidenceChip } from "../../../lib/review";
import { evidence } from "../../../state/reviews";
import { ensurePages, pages } from "../../../state/pages";
import { openFile, openViewer } from "../../../state/viewer";
import { Markdown } from "../../../components/markdown";
import { PreviewLink } from "../../../components/LinkPreview";
import { Badge, Button, cx, Spinner } from "../../../components/ui";
import { PageViewer } from "../../chat/PageCard";
import { DiffView } from "./DiffView";
import { t } from "../../../i18n";

const FROM: Record<string, string> = { git: "review.from.git", ci: "review.from.ci", hub: "review.from.hub", forge: "review.from.forge", agent: "review.from.agent" };
const RUN_TONE = { pending: "neutral", running: "info", passed: "success", failed: "danger", waiting: "warning", skipped: "neutral" } as const;
const CHECK_TONE: Record<string, "success" | "danger" | "info" | "neutral"> = { pass: "success", fail: "danger", pending: "info" };

const pre = "max-h-[60vh] overflow-auto rounded-xl border border-hairline bg-code-bg px-3 py-2.5 font-mono text-[12px] leading-relaxed whitespace-pre";

export function EvidenceView({ reviewId, itemId, n, of: e }: { reviewId: string; itemId: string; n: number; of: EvidenceRef }) {
  const [content, setContent] = useState<EvidenceContent>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let alive = true;
    setContent(undefined);
    setError(undefined);
    evidence(reviewId, itemId, n).then(
      (c) => alive && setContent(c),
      (err) => alive && setError(errorText(err)),
    );
    return () => {
      alive = false;
    };
  }, [reviewId, itemId, n]);
  const chip = evidenceChip(e);
  const from = content && content.kind !== "gone" ? t(FROM[content.from] as "review.from.git") : undefined;
  return (
    <section className="flex flex-col gap-1.5">
      <h4 className="flex items-center gap-2 text-[12px] text-muted">
        <span className="min-w-0 truncate font-medium text-fg/80">{chip.label}</span>
        {from && <span className={cx("shrink-0", content?.kind !== "gone" && content?.from === "agent" && "italic")}>· {from}</span>}
      </h4>
      {error ? <p className="text-[13px] text-danger">{error}</p> : !content ? <Spinner size={16} className="text-muted" /> : <Body c={content} />}
    </section>
  );
}

function Body({ c }: { c: EvidenceContent }): ReactNode {
  switch (c.kind) {
    case "gone":
      return <p className="text-[13px] text-muted">{t("review.gone", { why: c.why })}</p>;
    case "diff":
      return <DiffView diff={c.diff} truncated={c.truncated} />;
    case "commits":
      return c.commits.length ? (
        <ul className="flex flex-col gap-1 text-[13px]">
          {c.commits.map((x) => (
            <li key={x.sha} className="flex gap-2">
              <span className="shrink-0 font-mono text-[12px] text-muted">{x.sha.slice(0, 7)}</span>
              <span className="min-w-0">{x.subject}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[13px] text-muted">{t("review.commits.none")}</p>
      );
    case "run":
      return (
        <div className="flex flex-col gap-1.5">
          <p className="flex items-center gap-2 text-[13px]">
            <Badge tone={RUN_TONE[c.status]}>{t(`workflow.status.${c.status as JobStatus}`)}</Badge>
            {c.summary && <span className="min-w-0">{c.summary}</span>}
          </p>
          {c.log?.trim() && <pre className={pre}>{c.log.trimEnd()}</pre>}
        </div>
      );
    case "ci":
      return c.checks.length ? (
        <ul className="flex flex-col gap-1 text-[13px]">
          {c.checks.map((x, i) => (
            <li key={`${x.name}:${i}`} className="flex items-center gap-2">
              <Badge tone={CHECK_TONE[x.bucket] ?? "neutral"}>{x.bucket}</Badge>
              {x.link ? (
                <a href={x.link} target="_blank" rel="noreferrer" className="min-w-0 truncate hover:underline">
                  {x.name}
                </a>
              ) : (
                <span className="min-w-0 truncate">{x.name}</span>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[13px] text-muted">{t("review.ci.none")}</p>
      );
    case "pr":
      return c.pr ? (
        <a href={c.pr.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-[13px] text-accent hover:underline">
          #{c.pr.number} <ExternalLink className="size-3.5" />
        </a>
      ) : (
        <p className="text-[13px] text-muted">{t("review.pr.none")}</p>
      );
    case "file":
      return <FileBody c={c} />;
    case "attachment":
      return <AttachmentBody c={c} />;
    case "link":
      return (
        <PreviewLink href={c.url}>
          <span className="text-[13px] text-accent hover:underline">{c.label || c.url}</span>
        </PreviewLink>
      );
    case "note":
      return <Markdown text={c.text} />;
  }
}

function FileBody({ c }: { c: Extract<EvidenceContent, { kind: "file" }> }) {
  if (c.image) {
    const src = `data:${c.image.mime};base64,${c.image.base64}`;
    const key = `review:${c.path}`;
    return (
      <button type="button" className="press self-start overflow-hidden rounded-xl border border-hairline" onClick={() => openViewer({ kind: "list", items: [{ key, kind: "image", src, name: c.path.split("/").at(-1) }] }, key)}>
        <img src={src} alt={c.path} data-media-key={key} className="max-h-80 max-w-full object-contain" />
      </button>
    );
  }
  if (c.binary) return <p className="text-[12px] text-muted">{t("review.file.binary")}</p>;
  const md = /\.(md|markdown)$/i.test(c.path);
  return (
    <div className="flex flex-col gap-1">
      {md ? <div className="rounded-xl border border-hairline px-3 py-2.5"><Markdown text={c.text ?? ""} /></div> : <pre className={pre}>{c.text ?? ""}</pre>}
      {c.truncated && <p className="text-[12px] text-muted">{t("review.file.truncated")}</p>}
    </div>
  );
}

function AttachmentBody({ c }: { c: Extract<EvidenceContent, { kind: "attachment" }> }) {
  const it = c.item;
  const list = useStore(pages);
  const [page, setPage] = useState<PageView>();
  if (it.kind === "page" && it.pageId) {
    const open = () => {
      ensurePages();
      const p = pages.get()?.find((x) => x.id === it.pageId);
      if (p) setPage(p);
    };
    const found = list?.find((x) => x.id === it.pageId);
    return (
      <>
        <Button size="sm" icon={<LayoutTemplate className="size-3.5" />} onClick={open} className="self-start">
          {found?.title ?? it.name}
        </Button>
        {page && <PageViewer page={page} conversationId={page.conversationId ?? it.conversationId ?? ""} onClose={() => setPage(undefined)} />}
      </>
    );
  }
  const media = itemMediaKind(it);
  if (media) {
    const items = libraryMedia([it]);
    const src = items[0]?.src;
    return src ? (
      <button type="button" className="press self-start overflow-hidden rounded-xl border border-hairline" onClick={() => openViewer({ kind: "list", items }, items[0].key)}>
        {media === "image" ? <img src={src} alt={it.name} data-media-key={items[0].key} className="max-h-80 max-w-full object-contain" /> : <span className="block px-3 py-2 text-[13px]">{it.name}</span>}
      </button>
    ) : null;
  }
  const href = itemHref(it);
  return (
    <Button
      size="sm"
      icon={<FileText className="size-3.5" />}
      className="self-start"
      disabled={!href}
      onClick={() => href && openFile({ src: href, download: itemHref(it, true) ?? href, name: it.name, ...(it.mimeType ? { mimeType: it.mimeType } : {}), ...(it.size !== undefined ? { size: it.size } : {}) })}
    >
      {it.name}
    </Button>
  );
}
