// A task's run through its workflow, on the task's page: the strip with live dots (a click opens a node), and the
// open node's panel below. The coder's node is the task's own chat; an agent's is its child task's chat with its
// result; a script's is its log (the failing lines first); ship lists its steps with their links and the CI log; you
// decide at a gate. A red or stopped node says why and offers Back to rework (with a note), Retry and Skip.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Clock, ExternalLink, RotateCcw, SkipForward, Undo2, Check, ClipboardCheck, Workflow as WorkflowIcon } from "lucide-react";
import { Link } from "wouter";
import { acceptAll, reviewHref } from "../../../state/reviews";
import type { Project, Task } from "@piomio/shared";
import { findNode, ONCE_WORKFLOW_ID, type JobRun, type WorkflowNode, type WorkflowRun } from "@piomio/shared/workflows";
import { errorText } from "../../../lib/api";
import { failingLines, focusNode, formatCost, jobSeconds, runPosition, shipSteps, shortDuration, totalCost } from "../../../lib/workflows";
import { flowAction, getTask, saveWorkflow, type FlowAction } from "../../../state/workflows";
import { onceSaves } from "../../../lib/once-workflow";
import { toast } from "../../../state/toast";
import { Badge, Button, cx, EmptyState, Spinner, Textarea } from "../../../components/ui";
import { ChatView } from "../../chat/ChatView";
import { ApprovalActions } from "../../chat/ApprovalActions";
import { forgeOf, KIND_ICON, nodeLabel, requestShort, shipStepName, statusName } from "./kinds";
import { PipelineStrip, StatusDot, useNow } from "./Pipeline";
import { t } from "../../../i18n";

const STATUS_TONE = { pending: "neutral", running: "info", passed: "success", failed: "danger", waiting: "warning", skipped: "neutral" } as const;

/** The strip over the task's page: the workflow's name, its round, its cost so far, and the nodes to open. */
export function FlowStrip({ project, task, selected, onSelect }: { project: Project; task: Task; selected?: string; onSelect: (id: string) => void }) {
  const run = task.flow!;
  const pos = runPosition(run);
  const cost = formatCost(totalCost(run.jobs));
  const strip = useRef<HTMLDivElement>(null);
  // The open node stays in sight on a long workflow.
  useEffect(() => {
    strip.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selected]);
  return (
    <div className="shrink-0 border-b border-hairline bg-surface/60">
      <div className="flex items-center gap-2 px-4 pt-2.5 text-[12px] text-muted">
        <span className="flex min-w-0 items-center gap-1.5 font-medium text-fg/80" title={t("projects.composer.workflow")}>
          <WorkflowIcon className="size-3.5 shrink-0 text-muted" />
          <span className="truncate">{run.name}</span>
        </span>
        {run.workflowId === ONCE_WORKFLOW_ID && <OnceLabel project={project} run={run} />}
        {run.round > 0 && <span>· {t("flow.round", { n: run.round })}</span>}
        {pos.finished && <span className="text-success">· {t("flow.finished")}</span>}
        <span className="flex-1" />
        <Ledger run={run} />
        {cost && (
          <span className="font-mono tabular-nums" title={t("flow.cost")}>
            {cost}
          </span>
        )}
      </div>
      <div ref={strip} className="no-scrollbar overflow-x-auto px-4 pt-2 pb-3">
        <PipelineStrip stages={run.stages} jobs={run.jobs} at={run.at} size="full" selected={selected} onSelect={onSelect} remote={project.remote} forge={forgeOf(project)} />
      </div>
    </div>
  );
}

/** Where the task's time went: at work, and waiting for the person; in the hint, the work done while a choice of theirs was open. */
function Ledger({ run }: { run: WorkflowRun }) {
  const l = run.ledger;
  const live = !!l?.state && !!l.since;
  const now = useNow(live);
  if (!l) return null;
  const extra = live ? Math.max(0, now - Date.parse(l.since!)) : 0;
  const work = Math.round((l.workMs + (l.state === "work" ? extra : 0)) / 1000);
  const person = Math.round((l.personMs + (l.state === "person" ? extra : 0)) / 1000);
  const ahead = Math.round((l.aheadMs + (l.state === "work" && l.open ? extra : 0)) / 1000);
  if (work < 60 && person < 60) return null;
  const hint = [t("flow.ledger.work", { time: shortDuration(work) }), t("flow.ledger.person", { time: shortDuration(person) }), ...(ahead >= 60 ? [t("flow.ledger.ahead", { time: shortDuration(ahead) })] : [])].join("\n");
  return (
    <span className="flex items-center gap-1.5 font-mono tabular-nums max-sm:hidden" title={hint}>
      <Clock className="size-3" />
      {shortDuration(work)}
      {person >= 60 && <span className="text-warning">+ {shortDuration(person)}</span>}
    </span>
  );
}

