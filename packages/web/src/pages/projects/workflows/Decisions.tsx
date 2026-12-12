// The choices a task's coder left to the person and went on with its own pick, on the task's page: a quiet line while
// the work goes on (a click opens them), an open card once the task holds for them before delivery. An answer is one
// tap on an option (the coder's pick is marked and first) or the person's own words; "Confirm all" takes every pick.
// Below it, what done means for the task: each line with its proof (a command the hub ran, or the coder's word), and,
// when the task holds for the ones without proof, the way to deliver anyway.

import { useState } from "react";
import { Check, ChevronDown, CornerDownLeft } from "lucide-react";
import { Link } from "wouter";
import type { Project, Task } from "@piomio/shared";
import { openDecisions, sameAnswer, unproven, type FlowCriterion, type FlowDecision } from "@piomio/shared/workflows";
import { errorText } from "../../../lib/api";
import { answerBudget, answerDecision, flowAction } from "../../../state/workflows";
import { tasks } from "../../../state/app";
import { useStore } from "../../../lib/store";
import { totalCost } from "../../../lib/workflows";
import { toast } from "../../../state/toast";
import { Button, cx, Input } from "../../../components/ui";
import { StatusDot } from "./Pipeline";
import { t } from "../../../i18n";

export function DecisionsBar({ task }: { task: Task }) {
  const run = task.flow!;
  const open = openDecisions(run);
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState<string>();
  if (!open.length) return null;
  const held = !!run.held;
  const expanded = held || shown;
  const send = async (id: string, answer?: string) => {
    setBusy(id);
    try {
      await answerDecision(task.id, id, answer);
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(undefined);
    }
  };
  return (
    <div className={cx("shrink-0 border-b border-hairline", held ? "bg-warning-soft" : "bg-surface/60")}>
      <div className="mx-auto flex w-full max-w-3xl flex-col px-4">
        <div className="flex min-h-10 items-center gap-2 py-1.5">
          <button type="button" disabled={held} aria-expanded={expanded} onClick={() => setShown((v) => !v)} className={cx("press flex min-w-0 flex-1 items-center gap-1.5 text-left text-[13px]", held ? "text-warning" : "text-fg/80 hover:text-fg")}>
            {!held && <ChevronDown className={cx("size-3.5 shrink-0 text-muted transition-transform", !expanded && "-rotate-90")} />}
            <span className="truncate">{held ? t("flow.decisions.held", { n: open.length }) : t("flow.decisions.open", { n: open.length })}</span>
          </button>
          {expanded && open.length > 1 && (
            <Button size="sm" variant={held ? "primary" : "secondary"} icon={<Check className="size-3.5" />} loading={busy === "all"} onClick={() => void send("all")}>
              {t("flow.decisions.confirmAll")}
            </Button>
          )}
        </div>
        {expanded && (
          <ul className="flex flex-col gap-2 pb-3">
            {open.map((d) => (
              <DecisionRow key={d.id} decision={d} busy={busy === d.id || busy === "all"} onAnswer={(a) => void send(d.id, a)} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function DecisionRow({ decision: d, busy, onAnswer }: { decision: FlowDecision; busy: boolean; onAnswer: (answer?: string) => void }) {
  const [own, setOwn] = useState("");
  const options = d.options?.length ? d.options : [d.assume];
  const said = own.trim();
  return (
    <li className="animate-in rounded-xl border border-hairline bg-surface px-3 py-2.5">
      <p className="text-[13.5px] leading-snug font-medium whitespace-pre-wrap">{d.question}</p>
      {d.why && <p className="mt-0.5 text-[12.5px] leading-snug text-muted">{d.why}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {options.map((o) => {
          const assumed = sameAnswer(o, d.assume);
          return (
            <Button key={o} size="sm" variant={assumed ? "primary" : "secondary"} disabled={busy} title={assumed ? t("flow.decisions.assumedHint") : t("flow.decisions.otherHint")} onClick={() => onAnswer(assumed ? undefined : o)}>
              {o}
              {assumed && <span className="ml-1.5 text-[11px] font-normal opacity-75">{t("flow.decisions.assumed")}</span>}
            </Button>
          );
        })}
        <form
          className="flex min-w-40 flex-1 items-center gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            if (said) onAnswer(said);
          }}
        >
          <Input value={own} onChange={(e) => setOwn(e.target.value)} disabled={busy} placeholder={t("flow.decisions.own")} aria-label={t("flow.decisions.own")} className="h-7 flex-1 text-[13px]" />
          {said && (
            <Button size="sm" type="submit" variant="ghost" disabled={busy} aria-label={t("flow.decisions.send")} title={t("flow.decisions.send")} icon={<CornerDownLeft className="size-3.5" />} />
          )}
        </form>
      </div>
    </li>
  );
}

const PROOF_STATUS = { checked: "passed", failed: "failed", claimed: "waiting" } as const;

/** What done means for the task: a quiet line with how much is shown, the list on a click; open when the task holds for it. */
export function CriteriaBar({ task }: { task: Task }) {
  const run = task.flow!;
  const list = run.criteria ?? [];
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!list.length) return null;
  const missing = unproven(run);
  const held = !!run.held && missing.length > 0;
  const expanded = held || shown;
  const checked = list.filter((c) => c.proof?.kind === "checked").length;
  const deliver = async () => {
    setBusy(true);
    try {
      await flowAction(task.id, "approve");
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={cx("shrink-0 border-b border-hairline", held ? "bg-warning-soft" : "bg-surface/60")}>
      <div className="mx-auto flex w-full max-w-3xl flex-col px-4">
        <div className="flex min-h-10 items-center gap-2 py-1.5">
          <button type="button" disabled={held} aria-expanded={expanded} onClick={() => setShown((v) => !v)} className={cx("press flex min-w-0 flex-1 items-center gap-1.5 text-left text-[13px]", held ? "text-warning" : "text-fg/80 hover:text-fg")}>
            {!held && <ChevronDown className={cx("size-3.5 shrink-0 text-muted transition-transform", !expanded && "-rotate-90")} />}
            <span className="truncate">{held ? t("flow.criteria.held", { n: missing.length }) : run.proving ? t("flow.criteria.proving") : t("flow.criteria.line", { checked, n: list.length })}</span>
          </button>
          {/* Approving a held task also takes the coder's pick on every open choice: offered once those are answered. */}
          {held && !openDecisions(run).length && (
            <Button size="sm" variant="primary" loading={busy} onClick={() => void deliver()}>
              {t("flow.criteria.deliver")}
            </Button>
          )}
        </div>
        {expanded && (
          <ul className="mb-3 overflow-hidden rounded-xl border border-hairline bg-surface">
            {list.map((c) => (
              <CriterionRow key={c.id} criterion={c} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function CriterionRow({ criterion: c }: { criterion: FlowCriterion }) {
  const p = c.proof;
  const status = c.waived ? "skipped" : p ? PROOF_STATUS[p.kind] : "pending";
  const line = c.waived ? t("flow.criteria.waived") : !p ? t("flow.criteria.none") : p.kind === "claimed" ? t("flow.criteria.claimed", { how: p.how }) : t(p.kind === "checked" ? "flow.criteria.checked" : "flow.criteria.failed");
  return (
    <li className="flex items-start gap-2.5 border-b border-hairline px-3 py-2 last:border-b-0">
      <StatusDot status={status} className="mt-1.5 size-1.5" />
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-medium">{c.text}</span>
        <span className={cx("block text-[12.5px] leading-snug", p?.kind === "failed" && !c.waived ? "text-danger" : "text-muted")}>
          {line}
          {p?.command && <code className="ml-1.5 font-mono text-[12px] text-fg/70">{p.command}</code>}
        </span>
        {p?.kind === "failed" && p.output && <pre className="mt-1.5 max-h-40 overflow-auto rounded-lg bg-code-bg px-2.5 py-2 font-mono text-[11.5px] leading-relaxed whitespace-pre">{p.output}</pre>}
      </span>
    </li>
  );
}

const usd = (n: number) => "$" + (Number.isInteger(n) ? String(n) : n.toFixed(2));

/**
 * What the task may spend and how much of it is gone: a quiet line with a thin measure. At the cap the hub stops the
 * task at its next safe point; the line turns into the question then, with "continue" and "stop here".
 */
export function BudgetBar({ project, task }: { project: Project; task: Task }) {
  const run = task.flow!;
  const b = run.budget;
  const [busy, setBusy] = useState<"extend" | "stop" | null>(null);
  const base = b?.usd ?? project.meta?.budget?.taskUsd;
  if (!base && !b?.paused) return null;
  const cap = b?.paused && b.cap ? b.cap : (base ?? 0) + (b?.extended ?? 0);
  const spent = b?.paused && b.spent !== undefined ? b.spent : (totalCost(run.jobs)?.usd ?? 0);
  if (!cap) return null;
  const paused = !!b?.paused && task.status !== "done" && task.status !== "cancelled";
  const share = Math.max(0, Math.min(1, spent / cap));
  const say = async (action: "extend" | "stop") => {
    setBusy(action);
    try {
      await answerBudget(task.id, action);
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className={cx("shrink-0 border-b border-hairline", paused ? "bg-warning-soft" : "bg-surface/60")}>
      <div className="mx-auto flex min-h-10 w-full max-w-3xl flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-1.5">
        <span className={cx("min-w-0 flex-1 truncate text-[13px]", paused ? "text-warning" : "text-fg/80")}>
          {t(paused ? (b?.declined ? "flow.budget.stopped" : "flow.budget.paused") : "flow.budget.line", { spent: usd(spent), cap: usd(cap) })}
        </span>
        {!paused && (
          <span className="h-1 w-24 shrink-0 overflow-hidden rounded-full bg-border" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)} aria-label={t("flow.budget.line", { spent: usd(spent), cap: usd(cap) })}>
            <span className={cx("block h-full rounded-full", share >= 0.8 ? "bg-warning" : "bg-muted/60")} style={{ width: `${share * 100}%` }} />
          </span>
        )}
        {paused && (
          <span className="flex shrink-0 gap-1.5">
            <Button size="sm" variant="primary" loading={busy === "extend"} disabled={busy !== null} onClick={() => void say("extend")}>
              {t("flow.budget.extend", { more: usd(b?.step ?? cap) })}
            </Button>
            {!b?.declined && (
              <Button size="sm" variant="secondary" loading={busy === "stop"} disabled={busy !== null} onClick={() => void say("stop")}>
                {t("flow.budget.stop")}
              </Button>
            )}
          </span>
        )}
      </div>
    </div>
  );
}

/** The project's other open tasks that change the same files now: a quiet line, the tasks and files on a click. */
export function OverlapBar({ project, task }: { project: Project; task: Task }) {
  const list = task.flow?.overlap ?? [];
  const all = useStore(tasks);
  const [shown, setShown] = useState(false);
  if (!list.length || task.status === "done" || task.status === "cancelled") return null;
  const files = new Set(list.flatMap((o) => o.files)).size;
  return (
    <div className="shrink-0 border-b border-hairline bg-surface/60">
      <div className="mx-auto flex w-full max-w-3xl flex-col px-4">
        <button type="button" aria-expanded={shown} onClick={() => setShown((v) => !v)} className="press flex min-h-10 min-w-0 items-center gap-1.5 py-1.5 text-left text-[13px] text-fg/80">
          <ChevronDown className={cx("size-3.5 shrink-0 text-muted transition-transform", !shown && "-rotate-90")} />
          <span className="truncate">{t("flow.overlap.line", { n: list.length, files })}</span>
        </button>
        {shown && (
          <ul className="mb-3 overflow-hidden rounded-xl border border-hairline bg-surface">
            {list.map((o) => (
              <li key={o.taskId} className="border-b border-hairline px-3 py-2 last:border-b-0">
                <Link href={`/projects/${encodeURIComponent(project.id)}/${encodeURIComponent(o.taskId)}`} className="text-[13.5px] font-medium hover:underline">
                  {all?.find((x) => x.id === o.taskId)?.title ?? o.taskId}
                </Link>
                <div className="mt-0.5 font-mono text-[12px] leading-relaxed break-all text-muted">{o.files.slice(0, 12).join(", ")}{o.files.length > 12 ? ` +${o.files.length - 12}` : ""}</div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
