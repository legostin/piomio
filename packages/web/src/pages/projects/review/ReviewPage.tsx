// The review page (spec layout B): the header (whose work, which stage or the task's end, round, status, summary,
// doubts, the taint warning), the items on the left, the open item's detail and evidence on the right with the
// person's comment under it, and the bar at the bottom: counts, a note on the whole, Accept all, Send back.
// Phones show the list, then one item at a time. Keys: j/k or ↓/↑, x, c, ⌘⏎. An answered review is read-only.

import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { ArrowLeft, ArrowRight, Check, TriangleAlert, Undo2 } from "lucide-react";
import type { Task } from "@piomio/shared";
import { canSendBack, reviewCounts, type Review, type ReviewItem } from "@piomio/shared/reviews";
import { useStore } from "../../../lib/store";
import { errorText } from "../../../lib/api";
import { answeredLine, commentToSave, nextItem, pendingSaves, reviewKey } from "../../../lib/review";
import { acceptAll as acceptEvery, markItem, reviewHref, sendBackReview } from "../../../state/reviews";
import { agents } from "../../../state/app";
import { toast } from "../../../state/toast";
import { Badge, Button, cx } from "../../../components/ui";
import { Markdown } from "../../../components/markdown";
import { useComposerInsetRef } from "../../../components/LiveViewWindow";
import { EvidenceView } from "./EvidenceView";
import { ItemList } from "./ItemList";
import { t } from "../../../i18n";

const STATUS_TONE = { open: "warning", accepted: "success", sent_back: "danger", replaced: "neutral", closed: "neutral", superseded: "neutral" } as const;