/** A workflow made for this task alone: said so, and saved to the project on a tap when the person wants it again. */
function OnceLabel({ project, run }: { project: Project; run: WorkflowRun }) {
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const save = async () => {
    setState("saving");
    try {
      for (const w of onceSaves(project, run)) await saveWorkflow(project.id, w);
      setState("saved");
    } catch (e) {
      setState("idle");
      toast(errorText(e), "error");
    }
  };
  return (
    <>
      <span>· {t("flow.once")}</span>
      {state === "saved" ? (
        <span className="text-success">· {t("flow.savedOnce")}</span>
      ) : (
        <button type="button" className="text-fg/80 underline-offset-2 hover:underline disabled:opacity-50" disabled={state === "saving"} onClick={() => void save()}>
          {t("flow.saveOnce")}
        </button>
      )}
    </>
  );
}

/** The node to show: the person's pick, else the one that needs them, else the current one. */
export function useFlowSelection(task: Task | undefined): [string | undefined, (id: string) => void] {
  const [picked, setPicked] = useState<string>();
  useEffect(() => setPicked(undefined), [task?.id]);
  const auto = task?.flow ? focusNode(task.flow) : undefined;
  const valid = picked && task?.flow && findNode(task.flow.stages, picked) ? picked : undefined;
  return [valid ?? auto, setPicked];
}

export function NodePanel({ project, task, nodeId, onSelect }: { project: Project; task: Task; nodeId: string; onSelect?: (id: string) => void }) {
  const run = task.flow!;
  const found = findNode(run.stages, nodeId);
  if (!found) return null;
  const { node, stage } = found;
  const job = run.jobs[node.id];
  const status = job?.status ?? "pending";
  // A ship of a tainted task waits on the person's yes (an approval card) before it pushes or merges.
  const tap = node.kind === "ship" && !!job?.approvalId && status !== "passed" && status !== "failed" && status !== "skipped";
  const needs = !tap && ((status === "failed" && !node.allowFailure) || status === "waiting" || (!!run.stopped && stage === run.at));
  const chat = node.kind === "code";
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {(!chat || needs || tap) && (
        <div className="shrink-0 border-b border-hairline px-4 py-2.5">
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-2.5">
            <NodeHeader node={node} job={job} />
            {needs && <ActionBar project={project} task={task} run={run} node={node} job={job} />}
            {tap && (
              <div className="animate-in rounded-xl bg-warning-soft px-3 py-2.5">
                <p className="text-[13px] leading-snug text-warning">{t("flow.approval.waiting")}</p>
                <ApprovalActions approvalId={job!.approvalId!} always={false} />
              </div>
            )}
          </div>
        </div>
      )}
      <div className="relative min-h-0 flex-1">
        {chat ? (
          <ChatView conversationId={task.conversationId} header={false} emptyHint={t("task.notStarted")} />
        ) : node.kind === "review" || node.kind === "agent" ? (
          <ChildChat job={job} />
        ) : node.kind === "ship" ? (
          <ShipPanel project={project} run={run} node={node} job={job} />
        ) : node.kind === "gate" ? (
          <Scroll>
            {status === "pending" ? <p className="text-[13.5px] leading-relaxed text-muted">{t("flow.pendingHint")}</p> : <WorkSoFar run={run} upTo={stage} onSelect={onSelect} />}
            {status === "waiting" && <WorkSoFar run={run} from={stage + 1} ahead onSelect={onSelect} />}
            {status === "passed" && <p className="text-[13px] text-muted">{t("flow.gate.approved")}</p>}
          </Scroll>
        ) : (
          <Scroll>
            <LogView job={job} />
          </Scroll>
        )}
      </div>
    </div>
  );
}

