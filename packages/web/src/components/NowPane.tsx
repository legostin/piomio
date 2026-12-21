// The "Now" pane beside an agent's chat: what the agent works on by itself right now and why. On top, how freely it
// works (off, its goals, full) and today's spend against its daily budget; then what runs this minute with its live
// step, what comes next, the goals it proposes (Start / Not now), its goals with where each stands, and what is done.
// A goal opens in the pane with its outcome, state and log. Everything here can be said in the chat too: the buttons
// at the bottom open the agent's dialog with a request in the person's words. Docked on wide screens, full-screen on phones.

import { useEffect, useState, type ReactNode } from "react";
import { ArrowLeft, Check, ChevronDown, ChevronRight, ListChecks, Pause, Play, Plus, Sparkles, X, Zap } from "lucide-react";
import type { Goal, GoalEvent, GoalSession, GoalsView } from "@piomio/shared";
import { useStore } from "../lib/store";
import { errorText } from "../lib/api";
import { formatUsd } from "../lib/spend";
import { relativeTime } from "../lib/format";
import { agents, ensureAgents } from "../state/app";
import { panel } from "../state/panel";
import { toast } from "../state/toast";
import { useAsk } from "../state/ask";
import {
  closeNow,
  ensureGoal,
  ensureGoals,
  goalAction,
  goalDetails,
  goalViews,
  nowAgent,
  nowPane,
  openNow,
  runGoal,
  showGoal,
  type GoalAction,
} from "../state/goals";
import { stepText, useWork } from "../pages/chat/LiveStep";
import { AgentAvatar } from "./AgentAvatar";
import { WindowTitlebar } from "./WindowTitlebar";
import { Button, cx, IconButton, Spinner } from "./ui";
import { GoalKindIcon, GoalProgress, goalStatusText, logText } from "./goal-bits";
import { AutonomyControls } from "./AutonomyControls";
import { AgentTasks, useAgentTasks } from "./AgentTasks";
import { agentTaskMark } from "../lib/agent-tasks";
import { t } from "../i18n";

const act = (fn: () => Promise<unknown>) => void fn().catch((e) => toast(errorText(e), "error"));
/** Below the width where the pane docks beside the chat (it is full screen there). */
const narrow = () => !window.matchMedia("(min-width: 1024px)").matches;