export function ReviewPage({ review: r, task, where }: { review: Review; task: Task; where: string }) {
  const list = useStore(agents);
  const readOnly = r.status !== "open";
  // What floats in the corner (a waiting card, an agent's live view) keeps clear of the page's own buttons.
  const footer = useComposerInsetRef();
  const [selected, setSelected] = useState<string | undefined>(() => (r.items.find((i) => !i.ok) ?? r.items[0])?.id);
  // On a phone the list and an item take the whole width in turn.
  const [itemOnPhone, setItemOnPhone] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<"accept" | "send">();
  const comment = useRef<HTMLTextAreaElement>(null);
  // Typed in the box since it was last saved: only then does it write (another device's comment is not wiped).
  const edited = useRef(false);
  // Marks on their way (a comment saved as its box lost focus to a button): the answer waits for them.
  const saves = useRef(pendingSaves());
  const item = r.items.find((i) => i.id === selected);
  // An untouched box follows the hub (a comment from another device shows up here).
  useEffect(() => {
    if (comment.current && !edited.current) comment.current.value = item?.comment ?? "";
  }, [item?.id, item?.comment]);
  const counts = reviewCounts(r);
  const sendable = canSendBack(r, note);

  const mark = async (it: ReviewItem, m: { ok?: boolean | null; comment?: string | null }) => {
    try {
      await saves.current.track(markItem(r.id, it.id, m));
    } catch (e) {
      toast(errorText(e), "error");
    }
  };
  const saveComment = async () => {
    const el = comment.current;
    if (!el || !item || readOnly) return;
    const next = commentToSave(el.value, edited.current, item.comment);
    edited.current = false;
    if (next !== undefined) await mark(item, { comment: next });
  };
  const acceptAll = async () => {
    setBusy("accept");
    try {
      await saveComment();
      await saves.current.settled();
      await acceptEvery(r.id, note);
      toast(t("review.did.accepted"), "success");
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(undefined);
    }
  };
  const sendBack = async () => {
    setBusy("send");
    try {
      await saveComment();
      await saves.current.settled();
      await sendBackReview(r.id, note);
      toast(t("review.did.sentBack"), "success");
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(undefined);
    }
  };

  const latest = useRef({ r, item, sendable, readOnly, busy, acceptAll, sendBack, mark, saveComment });
  latest.current = { r, item, sendable, readOnly, busy, acceptAll, sendBack, mark, saveComment };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = reviewKey(e);
      const s = latest.current;
      if (!k || s.readOnly || s.busy) return;
      e.preventDefault();
      if (k === "next" || k === "prev") {
        const id = nextItem(s.r.items, s.item?.id, k === "next" ? 1 : -1);
        setSelected(id);
        document.querySelector(`[data-item="${id}"]`)?.scrollIntoView({ block: "nearest" });
      } else if (k === "tick" && s.item) void s.mark(s.item, { ok: !s.item.ok });
      else if (k === "comment") comment.current?.focus();
      else if (k === "send") {
        // In the comment box ⌘⏎ keeps the comment; elsewhere it sends the review: back when something is not accepted.
        if (e.target === comment.current) {
          void s.saveComment();
          comment.current?.blur();
        } else void (s.sendable ? s.sendBack() : s.acceptAll());
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const answered = answeredLine(r, (id) => list?.find((a) => a.id === id)?.name ?? id);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 px-4 py-4">
          <header className={cx("flex flex-col gap-2", itemOnPhone && "max-sm:hidden")}>
            <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-muted">
              <span className="font-medium text-fg/80">{task.title}</span>
              <span>· {where}</span>
              {r.round > 0 && <span>· {t("review.round", { n: r.round })}</span>}
              <Badge tone={STATUS_TONE[r.status]}>{t(`review.status.${r.status}`)}</Badge>
              {r.facts && <span className="italic">· {t("review.facts")}</span>}
            </div>
            {answered && <p className="text-[13px] text-muted">{answered}</p>}
            {r.status === "superseded" && task.projectId && <OnwardLink projectId={task.projectId} taskId={task.id} current={r.supersededBy} />}
            <Markdown text={r.summary} />
            {r.doubts && (
              <div className="rounded-xl bg-warning-soft px-3 py-2.5 text-[13px] text-warning">
                <p className="mb-1 font-semibold">{t("review.doubts")}</p>
                <Markdown text={r.doubts} />
              </div>
            )}
            {(r.tainted || task.tainted) && (
              <p className="flex items-start gap-2 rounded-xl bg-danger-soft px-3 py-2.5 text-[13px] text-danger">
                <TriangleAlert className="mt-0.5 size-4 shrink-0" />
                {t("review.tainted")}
              </p>
            )}
          </header>
          <div className="grid gap-4 sm:grid-cols-[minmax(240px,1fr)_2fr]">
            <div className={cx(itemOnPhone && "max-sm:hidden")}>
              <ItemList
                items={r.items}
                selected={selected}
                readOnly={readOnly}
                onSelect={(id) => {
                  void saveComment();
                  setSelected(id);
                  setItemOnPhone(true);
                }}
                onTick={(it) => void mark(it, { ok: !it.ok })}
              />
            </div>
            <div className={cx("flex min-w-0 flex-col gap-4", !itemOnPhone && "max-sm:hidden")}>
              <button type="button" onClick={() => setItemOnPhone(false)} className="press flex items-center gap-1.5 self-start text-[13px] text-muted sm:hidden">
                <ArrowLeft className="size-4" />
                {t("review.back")}
              </button>
              {item && (
                <>
                  <h3 className="text-[15px] font-semibold">{item.title}</h3>
                  {item.detail && <Markdown text={item.detail} />}
                  {item.evidence.length ? (
                    item.evidence.map((e, n) => <EvidenceView key={`${r.id}:${item.id}:${n}`} reviewId={r.id} itemId={item.id} n={n} of={e} />)
                  ) : (
                    <p className="text-[13px] text-muted">{t("review.noEvidence")}</p>
                  )}
                  {readOnly ? (
                    item.comment && <p className="rounded-xl bg-surface-2 px-3 py-2.5 text-[13px]">{item.comment}</p>
                  ) : (
                    <textarea key={item.id} ref={comment} rows={3} defaultValue={item.comment ?? ""} placeholder={t("review.comment")} onInput={() => (edited.current = true)} onBlur={() => void saveComment()} className="w-full rounded-lg border border-hairline bg-surface px-3 py-2 text-[13.5px] leading-relaxed outline-none focus:border-fg/30" />
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </div>
      {!readOnly && (
        <footer ref={footer} className="shrink-0 border-t border-hairline bg-surface/80 px-4 py-2.5 pb-[calc(env(safe-area-inset-bottom)+10px)]">
          <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-2">
            <span className="text-[12.5px] text-muted tabular-nums">{t("review.counts", counts)}</span>
            <input value={note} onChange={(e) => setNote(e.target.value)} placeholder={t("review.note")} className="min-w-[160px] flex-1 rounded-lg border border-hairline bg-surface px-2.5 py-1.5 text-[13px] outline-none focus:border-fg/30" />
            <Button size="sm" icon={<Undo2 className="size-3.5" />} disabled={!sendable} loading={busy === "send"} onClick={() => void sendBack()}>
              {t("review.sendBack")}
            </Button>
            <Button size="sm" variant="primary" icon={<Check className="size-3.5" />} loading={busy === "accept"} onClick={() => void acceptAll()}>
              {t("review.acceptAll")}
            </Button>
          </div>
          <p className="mx-auto mt-1 w-full max-w-6xl text-[11.5px] text-muted max-sm:hidden">{t("review.keys")}</p>
        </footer>
      )}
    </div>
  );
}

/** Where a page that is no longer current leads: the page its gate went on with, else the task itself. */
function OnwardLink({ projectId, taskId, current }: { projectId: string; taskId: string; current?: string }) {
  const href = current ? reviewHref(projectId, taskId, current) : `/projects/${encodeURIComponent(projectId)}/${encodeURIComponent(taskId)}`;
  return (
    <Link href={href} className="press inline-flex items-center gap-1.5 self-start text-[13px] font-medium text-link hover:underline">
      {t(current ? "review.toCurrent" : "review.toTask")}
      <ArrowRight className="size-3.5" />
    </Link>
  );
}
