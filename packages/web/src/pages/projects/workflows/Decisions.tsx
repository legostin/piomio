// "Needs you" on a project task's page: one block between the workflow's strip and the open node, a row for each
// thing the task has for the person. The choices its coder left to them and went on with its own pick: a quiet row
// while the work goes on (a click opens them), open and marked once the task holds for them before delivery; an
// answer is one tap on an option (the coder's pick is marked and first) or the person's own words, "Confirm all" takes
// every pick. What done means for the task: each line with its proof (a command the hub ran, or the coder's word),
// and, when the task holds for the ones without proof, the way to deliver anyway. Its budget: what is spent of what
// it may spend, and at the cap the question, "continue" or "stop here". The other tasks that change the same files.
// A row the task waits on comes first; the rest only tell and stay quiet. Which rows there are: lib/needs-you.ts.

import { useId, useState, type ReactNode } from "react";
import { Check, ChevronDown, CornerDownLeft } from "lucide-react";
import { Link } from "wouter";
import type { Project, Task } from "@piomio/shared";
import { openDecisions, sameAnswer, unproven, type FlowCriterion, type FlowDecision } from "@piomio/shared/workflows";
import { errorText } from "../../../lib/api";
import { answerBudget, answerDecision, flowAction } from "../../../state/workflows";
import { tasks } from "../../../state/app";
import { useStore } from "../../../lib/store";
import { budgetState, needs, type NeedKind } from "../../../lib/needs-you";
import { toast } from "../../../state/toast";
import { Button, cx, Input } from "../../../components/ui";
import { StatusDot } from "./Pipeline";
import { t } from "../../../i18n";

/**
 * The block. Not there when the task has none of the four; `only`: the rows a place lists (a review's page shows the
 * choices and what done means, which accepting it also settles).
 */
export function NeedsYou({ project, task, only }: { project: Project; task: Task; only?: readonly NeedKind[] }) {
  const title = useId();
  const rows = needs(task, project.meta?.budget?.taskUsd, only);
  if (!rows.length) return null;
  return (
    <section aria-labelledby={title} className="max-h-[55vh] shrink-0 overflow-y-auto border-b border-hairline bg-surface/60">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-1 px-4 pt-2 pb-1.5">
        <h2 id={title} className={cx("text-[11.5px] font-medium", rows.some((r) => r.asks) ? "text-warning" : "text-muted")}>
          {t("flow.needs.title")}
        </h2>
        {rows.map((r) =>
          r.kind === "decisions" ? (
            <DecisionsNeed key={r.kind} task={task} />
          ) : r.kind === "criteria" ? (
            <CriteriaNeed key={r.kind} task={task} />
          ) : r.kind === "budget" ? (
            <BudgetNeed key={r.kind} project={project} task={task} />
          ) : (
            <OverlapNeed key={r.kind} project={project} task={task} />
          ),
        )}
      </div>
    </section>
  );
}

/**
 * One row: its line, what can be done at once beside it, and what it opens below. A row that asks is marked and
 * tinted; `expanded` undefined: nothing to open; no `onToggle`: it stays open (the task waits on it).
 */
function Row({ asks, line, expanded, onToggle, action, children }: { asks: boolean; line: string; expanded?: boolean; onToggle?: () => void; action?: ReactNode; children?: ReactNode }) {
  const tone = asks ? "text-warning" : "text-muted";
  // The mark's place is kept on every row, so their lines start at the same edge.
  const mark = <span className="flex w-3.5 shrink-0 justify-center">{asks && <span className="size-1.5 rounded-full bg-warning" />}</span>;
  const text = <span className={asks ? "leading-snug" : "truncate"}>{line}</span>;
  return (
    <div className={cx("flex flex-col rounded-lg", asks && "animate-in bg-warning-soft px-2.5")}>
      <div className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1.5 py-1">
        {expanded === undefined ? (
          <span className={cx("flex min-w-48 flex-1 items-center gap-1.5 text-[13px]", tone)}>
            {mark}
            {text}
          </span>
        ) : (
          <button type="button" disabled={!onToggle} aria-expanded={expanded} onClick={onToggle} className={cx("press flex min-w-48 flex-1 items-center gap-1.5 text-left text-[13px]", tone, !asks && "hover:text-fg")}>
            {onToggle ? <ChevronDown className={cx("size-3.5 shrink-0 transition-transform", !expanded && "-rotate-90")} /> : mark}
            {text}
          </button>
        )}
        {action}
      </div>
      {expanded && children}
    </div>
  );
}