export function NowPane() {
  const pane = useStore(nowPane);
  const agentId = useStore(nowAgent);
  const views = useStore(goalViews);
  const list = useStore(agents);
  useEffect(() => ensureAgents(), []);
  useEffect(() => {
    if (pane.open && agentId) ensureGoals(agentId);
  }, [pane.open, agentId]);
  // Escape closes the pane when nothing above it takes the key (a menu, a dialog, the settings panel).
  useEffect(() => {
    if (!pane.open || !agentId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || panel.get().open || document.querySelector("[role=dialog],[role=menu],[role=listbox]")) return;
      if (nowPane.get().goalId) showGoal(undefined);
      else closeNow();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pane.open, agentId]);
  if (!pane.open || !agentId) return null;
  const agent = list?.find((a) => a.id === agentId);
  const view = views[agentId];
  const goal = pane.goalId ? (view?.goals.find((g) => g.id === pane.goalId) ?? undefined) : undefined;

  return (
    <aside
      aria-label={t("goals.pane")}
      className="window-overlay animate-slide fixed inset-0 z-40 flex flex-col overflow-hidden bg-bg lg:static lg:z-auto lg:my-1.5 lg:mr-1.5 lg:w-[380px] lg:shrink-0 lg:rounded-xl lg:shadow-sheet xl:w-[420px]"
    >
      <WindowTitlebar className="lg:hidden" />
      <div className="glass flex h-12 shrink-0 items-center gap-1.5 px-2">
        {pane.goalId ? (
          <IconButton label={t("common.back")} onClick={() => showGoal(undefined)}>
            <ArrowLeft className="size-4" />
          </IconButton>
        ) : (
          <span className="flex shrink-0 pl-1.5">
            <AgentAvatar avatar={agent?.avatar} id={agentId} name={agent?.name} size={22} running={!!view?.now.length} />
          </span>
        )}
        <div className="min-w-0 flex-1 truncate text-[13.5px] font-semibold">{pane.goalId ? t("goals.goal") : t("goals.now")}</div>
        <IconButton label={t("layout.closePanel")} onClick={closeNow}>
          <X className="size-4" />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {pane.goalId && view ? (
          <GoalDetail goalId={pane.goalId} fallback={goal} view={view} />
        ) : (
          <div className="flex flex-col gap-5 px-3 pt-3 pb-6">
            {/* Its tasks come from the task list, not from its goals: they show while the goals are still on their way. */}
            {!pane.goalId && <AgentTasks agentId={agentId} name={agent?.name ?? agentId} onOpen={() => narrow() && nowPane.set({ open: false })} />}
            {view ? (
              <Overview view={view} name={agent?.name ?? agentId} />
            ) : (
              <div className="flex justify-center py-12">
                <Spinner />
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}

// ---------- the overview ----------

function Section({ title, count, children, aside }: { title: string; count?: number; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2 px-1 text-[11.5px] font-medium text-muted">
        <span>{title}</span>
        {count !== undefined && count > 0 && <span className="text-muted/70 tabular-nums">{count}</span>}
        {aside && <span className="ml-auto">{aside}</span>}
      </div>
      {children}
    </section>
  );
}

function Overview({ view, name }: { view: GoalsView; name: string }) {
  const asked = useAsk();
  // The chat opens with the request: on a phone the pane steps aside so it can be seen.
  const ask = (text: string, agentId?: string) => {
    if (narrow()) nowPane.set({ open: false });
    asked(text, agentId);
  };
  const [showDone, setShowDone] = useState(false);
  const proposed = view.goals.filter((g) => g.status === "proposed");
  const open = view.goals.filter((g) => g.status === "active" || g.status === "paused");
  const closed = view.goals.filter((g) => g.status === "done" || g.status === "dropped");
  const running = new Set(view.now.map((s) => s.goalId).filter(Boolean));
  // What comes next when nothing runs: the active goal due first, or its next look for goals.
  const next = open
    .filter((g) => g.status === "active" && !running.has(g.id) && !g.held)
    .sort((a, b) => (a.nextAt ?? "").localeCompare(b.nextAt ?? ""))[0];
  const empty = !view.goals.length && !view.now.length;
  const off = view.autonomy.mode === "off";

  return (
    <>
      <AutonomyControls view={view} />

      {empty && (
        <div className="animate-in flex flex-col items-center gap-2 px-4 py-6 text-center">
          <div className="flex size-11 items-center justify-center rounded-xl border border-border bg-surface-2 text-muted">
            <Sparkles className="size-5" />
          </div>
          <div className="text-[14px] font-semibold">{t(off ? "goals.empty.offTitle" : "goals.empty.onTitle", { name })}</div>
          <p className="max-w-[300px] text-[12.5px] leading-relaxed text-muted">{t(off ? "goals.empty.offHint" : "goals.empty.onHint", { name })}</p>
        </div>
      )}

      {(view.now.length > 0 || (!off && (next || view.nextReflection))) && (
        <Section title={t("goals.section.now")}>
          <div className="flex flex-col gap-1">
            {view.now.map((s) => (
              <SessionRow key={s.taskId} session={s} goal={view.goals.find((g) => g.id === s.goalId)} />
            ))}
            {!view.now.length && !off && next && <NextRow goal={next} />}
            {!off && view.nextReflection && !view.now.some((s) => !s.goalId) && (
              <div className="flex items-center gap-2.5 px-2.5 py-1 text-[12.5px] text-muted">
                <span className="size-1.5 shrink-0 rounded-full ring-1 ring-muted/60" />
                <span className="min-w-0 flex-1 truncate">{t("goals.nextReflection")}</span>
                <span className="shrink-0 tabular-nums">{relativeTime(view.nextReflection)}</span>
              </div>
            )}
          </div>
        </Section>
      )}

      {proposed.length > 0 && (
        <Section title={t("goals.section.proposed")} count={proposed.length}>
          <div className="flex flex-col gap-2">
            {proposed.map((g) => (
              <ProposalRow key={g.id} goal={g} />
            ))}
          </div>
        </Section>
      )}

      {open.length > 0 && (
        <Section title={t("goals.section.goals")} count={open.length}>
          <div className="flex flex-col">
            {open.map((g) => (
              <GoalRow key={g.id} goal={g} running={running.has(g.id)} off={off} />
            ))}
          </div>
        </Section>
      )}

      {closed.length > 0 && (
        <section>
          <button type="button" onClick={() => setShowDone((v) => !v)} className="flex items-center gap-1.5 px-1 text-[11.5px] font-medium text-muted hover:text-fg">
            {showDone ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
            {t("goals.section.closed", { n: closed.length })}
          </button>
          {showDone && (
            <div className="animate-fade mt-1.5 flex flex-col">
              {closed.map((g) => (
                <GoalRow key={g.id} goal={g} running={false} off={off} />
              ))}
            </div>
          )}
        </section>
      )}

      <div className="flex flex-wrap gap-2 px-1">
        <Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => ask(t("goals.ask.give"), view.agentId)}>
          {t("goals.give")}
        </Button>
        <Button size="sm" variant="ghost" icon={<Sparkles className="size-3.5" />} onClick={() => ask(t("goals.ask.suggest"), view.agentId)}>
          {t("goals.suggest")}
        </Button>
      </div>
    </>
  );
}

/** A session running now: its goal, its live step, how long and what it cost so far. */
function SessionRow({ session, goal }: { session: GoalSession; goal?: Goal }) {
  const work = useWork({ taskId: session.taskId });
  const waiting = session.status === "waiting_approval" || session.status === "waiting_input" || work?.step === "approval";
  const queued = session.status === "queued";
  const line = work ? stepText(work) : waiting ? t("goals.session.waiting") : queued ? t("goals.session.queued") : t("goals.session.working");
  const body = (
    <>
      <span className={cx("mt-1.5 size-1.5 shrink-0 rounded-full", waiting ? "bg-warning" : queued ? "ring-1 ring-muted/60" : "live-dot")} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13.5px] font-medium">{goal?.title ?? t("goals.reflecting")}</span>
        <span className={cx("block truncate text-[12px]", waiting ? "text-warning" : "text-muted")} aria-live="polite">
          {line}
        </span>
      </span>
      <span className="shrink-0 text-right text-[11.5px] text-muted tabular-nums">
        <span className="block">{relativeTime(session.startedAt)}</span>
        {session.usd > 0 && <span className="block">{formatUsd(session.usd)}</span>}
      </span>
    </>
  );
  return goal ? (
    <button type="button" onClick={() => showGoal(goal.id)} className="press flex w-full items-start gap-2.5 rounded-lg bg-surface-2/60 px-2.5 py-2 text-left hover:bg-surface-2">
      {body}
    </button>
  ) : (
    <div className="flex items-start gap-2.5 rounded-lg bg-surface-2/60 px-2.5 py-2">{body}</div>
  );
}

function NextRow({ goal }: { goal: Goal }) {
  return (
    <button type="button" onClick={() => showGoal(goal.id)} className="press flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1 text-left text-[12.5px] text-muted hover:bg-surface-2 hover:text-fg">
      <span className="size-1.5 shrink-0 rounded-full ring-1 ring-muted/60" />
      <span className="min-w-0 flex-1 truncate">{t("goals.nextGoal", { title: goal.title })}</span>
      <span className="shrink-0 tabular-nums">{goal.nextAt ? relativeTime(goal.nextAt) : t("goals.soon")}</span>
    </button>
  );
}

/** A goal the agent proposes: what and why, Start or Not now. */
export function ProposalRow({ goal }: { goal: Goal }) {
  const [busy, setBusy] = useState(false);
  const run = (a: GoalAction) => {
    setBusy(true);
    act(() => goalAction(goal.id, a).finally(() => setBusy(false)));
  };
  return (
    <div className="animate-in flex flex-col gap-2 rounded-xl border border-hairline bg-surface p-3 shadow-card">
      <button type="button" onClick={() => showGoal(goal.id)} className="flex items-start gap-2.5 text-left">
        <GoalKindIcon kind={goal.kind} />
        <span className="min-w-0 flex-1">
          <span className="block text-[13.5px] leading-snug font-medium [overflow-wrap:anywhere]">{goal.title}</span>
          <span className="mt-0.5 line-clamp-2 block text-[12px] leading-snug text-muted">{goal.why ?? goal.outcome}</span>
        </span>
      </button>
      <div className="flex items-center gap-2">
        <Button size="sm" variant="primary" disabled={busy} onClick={() => run("approve")}>
          {t("goals.start")}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => run("decline")}>
          {t("goals.notNow")}
        </Button>
        <span className="ml-auto text-[11.5px] text-muted">{t(goal.kind === "explore" ? "goals.kind.explore" : "goals.kind.act")}</span>
      </div>
    </div>
  );
}

function GoalRow({ goal, running, off }: { goal: Goal; running: boolean; off: boolean }) {
  const closed = goal.status === "done" || goal.status === "dropped";
  return (
    <button type="button" onClick={() => showGoal(goal.id)} className="press group flex w-full items-start gap-2.5 rounded-lg px-1.5 py-2 text-left hover:bg-surface-2">
      <GoalKindIcon kind={goal.kind} running={running} muted={closed || goal.status === "paused"} />
      <span className="min-w-0 flex-1">
        <span className={cx("block truncate text-[13.5px] font-medium", closed && "text-muted line-through decoration-muted/40")}>{goal.title}</span>
        <span className="block truncate text-[12px] text-muted">{goal.state ?? goalStatusText(goal, running, false, off)}</span>
        {goal.progress !== undefined && !closed && <GoalProgress value={goal.progress} className="mt-1.5" />}
      </span>
      <span className="shrink-0 pt-0.5 text-[11.5px] text-muted tabular-nums">{goal.state ? goalStatusText(goal, running, true, off) : ""}</span>
    </button>
  );
}

// ---------- one goal ----------

function GoalDetail({ goalId, fallback, view }: { goalId: string; fallback?: Goal; view: GoalsView }) {
  const details = useStore(goalDetails);
  useEffect(() => ensureGoal(goalId), [goalId]);
  const d = details[goalId];
  const goal = fallback ?? d?.goal;
  const [armed, setArmed] = useState(false);
  if (d === null && !goal) return <div className="px-4 py-10 text-center text-sm text-muted">{t("goals.gone")}</div>;
  if (!goal) {
    return (
      <div className="flex justify-center py-12">
        <Spinner />
      </div>
    );
  }
  const running = view.now.some((s) => s.goalId === goal.id);
  const closed = goal.status === "done" || goal.status === "dropped";
  const run = (fn: () => Promise<unknown>) => act(fn);
  return (
    <div className="flex flex-col gap-4 px-4 pt-4 pb-8">
      <div className="flex items-start gap-3">
        <GoalKindIcon kind={goal.kind} running={running} size="lg" />
        <div className="min-w-0 flex-1">
          <h2 className="text-[16px] leading-snug font-semibold [overflow-wrap:anywhere]">{goal.title}</h2>
          <div className="mt-0.5 text-[12px] text-muted">
            {[t(goal.kind === "explore" ? "goals.kind.explore" : "goals.kind.act"), goalStatusText(goal, running, false, view.autonomy.mode === "off")].filter(Boolean).join(" · ")}
          </div>
        </div>
      </div>

      {goal.progress !== undefined && <GoalProgress value={goal.progress} label />}

      <Field label={t("goals.field.outcome")}>{goal.outcome}</Field>
      {goal.why && <Field label={t("goals.field.why")}>{goal.why}</Field>}
      {goal.state && <Field label={t("goals.field.state")}>{goal.state}</Field>}
      {goal.waiting && (
        <div className="rounded-lg bg-warning-soft px-3 py-2 text-[12.5px] leading-snug text-warning [overflow-wrap:anywhere]">{t("goals.waitingOn", { what: goal.waiting })}</div>
      )}
      {goal.next && !closed && (
        <Field label={t("goals.field.next")}>
          {goal.next}
          {goal.nextAt && goal.status === "active" && view.autonomy.mode !== "off" && <span className="text-muted"> · {relativeTime(goal.nextAt)}</span>}
        </Field>
      )}
      {goal.tainted && <p className="text-[12px] leading-snug text-muted">{t("goals.taintedNote")}</p>}

      <div className="flex flex-wrap gap-2">
        {goal.status === "proposed" && (
          <>
            <Button size="sm" variant="primary" onClick={() => run(() => goalAction(goal.id, "approve"))}>
              {t("goals.start")}
            </Button>
            <Button size="sm" onClick={() => run(() => goalAction(goal.id, "decline"))}>
              {t("goals.notNow")}
            </Button>
          </>
        )}
        {goal.status === "active" && !running && (
          <Button size="sm" variant="primary" icon={<Zap className="size-3.5" />} onClick={() => run(() => runGoal(goal.id))}>
            {t("goals.workNow")}
          </Button>
        )}
        {goal.status === "active" && (
          <Button size="sm" icon={<Pause className="size-3.5" />} onClick={() => run(() => goalAction(goal.id, "pause"))}>
            {t("goals.pause")}
          </Button>
        )}
        {(goal.status === "paused" || closed) && (
          <Button size="sm" variant={goal.status === "paused" ? "primary" : "secondary"} icon={<Play className="size-3.5" />} onClick={() => run(() => goalAction(goal.id, "resume"))}>
            {t("goals.resume")}
          </Button>
        )}
        {!closed && goal.status !== "proposed" && (
          <Button size="sm" variant="ghost" icon={<Check className="size-3.5" />} onClick={() => run(() => goalAction(goal.id, "done"))}>
            {t("goals.markDone")}
          </Button>
        )}
        {!closed && goal.status !== "proposed" && (
          <Button size="sm" variant={armed ? "danger" : "ghost"} onClick={() => (armed ? run(() => goalAction(goal.id, "drop")) : setArmed(true))}>
            {armed ? t("goals.dropSure") : t("goals.drop")}
          </Button>
        )}
      </div>

      <div className="flex gap-4 text-[12px] text-muted tabular-nums">
        <span>{t("goals.sessions", { n: goal.sessions })}</span>
        <span>{t("goals.spent", { usd: formatUsd(goal.spentUsd) })}</span>
        <span>{t(goal.origin === "person" ? "goals.fromYou" : "goals.fromAgent")}</span>
      </div>

      {d?.events && d.events.length > 0 && <Log events={d.events} />}
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <div className="text-[11.5px] font-medium text-muted">{label}</div>
      <div className="text-[13.5px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{children}</div>
    </div>
  );
}

/** The goal's log, newest first: what each session did, what the person decided, what the hub did. */
function Log({ events }: { events: GoalEvent[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? events : events.slice(0, 8);
  return (
    <section className="flex flex-col gap-1.5 border-t border-hairline pt-3">
      <div className="text-[11.5px] font-medium text-muted">{t("goals.log")}</div>
      <ol className="flex flex-col">
        {shown.map((e) => (
          <li key={e.id} className="relative flex gap-3 pb-3 pl-4 before:absolute before:top-2 before:bottom-0 before:left-[3px] before:w-px before:bg-hairline last:before:hidden">
            <span className={cx("absolute top-1.5 left-0 size-[7px] rounded-full", e.kind === "report" ? "bg-fg/70" : e.by === "person" ? "bg-link" : "bg-muted/50")} />
            <div className="min-w-0 flex-1">
              <div className="text-[12.5px] leading-snug whitespace-pre-wrap [overflow-wrap:anywhere]">{logText(e)}</div>
              <div className="mt-0.5 text-[11px] text-muted tabular-nums">
                {relativeTime(e.at)}
                {e.usd ? ` · ${formatUsd(e.usd)}` : ""}
              </div>
            </div>
          </li>
        ))}
      </ol>
      {events.length > shown.length && (
        <button type="button" onClick={() => setAll(true)} className="self-start text-[12px] font-medium text-muted hover:text-fg">
          {t("goals.logMore", { n: events.length - shown.length })}
        </button>
      )}
    </section>
  );
}

/**
 * In an agent's header: opens the pane. Its dot breathes while the agent works on its own goals; a quiet dot says a
 * proposed goal waits for the person.
 */
export function NowButton({ agentId }: { agentId: string }) {
  const pane = useStore(nowPane);
  const view = useStore(goalViews)[agentId];
  useEffect(() => {
    nowAgent.set(agentId);
    ensureGoals(agentId);
    // On a phone the pane covers the chat: another agent's chat opens as a chat.
    if (narrow() && nowPane.get().open) nowPane.set({ open: false });
    return () => {
      if (nowAgent.get() === agentId) nowAgent.set(undefined);
    };
  }, [agentId]);
  // Its tasks speak here too: one at work breathes, one that waits for the person shows amber, and how many are open.
  const mark = agentTaskMark(useAgentTasks(agentId));
  const working = !!view?.now.length || mark.working;
  const asks = !!view?.goals.some((g) => g.status === "proposed");
  const title = [t(mark.needsYou ? "agentTasks.buttonNeedsYou" : working ? "goals.buttonWorking" : "goals.button"), ...(mark.open ? [t("agentTasks.open", { n: mark.open })] : [])].join(" · ");
  return (
    <button
      type="button"
      onClick={() => (pane.open ? closeNow() : openNow())}
      aria-label={`${t("goals.now")} · ${title}`}
      aria-pressed={pane.open}
      title={title}
      className={cx(
        "press relative inline-flex h-8 min-w-8 items-center justify-center gap-1 rounded-full text-muted hover:bg-surface-2 hover:text-fg",
        mark.open > 0 && "px-2",
        pane.open && "bg-surface-2 text-fg",
      )}
    >
      <ListChecks className="size-[18px]" strokeWidth={1.9} />
      {mark.open > 0 && <span className="text-[12px] leading-none font-medium tabular-nums">{mark.open}</span>}
      {(working || asks || mark.needsYou) && (
        <span className={cx("absolute top-1 size-2 rounded-full ring-2 ring-bg", mark.open > 0 ? "left-[22px]" : "right-1", mark.needsYou ? "bg-warning" : working ? "live-dot" : "bg-link")} />
      )}
    </button>
  );
}
