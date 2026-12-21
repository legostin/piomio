// The pipeline strip, everywhere a workflow shows: stage columns left to right joined by lines, the parallel nodes
// of a stage stacked in its column on a rail. Three sizes: "dots" (a task's row: one dot per node), "icons" (template
// cards: a tile per node with its kind's icon) and "full" (the workflow list and the task page: chips with the kind,
// the name, the brain and a status dot; a click opens the node). Timings and summaries show on hover.

import { useEffect, useState } from "react";
import type { ForgeKind, JobRun, JobStatus, ShipStep, WorkflowNode, WorkflowStage } from "@piomio/shared/workflows";
import { nodeThinks } from "@piomio/shared/workflows";
import { formatCost, jobSeconds, jobStatus, shipSteps, shortDuration, stageStatus, type Mark } from "../../../lib/workflows";
import { cx } from "../../../components/ui";
import { BrainMark } from "../BrainMark";
import { brainId, KIND_ICON, nodeLabel, shipStepName, stageLabel, statusName } from "./kinds";

const DOT: Record<JobStatus, string> = {
  pending: "bg-fg/20",
  running: "bg-info",
  passed: "bg-success",
  failed: "bg-danger",
  waiting: "bg-warning",
  skipped: "border border-fg/25 bg-transparent",
};

/** A status as a dot: grey, pulsing, green, red, amber, hollow. */
export function StatusDot({ status, className, title }: { status: JobStatus; className?: string; title?: string }) {
  return (
    <span className={cx("relative inline-flex size-2 shrink-0", className)} title={title} aria-label={title ?? statusName(status)} role="img">
      {status === "running" && <span className="absolute inset-0 animate-ping rounded-full bg-info/60" />}
      <span className={cx("relative size-full rounded-full transition-colors duration-300", DOT[status])} />
    </span>
  );
}

/** The clock for timings of what is still going: ticks while `on`. */
export function useNow(on: boolean, ms = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [on, ms]);
  return now;
}

/** "Review · passed · 2m 05s · Codex: looks good" — a node's hover line. */
export function nodeTip(n: WorkflowNode, job: JobRun | undefined, now: number): string {
  const s = job?.status ?? "pending";
  const sec = jobSeconds(job, now);
  return [nodeLabel(n), statusName(s), sec !== undefined ? shortDuration(sec) : undefined, formatCost(job?.cost), job?.summary].filter(Boolean).join(" · ");
}

const MARK_CHIP: Record<Mark, string> = {
  added: "border-success/60 bg-success-soft",
  removed: "border-dashed border-danger/50 bg-danger-soft/50 opacity-70 [&_.node-label]:line-through",
  changed: "border-info/60 bg-info-soft",
};

const TONE_CHIP: Partial<Record<JobStatus, string>> = {
  running: "border-info/35",
  failed: "border-danger/45",
  waiting: "border-warning/50",
  skipped: "opacity-55",
};

export type StripSize = "dots" | "icons" | "full";

interface StripProps {
  stages: WorkflowStage[];
  /** A run's jobs (by node id): the dots' colours. Without it the strip shows the workflow itself. */
  jobs?: Record<string, JobRun>;
  /** The run's current stage, drawn a touch stronger. */
  at?: number;
  size: StripSize;
  selected?: string;
  onSelect?: (nodeId: string) => void;
  /** A proposal's diff: added, removed and changed nodes and stages. */
  marks?: Record<string, Mark>;
  stageMarks?: Record<string, Mark>;
  /** The project has a GitHub remote (what a ship step's progress line lists before it runs). */
  remote?: boolean;
  forge?: ForgeKind;
  className?: string;
}

const GEOMETRY = {
  icons: { h: 24, gap: 4, stub: 6, link: 10, head: 0 },
  full: { h: 36, gap: 6, stub: 10, link: 18, head: 22 },
  /** A run's chips carry a second line: the summary, or a ship step's progress. */
  run: { h: 46, gap: 6, stub: 10, link: 18, head: 22 },
} as const;
const geometry = (size: StripSize, run: boolean) => GEOMETRY[size === "icons" ? "icons" : run ? "run" : "full"];