/** At a gate: what the steps before it did, each a click away from its own panel. */
function WorkSoFar({ run, upTo, from, ahead, onSelect }: { run: WorkflowRun; upTo?: number; from?: number; ahead?: boolean; onSelect?: (id: string) => void }) {
  // With `ahead`: the steps after the gate that already run or ran, so the person decides with their results in hand.
  const nodes = run.stages.slice(from ?? 0, upTo).flatMap((st) => st.nodes).filter((n) => !ahead || run.jobs[n.id]?.ahead);
  if (!nodes.length) return null;
  return (
    <section>
      <h3 className="mb-1.5 text-[12px] font-semibold tracking-wide text-muted uppercase">{t(ahead ? "flow.gate.ahead" : "flow.gate.sofar")}</h3>
      <ul className="overflow-hidden rounded-xl border border-hairline bg-surface">
        {nodes.map((n) => {
          const job = run.jobs[n.id];
          const Icon = KIND_ICON[n.kind];
          return (
            <li key={n.id} className="border-b border-hairline last:border-b-0">
              <button type="button" onClick={() => onSelect?.(n.id)} className="press flex w-full items-start gap-2.5 px-3 py-2 text-left hover:bg-row-hover">
                <Icon className="mt-0.5 size-4 shrink-0 text-muted" />
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-medium">{nodeLabel(n)}</span>
                  {job?.summary && <span className="block text-[12.5px] leading-snug text-muted">{job.summary}</span>}
                </span>
                <StatusDot status={job?.status ?? "pending"} className="mt-1.5 size-1.5" />
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Scroll({ children }: { children: ReactNode }) {
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-4">{children}</div>
    </div>
  );
}

function NodeHeader({ node, job }: { node: WorkflowNode; job?: JobRun }) {
  const Icon = KIND_ICON[node.kind];
  const status = job?.status ?? "pending";
  const now = useNow(status === "running");
  const sec = jobSeconds(job, now);
  const cost = formatCost(job?.cost);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <Icon className="size-4 shrink-0 text-muted" />
      <span className="truncate text-[13.5px] font-semibold">{nodeLabel(node)}</span>
      <Badge tone={STATUS_TONE[status]} dot={status === "running"}>
        {statusName(status)}
      </Badge>
      <span className="flex items-center gap-2 font-mono text-[11.5px] text-muted tabular-nums">
        {sec !== undefined && <span>{shortDuration(sec)}</span>}
        {cost && <span>{cost}</span>}
        {(job?.attempts ?? 0) > 1 && <span className="font-sans">{t("flow.attempts", { n: job!.attempts })}</span>}
        {job?.verdict && <span className={cx("font-sans", job.verdict === "pass" ? "text-success" : job.verdict === "changes" ? "text-warning" : "text-danger")}>{t(`flow.verdict.${job.verdict}`)}</span>}
      </span>
      <span className="flex-1" />
      {job?.links?.map((l) => (
        <a key={l.url} href={l.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[12px] text-link hover:bg-surface-2">
          {l.label}
          <ExternalLink className="size-3" />
        </a>
      ))}
      {job?.summary && <p className="w-full text-[13px] leading-snug text-fg/80">{job.summary}</p>}
      <Kept job={job} />
    </div>
  );
}

/** "The commits" of a job, short: one sha, or each repository's. */
function shortShas(facts: JobRun["facts"]): string {
  const list = Object.entries(facts ?? {});
  return list.map(([repo, x]) => (list.length > 1 ? `${repo} ${x.sha.slice(0, 8)}` : x.sha.slice(0, 8))).join(", ");
}

/** Only when there is something to say: why a passed node was kept, or that this attempt checks only what changed. */
function Kept({ job }: { job?: JobRun }) {
  // yesSmall: the gate's own line already says how much changed since the OK.
  if (job?.status === "passed" && job.kept && job.kept.why !== "yesSmall") {
    const sha = shortShas(job.facts);
    return <p className="w-full text-[12px] text-muted">{t(`flow.kept.${job.kept.why}`, { sha })}</p>;
  }
  if (job?.status === "running" && job.mode) return <p className="w-full text-[12px] text-muted">{t(`flow.mode.${job.mode}`, { sha: shortShas(job.since) })}</p>;
  return null;
}

/** Why a node is red or the run stopped, and what the person can do: back to rework (with a note), retry, skip; a gate: approve. */
function ActionBar({ project, task, run, node, job }: { project: Project; task: Task; run: WorkflowRun; node: WorkflowNode; job?: JobRun }) {
  const [busy, setBusy] = useState<FlowAction | "acceptAll">();
  const [note, setNote] = useState<string>();
  const gate = node.kind === "gate" && job?.status === "waiting";
  const act = async (action: FlowAction, extra: { note?: string } = {}) => {
    setBusy(action);
    try {
      await flowAction(task.id, action, { node: node.id, ...extra });
      toast(t(`flow.did.${action}`), "success");
      setNote(undefined);
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(undefined);
    }
  };
  const acceptReviewAll = async (reviewId: string) => {
    setBusy("acceptAll");
    try {
      await acceptAll(reviewId);
      toast(t("review.did.accepted"), "success");
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(undefined);
    }
  };
  const preparing = gate && !job?.reviewId && run.reviewAsk?.node === node.id;
  const reason = preparing ? t("review.preparing") : gate ? (job?.summary ?? task.question ?? t("flow.gate.hint")) : (run.stopped ?? job?.summary ?? t("flow.failedNoReason"));
  return (
    <div className={cx("animate-in flex flex-col gap-2 rounded-xl px-3 py-2.5", gate ? "bg-warning-soft" : "bg-danger-soft")}>
      <p className={cx("flex items-center gap-2 text-[13px] leading-snug", gate ? "text-warning" : "text-danger")}>
        {preparing && <Spinner size={14} />}
        {reason}
      </p>
      {!gate && run.stopped && run.stopKind && <p className="text-[12px] leading-snug text-muted">{t(`flow.stop.${run.stopKind}`)}</p>}
      {note !== undefined ? (
        <div className="flex flex-col gap-2">
          <Textarea autoFocus rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t("flow.reworkNote")} className="bg-surface" />
          <div className="flex justify-end gap-1.5">
            <Button size="sm" variant="ghost" onClick={() => setNote(undefined)}>
              {t("common.cancel")}
            </Button>
            <Button size="sm" variant="primary" loading={busy === "rework"} onClick={() => void act("rework", note.trim() ? { note: note.trim() } : {})}>
              {t("flow.reworkSend")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {gate && job?.reviewId ? (
            <>
              <Link href={reviewHref(project.id, task.id, job.reviewId)} className="press inline-flex h-8 items-center gap-1.5 rounded-lg bg-surface px-3 text-[13px] font-medium hover:bg-row-hover">
                <ClipboardCheck className="size-3.5" />
                {t("review.open")}
              </Link>
              <Button size="sm" variant="primary" icon={<Check className="size-3.5" />} loading={busy === "acceptAll"} onClick={() => void acceptReviewAll(job.reviewId!)}>
                {t("review.acceptAll")}
              </Button>
            </>
          ) : gate ? (
            <Button size="sm" variant="primary" icon={<Check className="size-3.5" />} loading={busy === "approve"} onClick={() => void act("approve")}>
              {t("flow.approve")}
            </Button>
          ) : null}
          <Button size="sm" variant={gate ? "secondary" : "primary"} icon={<Undo2 className="size-3.5" />} onClick={() => setNote("")}>
            {t("flow.rework")}
          </Button>
          {!gate && (
            <>
              <Button size="sm" icon={<RotateCcw className="size-3.5" />} loading={busy === "retry"} onClick={() => void act("retry")}>
                {t("flow.retry")}
              </Button>
              <Button size="sm" variant="ghost" icon={<SkipForward className="size-3.5" />} loading={busy === "skip"} onClick={() => void act("skip")}>
                {t("flow.skip")}
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** An agent node's own chat: the child task it ran as. */
function ChildChat({ job }: { job?: JobRun }) {
  const [conv, setConv] = useState<string | null>();
  useEffect(() => {
    setConv(undefined);
    if (!job?.taskId) return;
    let alive = true;
    getTask(job.taskId).then(
      (x) => alive && setConv(x.conversationId),
      () => alive && setConv(null),
    );
    return () => {
      alive = false;
    };
  }, [job?.taskId]);
  if (!job || (!job.taskId && job.status === "pending")) return <EmptyState icon="bot" title={t("flow.child.notStarted")} hint={t("flow.pendingHint")} />;
  // It ran but its own chat is gone (or never was): what it left is the result.
  if (!job.taskId)
    return (
      <Scroll>
        <LogView job={job} />
      </Scroll>
    );
  if (conv === undefined)
    return (
      <div className="flex justify-center py-10">
        <Spinner />
      </div>
    );
  if (conv === null)
    return (
      <Scroll>
        <LogView job={job} />
      </Scroll>
    );
  return <ChatView conversationId={conv} header={false} emptyHint={t("task.notStarted")} />;
}

/** A log: what failed first, the whole of it below. */
export function LogView({ job }: { job?: JobRun }) {
  const log = job?.log?.trimEnd();
  const failing = job?.status === "failed" ? failingLines(log) : [];
  if (!log) return <p className="text-[13px] text-muted">{job?.status === "pending" || !job ? t("flow.pendingHint") : t("flow.noLog")}</p>;
  return (
    <>
      {failing.length > 0 && (
        <section>
          <h3 className="mb-1.5 text-[12px] font-semibold tracking-wide text-danger uppercase">{t("flow.failing")}</h3>
          <pre className="overflow-x-auto rounded-xl border border-danger/25 bg-danger-soft/50 px-3 py-2.5 font-mono text-[12px] leading-relaxed whitespace-pre text-fg">{failing.join("\n")}</pre>
        </section>
      )}
      <section>
        <h3 className="mb-1.5 text-[12px] font-semibold tracking-wide text-muted uppercase">{t("flow.log")}</h3>
        <pre className="max-h-[60vh] overflow-auto rounded-xl border border-hairline bg-code-bg px-3 py-2.5 font-mono text-[12px] leading-relaxed whitespace-pre">{log}</pre>
      </section>
    </>
  );
}

function ShipPanel({ project, run, node, job }: { project: Project; run: WorkflowRun; node: WorkflowNode; job?: JobRun }) {
  const forge = forgeOf(project);
  const steps = shipSteps(node, job, project.remote);
  return (
    <Scroll>
      <ol className="overflow-hidden rounded-xl border border-hairline bg-surface">
        {steps.map((st, i) => (
          <li key={st.id} className={cx("flex items-center gap-3 px-3.5 py-2.5", i > 0 && "border-t border-hairline", st.status === "pending" && "text-muted")}>
            <StatusDot status={st.status} />
            <span className="w-24 shrink-0 text-[13px] font-medium">{shipStepName(st.id, forge)}</span>
            <span className="min-w-0 flex-1 truncate text-[12.5px] text-muted">{st.summary ?? statusName(st.status)}</span>
            {st.url && (
              <a href={st.url} target="_blank" rel="noreferrer" className="inline-flex shrink-0 items-center gap-1 text-[12px] text-link hover:underline">
                {t("flow.open")}
                <ExternalLink className="size-3" />
              </a>
            )}
          </li>
        ))}
      </ol>
      <ShipRepos project={project} run={run} job={job} />
      {run.pr && !steps.some((st) => st.url === run.pr!.url) && (
        <a href={run.pr.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 self-start text-[13px] text-link hover:underline">
          {requestShort(forge)} #{run.pr.number}
          <ExternalLink className="size-3.5" />
        </a>
      )}
      {job?.log && <LogView job={job} />}
    </Scroll>
  );
}

/**
 * A project of many repositories: a row per repository the ship reached, with its pull request and whether it merged.
 * Merging stopped part way (some merged, the ship failed): the ones not merged are red.
 */
function ShipRepos({ project, run, job }: { project: Project; run: WorkflowRun; job?: JobRun }) {
  const forge = forgeOf(project);
  const rows = (project.repos ?? []).filter((r) => run.prs?.[r.path] || run.merged?.includes(r.path));
  if (!rows.length) return null;
  const partial = job?.status === "failed" && !!run.merged?.length;
  return (
    <ol className="overflow-hidden rounded-xl border border-hairline bg-surface">
      {rows.map((r, i) => {
        const pr = run.prs?.[r.path];
        const merged = run.merged?.includes(r.path);
        const status = merged ? "passed" : partial ? "failed" : job?.status === "running" ? "running" : "pending";
        return (
          <li key={r.path} className={cx("flex items-center gap-3 px-3.5 py-2.5", i > 0 && "border-t border-hairline")}>
            <StatusDot status={status} />
            <span className="w-24 shrink-0 truncate font-mono text-[12.5px]">{r.path}</span>
            <span className={cx("min-w-0 flex-1 truncate text-[12.5px]", status === "failed" ? "text-danger" : "text-muted")}>
              {merged ? t("flow.repo.merged") : partial ? t("flow.repo.notMerged") : t("flow.repo.open")}
            </span>
            {pr && (
              <a href={pr.url} target="_blank" rel="noreferrer" className="inline-flex shrink-0 items-center gap-1 text-[12px] text-link hover:underline">
                {requestShort(forge)} #{pr.number}
                <ExternalLink className="size-3" />
              </a>
            )}
          </li>
        );
      })}
    </ol>
  );
}
