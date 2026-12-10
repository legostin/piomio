// A review in the chat: "Ready to check · N items" with Open the review and Accept all; once answered, how it was.

import { useEffect, useState } from "react";
import { Link } from "wouter";
import { Check, ClipboardCheck } from "lucide-react";
import { useStore } from "../../../lib/store";
import { errorText } from "../../../lib/api";
import { answeredLine } from "../../../lib/review";
import { acceptAll as acceptEvery, findReview, getReview, reviewHref, reviewsByTask } from "../../../state/reviews";
import { getTask } from "../../../state/workflows";
import { agents } from "../../../state/app";
import { toast } from "../../../state/toast";
import { Button } from "../../../components/ui";
import { t } from "../../../i18n";

export function ReviewCard({ reviewId }: { reviewId: string }) {
  const all = useStore(reviewsByTask);
  const list = useStore(agents);
  const r = findReview(all, reviewId);
  const [projectId, setProjectId] = useState<string>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!findReview(reviewsByTask.get(), reviewId)) getReview(reviewId).catch(() => {});
  }, [reviewId]);
  useEffect(() => {
    if (!r?.taskId) return;
    let alive = true;
    getTask(r.taskId).then((task) => alive && setProjectId(task.projectId), () => {});
    return () => {
      alive = false;
    };
  }, [r?.taskId]);
  if (!r) return null;
  const href = projectId ? reviewHref(projectId, r.taskId, r.id) : undefined;
  const acceptAll = async () => {
    setBusy(true);
    try {
      await acceptEvery(r.id);
      toast(t("review.did.accepted"), "success");
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(false);
    }
  };
  const answered = answeredLine(r, (id) => list?.find((a) => a.id === id)?.name ?? id);
  return (
    <div className="flex max-w-md flex-col gap-2 rounded-xl border border-hairline bg-surface px-3 py-2.5">
      <p className="flex items-center gap-2 text-[13.5px] font-medium">
        <ClipboardCheck className="size-4 shrink-0 text-muted" />
        {answered ?? t("review.ready", { n: r.items.length })}
      </p>
      <div className="flex flex-wrap gap-1.5">
        {href && (
          <Link href={href} className="press inline-flex h-8 items-center rounded-lg bg-surface-2 px-3 text-[13px] font-medium hover:bg-row-hover">
            {t("review.open")}
          </Link>
        )}
        {!answered && (
          <Button size="sm" variant="primary" icon={<Check className="size-3.5" />} loading={busy} onClick={() => void acceptAll()}>
            {t("review.acceptAll")}
          </Button>
        )}
      </div>
    </div>
  );
}