export function PipelineStrip(props: StripProps) {
  const { stages, jobs, size } = props;
  const live = !!jobs && Object.values(jobs).some((j) => j.status === "running");
  const now = useNow(live && size !== "dots");
  if (size === "dots") return <Dots {...props} />;
  const g = geometry(size, !!jobs);
  // A stage's name is drawn only where it says more than its cards do: a name the person gave it, or a proposal's
  // mark on it. Any other name is made of its steps' names and would repeat them over the cards; with no stage to
  // name, the row of names is not drawn at all.
  const heads = size === "full" && stages.some((s) => namedStage(s, props.stageMarks));
  const head = heads ? g.head : 0;
  // As wide as its stages, never narrower: a strip longer than its box scrolls there (every place that shows one
  // scrolls it). A stage that gave way would let its column, which keeps its width, run over the line and the next card.
  return (
    <div className={cx("flex w-max items-start", props.className)} role="list">
      {stages.map((s, i) => {
        const before = i > 0 ? stageStatus(stages[i - 1], jobs) : undefined;
        return (
          <div key={s.id} className="flex shrink-0 items-start" role="listitem">
            {i > 0 && (
              <span
                aria-hidden
                className={cx("shrink-0 transition-colors duration-500", jobs && (before === "passed" || before === "skipped") ? "bg-success/45" : "bg-border")}
                style={{ width: g.link, height: 1, marginTop: head + g.h / 2 }}
              />
            )}
            <Column {...props} stage={s} index={i} now={now} heads={heads} />
          </div>
        );
      })}
    </div>
  );
}

/** Whether a stage's name adds to what its cards say (see PipelineStrip). */
function namedStage(s: WorkflowStage, stageMarks?: Record<string, Mark>): boolean {
  return !!s.title?.trim() || !!stageMarks?.[s.id];
}