function DecisionsNeed({ task }: { task: Task }) {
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
    <Row
      asks={held}
      line={held ? t("flow.decisions.held", { n: open.length }) : t("flow.decisions.open", { n: open.length })}
      expanded={expanded}
      onToggle={held ? undefined : () => setShown((v) => !v)}
      action={
        expanded &&
        open.length > 1 && (
          <Button size="sm" variant={held ? "primary" : "secondary"} icon={<Check className="size-3.5" />} loading={busy === "all"} onClick={() => void send("all")}>
            {t("flow.decisions.confirmAll")}
          </Button>
        )
      }
    >
      <ul className="flex flex-col gap-2 pb-2.5">
        {open.map((d) => (
          <DecisionRow key={d.id} decision={d} busy={busy === d.id || busy === "all"} onAnswer={(a) => void send(d.id, a)} />
        ))}
      </ul>
    </Row>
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

/** What done means for the task: a quiet row with how much is shown, the list on a click; open when the task holds for it. */
function CriteriaNeed({ task }: { task: Task }) {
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
    <Row
      asks={held}
      line={held ? t("flow.criteria.held", { n: missing.length }) : run.proving ? t("flow.criteria.proving") : t("flow.criteria.line", { checked, n: list.length })}
      expanded={expanded}
      onToggle={held ? undefined : () => setShown((v) => !v)}
      action={
        // Approving a held task also takes the coder's pick on every open choice: offered once those are answered.
        held &&
        !openDecisions(run).length && (
          <Button size="sm" variant="primary" loading={busy} onClick={() => void deliver()}>
            {t("flow.criteria.deliver")}
          </Button>
        )
      }
    >
      <ul className="mb-2.5 overflow-hidden rounded-xl border border-hairline bg-surface">
        {list.map((c) => (
          <CriterionRow key={c.id} criterion={c} />
        ))}
      </ul>
    </Row>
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
 * What the task may spend and how much of it is gone: a quiet row with a thin measure. At the cap the hub stops the
 * task at its next safe point; the row turns into the question then, with "continue" and "stop here".
 */
function BudgetNeed({ project, task }: { project: Project; task: Task }) {
  const b = task.flow!.budget;
  const [busy, setBusy] = useState<"extend" | "stop" | null>(null);
  const state = budgetState(task, project.meta?.budget?.taskUsd);
  if (!state) return null;
  const { cap, spent, paused } = state;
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
    <Row
      asks={paused}
      line={t(paused ? (b?.declined ? "flow.budget.stopped" : "flow.budget.paused") : "flow.budget.line", { spent: usd(spent), cap: usd(cap) })}
      action={
        paused ? (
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
        ) : (
          <span className="h-1 w-24 shrink-0 overflow-hidden rounded-full bg-border" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)} aria-label={t("flow.budget.line", { spent: usd(spent), cap: usd(cap) })}>
            <span className={cx("block h-full rounded-full", share >= 0.8 ? "bg-warning" : "bg-muted/60")} style={{ width: `${share * 100}%` }} />
          </span>
        )
      }
    />
  );
}

/** The project's other open tasks that change the same files now: a quiet row, the tasks and files on a click. */
function OverlapNeed({ project, task }: { project: Project; task: Task }) {
  const list = task.flow?.overlap ?? [];
  const all = useStore(tasks);
  const [shown, setShown] = useState(false);
  const files = new Set(list.flatMap((o) => o.files)).size;
  return (
    <Row asks={false} line={t("flow.overlap.line", { n: list.length, files })} expanded={shown} onToggle={() => setShown((v) => !v)}>
      <ul className="mb-2.5 overflow-hidden rounded-xl border border-hairline bg-surface">
        {list.map((o) => (
          <li key={o.taskId} className="border-b border-hairline px-3 py-2 last:border-b-0">
            <Link href={`/projects/${encodeURIComponent(project.id)}/${encodeURIComponent(o.taskId)}`} className="text-[13.5px] font-medium hover:underline">
              {all?.find((x) => x.id === o.taskId)?.title ?? o.taskId}
            </Link>
            <div className="mt-0.5 font-mono text-[12px] leading-relaxed break-all text-muted">{o.files.slice(0, 12).join(", ")}{o.files.length > 12 ? ` +${o.files.length - 12}` : ""}</div>
          </li>
        ))}
      </ul>
    </Row>
  );
}
