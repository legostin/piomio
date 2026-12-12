// A goal in the chat: what the agent works towards, where it stands (live), and for a proposal Start / Not now.
// Tapping it opens the goal in the "Now" pane.

import { useEffect, useState } from "react";
import { useStore } from "../../lib/store";
import { errorText } from "../../lib/api";
import { toast } from "../../state/toast";
import { ensureGoal, goalAction, goalDetails, goalViews, nowAgent, openNow } from "../../state/goals";
import { GoalKindIcon, GoalProgress, goalStatusText } from "../../components/goal-bits";
import { Button } from "../../components/ui";
import { t } from "../../i18n";

export function GoalCard({ goalId }: { goalId: string }) {
  const details = useStore(goalDetails);
  const views = useStore(goalViews);
  const [busy, setBusy] = useState(false);
  useEffect(() => ensureGoal(goalId), [goalId]);
  const view = Object.values(views).find((v) => v.goals.some((g) => g.id === goalId));
  const goal = view?.goals.find((g) => g.id === goalId) ?? details[goalId]?.goal;
  if (details[goalId] === null && !goal) return <div className="max-w-md rounded-xl border border-dashed border-border px-3.5 py-2.5 text-sm text-muted">{t("goals.gone")}</div>;
  if (!goal) return <div className="h-20 w-full max-w-md animate-pulse rounded-xl bg-surface-2" />;
  const running = !!view?.now.some((s) => s.goalId === goalId);
  const closed = goal.status === "done" || goal.status === "dropped";
  const decide = (action: "approve" | "decline") => {
    setBusy(true);
    goalAction(goal.id, action)
      .catch((e) => toast(errorText(e), "error"))
      .finally(() => setBusy(false));
  };
  return (
    <div className="w-full max-w-md overflow-hidden rounded-xl border border-hairline bg-surface shadow-card">
      <button type="button" onClick={() => (nowAgent.set(goal.agentId), openNow(goal.id))} className="flex w-full items-start gap-3 p-3.5 text-left transition-colors hover:bg-surface-2/60">
        <GoalKindIcon kind={goal.kind} running={running} muted={closed} />
        <span className="min-w-0 flex-1">
          <span className="block text-[14.5px] leading-snug font-semibold [overflow-wrap:anywhere]">{goal.title}</span>
          <span className="mt-0.5 line-clamp-2 block text-[13px] leading-snug text-muted">{goal.state ?? goal.outcome}</span>
          <span className="mt-1 block truncate text-xs text-muted/80">
            {[t(goal.kind === "explore" ? "goals.kind.explore" : "goals.kind.act"), goalStatusText(goal, running, false, view?.autonomy.mode === "off")].filter(Boolean).join(" · ")}
          </span>
          {goal.progress !== undefined && !closed && <GoalProgress value={goal.progress} className="mt-2" />}
        </span>
      </button>
      {goal.status === "proposed" && (
        <div className="flex gap-2 border-t border-hairline px-3.5 py-2.5">
          <Button size="sm" variant="primary" disabled={busy} onClick={() => decide("approve")}>
            {t("goals.start")}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => decide("decline")}>
            {t("goals.notNow")}
          </Button>
        </div>
      )}
    </div>
  );
}