function Column({ stage, index, jobs, at, size, selected, onSelect, marks, stageMarks, remote = true, forge, now, heads }: StripProps & { stage: WorkflowStage; index: number; now: number; heads: boolean }) {
  const g = geometry(size, !!jobs);
  const many = stage.nodes.length > 1;
  const sm = stageMarks?.[stage.id];
  const current = at === index;
  const rail = "absolute w-px bg-border";
  return (
    <div className={cx("flex shrink-0 flex-col", sm === "removed" && "opacity-60")}>
      {heads && (
        <div
          className={cx(
            "mb-1.5 h-4 max-w-[12rem] truncate text-[11px] leading-4 font-medium tracking-wide uppercase",
            many ? "px-[10px]" : "",
            current ? "text-fg" : "text-muted",
            sm === "added" && "text-success",
            sm === "removed" && "text-danger line-through",
          )}
          title={namedStage(stage, stageMarks) ? stageLabel(stage) : undefined}
        >
          {namedStage(stage, stageMarks) ? stageLabel(stage) : null}
        </div>
      )}
      <div className="relative flex flex-col" style={{ gap: g.gap }}>
        {many && (
          <>
            <span aria-hidden className={cx(rail, "left-0")} style={{ top: g.h / 2, bottom: g.h / 2 }} />
            <span aria-hidden className={cx(rail, "right-0")} style={{ top: g.h / 2, bottom: g.h / 2 }} />
          </>
        )}
        {stage.nodes.map((n) => (
          <div key={n.id} className="relative flex" style={many ? { paddingInline: g.stub } : undefined}>
            {many && (
              <>
                <span aria-hidden className="absolute top-1/2 left-0 h-px bg-border" style={{ width: g.stub }} />
                <span aria-hidden className="absolute top-1/2 right-0 h-px bg-border" style={{ width: g.stub }} />
              </>
            )}
            {/* A card as wide as its column: under a stage name wider than itself the line still starts at its edge. */}
            {size === "full" ? (
              <NodeChip node={n} job={jobs?.[n.id]} run={!!jobs} selected={selected === n.id} onSelect={onSelect} mark={marks?.[n.id]} now={now} fill remote={remote} forge={forge} />
            ) : (
              <NodeTile node={n} job={jobs?.[n.id]} run={!!jobs} mark={marks?.[n.id]} now={now} />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/** A node in the full strip: kind icon, name, brain, status dot. */
export function NodeChip({
  node,
  job,
  run,
  selected,
  onSelect,
  mark,
  now,
  fill,
  remote = true,
  forge,
}: {
  node: WorkflowNode;
  job?: JobRun;
  /** Part of a run: the status dot shows. */
  run: boolean;
  selected?: boolean;
  onSelect?: (id: string) => void;
  mark?: Mark;
  now: number;
  fill?: boolean;
  remote?: boolean;
  forge?: ForgeKind;
}) {
  const Icon = KIND_ICON[node.kind];
  const status = job?.status ?? "pending";
  const brain = nodeThinks(node.kind) ? brainId(node.thinking?.brain) : undefined;
  const sec = run ? jobSeconds(job, now) : undefined;
  const cost = formatCost(job?.cost);
  const cls = cx(
    "node-chip flex min-w-[7rem] items-center gap-2 rounded-lg border bg-surface px-2.5 text-left text-[12.5px] transition-[border-color,background-color,box-shadow] duration-200",
    run ? "h-[46px]" : "h-9",
    // A running ship's line carries its steps: room for "push ✓ · PR #41 ✓ · CI ● · merge ·".
    run && node.kind === "ship" ? "max-w-[19rem]" : "max-w-[14rem]",
    fill && "w-full",
    mark ? MARK_CHIP[mark] : run ? (TONE_CHIP[status] ?? "border-hairline") : "border-hairline",
    selected && "border-fg/40 shadow-[0_0_0_3px_var(--hairline)]",
    onSelect && "press cursor-pointer hover:border-fg/25 hover:bg-surface-2/60",
  );
  const body = (
    <>
      <Icon className={cx("size-3.5 shrink-0", run && status === "failed" ? "text-danger" : "text-muted")} aria-hidden />
      {run ? (
        <span className="min-w-0 flex-1">
          <span className="node-label block truncate leading-tight font-medium">{nodeLabel(node)}</span>
          <span className="mt-0.5 block truncate text-[11px] leading-tight text-muted">
            {node.kind === "ship" ? <ShipProgress steps={shipSteps(node, job, remote)} forge={forge} /> : (job?.summary ?? statusName(status))}
          </span>
        </span>
      ) : (
        <span className="node-label min-w-0 flex-1 truncate font-medium">{nodeLabel(node)}</span>
      )}
      {brain && <BrainMark brain={brain} />}
      {run && sec !== undefined && (status === "running" || selected) && <span className="shrink-0 font-mono text-[10.5px] text-muted tabular-nums">{shortDuration(sec)}</span>}
      {run && cost && status !== "running" && !selected && <span className="shrink-0 font-mono text-[10.5px] text-muted tabular-nums">{cost}</span>}
      {run && <StatusDot status={status} />}
    </>
  );
  const title = run ? nodeTip(node, job, now) : nodeLabel(node);
  if (!onSelect)
    return (
      <div className={cls} title={title}>
        {body}
      </div>
    );
  return (
    <button type="button" className={cls} title={title} aria-pressed={selected} onClick={() => onSelect(node.id)}>
      {body}
    </button>
  );
}

function NodeTile({ node, job, run, mark, now }: { node: WorkflowNode; job?: JobRun; run: boolean; mark?: Mark; now: number }) {
  const Icon = KIND_ICON[node.kind];
  const status = job?.status ?? "pending";
  return (
    <span
      className={cx(
        "relative flex size-6 shrink-0 items-center justify-center rounded-md border bg-surface text-muted",
        mark ? MARK_CHIP[mark] : "border-hairline",
        run && status === "failed" && "text-danger",
      )}
      title={run ? nodeTip(node, job, now) : nodeLabel(node)}
    >
      <Icon className="size-3.5" aria-hidden />
      {run && <StatusDot status={status} className="absolute -top-0.5 -right-0.5 size-1.5 ring-2 ring-surface" />}
    </span>
  );
}

/** The smallest strip: a dot per node, parallel ones stacked, for a task's row. */
function Dots({ stages, jobs, at, className }: StripProps) {
  const now = Date.now();
  return (
    <span className={cx("inline-flex items-center", className)} role="img" aria-label={stages.map((s) => `${stageLabel(s)}: ${statusName(stageStatus(s, jobs))}`).join(", ")}>
      {stages.map((s, i) => (
        <span key={s.id} className="flex items-center">
          {i > 0 && <span aria-hidden className="h-px w-2 bg-border" />}
          <span className={cx("flex flex-col gap-[3px] rounded-full", at === i && "outline-2 outline-offset-1 outline-fg/10")}>
            {s.nodes.map((n) => (
              <StatusDot key={n.id} status={jobStatus(jobs, n.id)} title={nodeTip(n, jobs?.[n.id], now)} className="size-[7px]" />
            ))}
          </span>
        </span>
      ))}
    </span>
  );
}

const GLYPH: Record<JobStatus, string> = { pending: "·", running: "●", passed: "✓", failed: "✗", waiting: "●", skipped: "–" };
const GLYPH_TONE: Record<JobStatus, string> = {
  pending: "text-muted/60",
  running: "text-info animate-pulse",
  passed: "text-success",
  failed: "text-danger",
  waiting: "text-warning",
  skipped: "text-muted/60",
};

/** A ship step's progress in a line: "push ✓ · PR #41 ✓ · CI ● · merge ·". */
export function ShipProgress({ steps, forge }: { steps: ShipStep[]; forge?: ForgeKind }) {
  // A passed commit goes without saying once anything follows it.
  const shown = steps.filter((st, i) => !(st.id === "commit" && st.status === "passed" && i < steps.length - 1));
  return (
    <>
      {shown.map((st, i) => (
        <span key={st.id} className={cx(st.status === "pending" && "text-muted/70")}>
          {i > 0 && <span className="text-muted/50"> · </span>}
          {shipStepName(st.id, forge)}
          {st.id === "pr" && st.summary?.startsWith("#") ? ` ${st.summary}` : ""} <span className={GLYPH_TONE[st.status]}>{GLYPH[st.status]}</span>
        </span>
      ))}
    </>
  );
}
