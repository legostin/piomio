// Small pieces a goal is drawn with, in the "Now" pane and in the chat's goal card.

import { Telescope, Wrench } from "lucide-react";
import type { Goal, GoalEvent, GoalKind, GoalLogKey } from "@piomio/shared";
import { GOAL_LOG_KEYS } from "@piomio/shared/goals";
import { relativeTime } from "../lib/format";
import { cx } from "./ui";
import { t } from "../i18n";

/** Explore (reading, research) or act (changes things): a telescope or a wrench, breathing while a session runs. */
export function GoalKindIcon({ kind, running, muted, size = "md" }: { kind: GoalKind; running?: boolean; muted?: boolean; size?: "md" | "lg" }) {
  const Glyph = kind === "explore" ? Telescope : Wrench;
  return (
    <span
      aria-label={t(kind === "explore" ? "goals.kind.explore" : "goals.kind.act")}
      className={cx(
        "relative flex shrink-0 items-center justify-center rounded-lg border border-hairline bg-surface-2",
        size === "lg" ? "size-10" : "size-7",
        muted ? "text-muted/60" : "text-fg/80",
      )}
    >
      <Glyph className={size === "lg" ? "size-[18px]" : "size-3.5"} strokeWidth={1.8} />
      {running && <span className="live-dot absolute -top-0.5 -right-0.5 size-2 rounded-full ring-2 ring-bg" />}
    </span>
  );
}

export function GoalProgress({ value, className, label }: { value: number; className?: string; label?: boolean }) {
  const v = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <div className={cx("flex items-center gap-2", className)}>
      <div className="h-1 flex-1 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={v}>
        <div className="h-full rounded-full bg-fg/70 transition-[width] duration-700" style={{ width: `${Math.max(v, 2)}%` }} />
      </div>
      {label && <span className="text-[11.5px] text-muted tabular-nums">{v}%</span>}
    </div>
  );
}

/** Where a goal stands in a few words: working now, next look in 2 hours, waiting for a tap, paused, done. `short`: only the time. */
export function goalStatusText(g: Goal, running: boolean, short = false, off = false): string {
  if (running) return short ? "" : t("goals.status.working");
  switch (g.status) {
    case "proposed":
      return t("goals.status.proposed");
    case "paused":
      return t("goals.status.paused");
    case "done":
      return g.doneAt ? (short ? relativeTime(g.doneAt) : t("goals.status.doneAt", { when: relativeTime(g.doneAt) })) : t("goals.status.done");
    case "dropped":
      return t("goals.status.dropped");
  }
  if (g.held) return t("goals.status.budget");
  if (off) return short ? "" : t("goals.status.off");
  if (g.waiting) return short ? "" : t("goals.status.waiting");
  if (!g.nextAt) return short ? "" : t("goals.status.soon");
  return short ? relativeTime(g.nextAt) : t("goals.status.next", { when: relativeTime(g.nextAt) });
}

/** A log line: the hub's own words in the person's language (GoalEvent.say), the agent's and the person's as written. */
export function logText(e: GoalEvent): string {
  const say = e.say;
  if (!say || !(GOAL_LOG_KEYS as readonly string[]).includes(say.key)) return e.text;
  const params: Record<string, string> = {};
  for (const [k, v] of Object.entries(say.params ?? {})) {
    // `whyKey: "noReport"` names another of the hub's lines: `why` is that line in the person's language.
    if (k.endsWith("Key") && (GOAL_LOG_KEYS as readonly string[]).includes(v)) params[k.slice(0, -3)] = t(`goals.logLine.${v as GoalLogKey}`);
    else params[k] = v;
  }
  return t(`goals.logLine.${say.key}`, params);
}
