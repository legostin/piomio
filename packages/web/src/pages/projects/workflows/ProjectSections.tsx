// The project page's parts around its tasks: the composer on top ("What should be done?" with the workflow and the
// agent), the Workflows section (each as its pipeline, the default marked, "New workflow" → templates → builder) and
// Runs (the triggers and schedules that start tasks here). The chat does all of it too: each part has its way there.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation } from "wouter";
import { ArrowUp, ChevronDown, ChevronRight, Plus, Workflow as WorkflowIcon } from "lucide-react";
import type { Project } from "@piomio/shared";
import { QUICK_WORKFLOW, type ProjectStats, type ProjectStatsRow, type Workflow } from "@piomio/shared/workflows";
import { api, errorText } from "../../../lib/api";
import { useStore } from "../../../lib/store";
import type { MenuAnchor } from "../../../lib/menu";
import { formatUsd } from "../../../lib/spend";
import { changedTrigger, triggerUrl } from "../../../lib/triggers";
import { shortDuration } from "../../../lib/workflows";
import { agents, ensureAgents, hubEvents, session } from "../../../state/app";
import { openPanelItem } from "../../../state/panel";
import { toast } from "../../../state/toast";
import { projectStats, startProjectTask } from "../../../state/workflows";
import { AgentAvatar } from "../../../components/AgentAvatar";
import { ContextMenu, type MenuItem } from "../../../components/ContextMenu";
import { Badge, Button, cx, Spinner, Toggle } from "../../../components/ui";
import { typeInChat } from "../type-in-chat";
import { kindName } from "./kinds";
import { PipelineStrip } from "./Pipeline";
import { t } from "../../../i18n";

const anchorOf = (el: HTMLElement): MenuAnchor => {
  const r = el.getBoundingClientRect();
  return { box: { left: r.left, top: r.top, right: r.right, bottom: r.bottom } };
};

/** The project's workflows, the default first; a project with none has the built-in Quick. */
export function workflowsOf(p: Project): Workflow[] {
  const list = p.workflows ?? [];
  if (!list.length) return [{ ...QUICK_WORKFLOW, name: t("workflow.quick") }];
  return [...list].sort((a, b) => Number(!!b.isDefault) - Number(!!a.isDefault));
}

/** The agents that may work on the project (all of the team for an older project with no list). */
export function useProjectAgents(p: Project) {
  const team = useStore(agents);
  useEffect(() => ensureAgents(), []);
  return (team ?? []).filter((a) => !a.archived && (!p.agents?.length || p.agents.includes(a.id)));
}

// ---------- the composer ----------

export function TaskComposer({ project }: { project: Project }) {
  const [, navigate] = useLocation();
  const s = useStore(session);
  const flows = workflowsOf(project);
  const team = useProjectAgents(project);
  const [goal, setGoal] = useState("");
  const [flow, setFlow] = useState<string>();
  const [agent, setAgent] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState<{ anchor: MenuAnchor; items: MenuItem[]; label: string }>();
  const box = useRef<HTMLTextAreaElement>(null);
  const chosen = flows.find((w) => w.id === flow) ?? flows[0];
  const agentId = agent ?? project.lead ?? s?.defaultAgent;
  const who = team.find((a) => a.id === agentId);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [goal]);

  const submit = async () => {
    const text = goal.trim();
    if (!text || busy) return;
    setBusy(true);
    try {
      const task = await startProjectTask(project.id, { goal: text, ...(project.workflows?.length ? { workflow: chosen.id } : {}), ...(agentId ? { agent: agentId } : {}) });
      setGoal("");
      toast(t("projects.composer.started"), "success");
      navigate(`/projects/${encodeURIComponent(project.id)}/${encodeURIComponent(task.id)}`);
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="@container rounded-2xl border border-border bg-surface shadow-[0_1px_2px_rgb(0_0_0/0.04)] transition focus-within:border-muted focus-within:ring-[3px] focus-within:ring-fg/10">
      <textarea
        ref={box}
        rows={1}
        value={goal}
        onChange={(e) => setGoal(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void submit();
          }
        }}
        placeholder={t("projects.composer.placeholder")}
        aria-label={t("projects.composer.placeholder")}
        className="block max-h-[220px] min-h-[52px] w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-[14.5px] leading-relaxed outline-none placeholder:text-muted/70"
      />
      <div className="flex items-center gap-1 px-2 pb-2">
        <button
          type="button"
          onClick={(e) =>
            setMenu({
              anchor: anchorOf(e.currentTarget),
              label: t("projects.composer.workflow"),
              items: flows.map((w) => ({ id: w.id, label: w.isDefault ? `${w.name} · ${t("workflow.default")}` : w.name, hint: w.description, icon: <WorkflowIcon className="size-4" />, onSelect: () => setFlow(w.id) })),
            })
          }
          className="press flex h-8 min-w-0 items-center gap-1.5 rounded-lg px-2 text-[12.5px] text-muted hover:bg-surface-2 hover:text-fg"
          title={t("projects.composer.workflow")}
        >
          <WorkflowIcon className="size-3.5 shrink-0" />
          <span className="truncate font-medium">{chosen.name}</span>
          <ChevronDown className="size-3 shrink-0" />
        </button>
        <PipelineStrip stages={chosen.stages} size="dots" className="pointer-events-none ml-1 opacity-70 @max-md:hidden" />
        <span className="flex-1" />
        {team.length > 1 && (
          <button
            type="button"
            onClick={(e) =>
              setMenu({
                anchor: anchorOf(e.currentTarget),
                label: t("projects.composer.agent"),
                items: team.map((a) => ({ id: a.id, label: a.name, icon: <AgentAvatar id={a.id} name={a.name} avatar={a.avatar} size={16} />, onSelect: () => setAgent(a.id) })),
              })
            }
            className="press flex h-8 min-w-0 items-center gap-1.5 rounded-lg px-2 text-[12.5px] text-muted hover:bg-surface-2 hover:text-fg"
            title={t("projects.composer.agent")}
          >
            {who && <AgentAvatar id={who.id} name={who.name} avatar={who.avatar} size={18} />}
            <span className="truncate font-medium max-sm:hidden">{who?.name ?? agentId}</span>
            <ChevronDown className="size-3 shrink-0" />
          </button>
        )}
        <button
          type="button"
          aria-label={t("projects.composer.start")}
          title={t("projects.composer.start")}
          disabled={!goal.trim() || busy}
          onClick={() => void submit()}
          className="candy press flex size-8 shrink-0 items-center justify-center rounded-full disabled:opacity-30"
        >
          {busy ? <Spinner size={15} className="text-current" /> : <ArrowUp className="size-4" />}
        </button>
      </div>
      {menu && <ContextMenu anchor={menu.anchor} items={menu.items} label={menu.label} onClose={() => setMenu(undefined)} />}
    </div>
  );
}

// ---------- workflows ----------

export function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-1.5 flex h-7 items-center justify-between gap-2 px-2">
      <h2 className="text-[12px] font-semibold tracking-wide text-muted uppercase">{children}</h2>
      {action}
    </div>
  );
}

export function WorkflowsSection({ project, onOpen, onNew }: { project: Project; onOpen: (w: Workflow) => void; onNew: () => void }) {
  const list = workflowsOf(project);
  const own = !!project.workflows?.length;
  return (
    <section>
      <SectionTitle
        action={
          !project.archivedAt && (
            <Button size="sm" variant="ghost" icon={<Plus className="size-3.5" />} onClick={onNew}>
              {t("workflow.new")}
            </Button>
          )
        }
      >
        {t("workflow.section")}
      </SectionTitle>
      <div className="flex flex-col gap-2">
        {list.map((w) => (
          <button
            key={w.id}
            type="button"
            disabled={!own || !!project.archivedAt}
            onClick={() => onOpen(w)}
            className="press group flex flex-col gap-3 rounded-xl border border-hairline bg-surface px-3.5 py-3 text-left transition-colors enabled:hover:border-fg/20 enabled:hover:bg-surface-2/40 disabled:cursor-default"
          >
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate text-[13.5px] font-semibold">{w.name}</span>
              {(w.isDefault || !own) && <Badge>{t("workflow.default")}</Badge>}
              <span className="flex-1" />
              {own && <ChevronRight className="size-4 shrink-0 text-muted/50 transition-transform group-hover:translate-x-0.5" />}
            </div>
            {(w.description || !own) && <p className="-mt-2 text-[12.5px] leading-snug text-muted">{own ? w.description : t("workflow.quickHint")}</p>}
            <div className="no-scrollbar -mx-3.5 overflow-x-auto px-3.5 pb-0.5">
              <PipelineStrip stages={w.stages} size="full" remote={project.remote} />
            </div>
          </button>
        ))}
      </div>
    </section>
  );
}

// ---------- runs: triggers and schedules that start tasks here ----------

interface ProjectTrigger {
  id: string;
  name: string;
  kind: string;
  when: string;
  enabled: boolean;
  /** The workflow its tasks go through (the project's default when none). */
  workflow?: string;
}

export function RunsSection({ project }: { project: Project }) {
  const [, navigate] = useLocation();
  const s = useStore(session);
  const [list, setList] = useState<ProjectTrigger[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string>();
  useEffect(() => {
    let alive = true;
    const load = () =>
      api.get<ProjectTrigger[]>(`/api/projects/${encodeURIComponent(project.id)}/triggers`).then(
        (l) => alive && (setList(l), setFailed(false)),
        () => alive && setFailed(true),
      );
    void load();
    const off = hubEvents.on((e) => {
      if (changedTrigger(e) !== undefined) void load();
    });
    return () => {
      alive = false;
      off();
    };
  }, [project.id]);
  const add = () => void typeInChat(project.lead ?? s?.defaultAgent, t("projects.runs.request", { project: project.name }), navigate);
  const toggle = async (tr: ProjectTrigger, enabled: boolean) => {
    setBusy(tr.id);
    try {
      await api.patch(triggerUrl(tr.id), { enabled });
      setList((l) => l?.map((x) => (x.id === tr.id ? { ...x, enabled } : x)) ?? l);
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(undefined);
    }
  };
  if (failed && !list) return null;
  return (
    <section>
      <SectionTitle
        action={
          !project.archivedAt && (
            <Button size="sm" variant="ghost" icon={<Plus className="size-3.5" />} onClick={add}>
              {t("projects.runs.add")}
            </Button>
          )
        }
      >
        {t("projects.runs.title")}
      </SectionTitle>
      {!list ? (
        <div className="px-2 py-2">
          <Spinner size={14} />
        </div>
      ) : !list.length ? (
        <p className="px-2 text-[12.5px] leading-relaxed text-muted">{t("projects.runs.empty")}</p>
      ) : (
        <div className="overflow-hidden rounded-xl border border-hairline bg-surface">
          {list.map((tr, i) => (
            <div key={tr.id} className={cx("flex items-center gap-3 px-3.5 py-2.5", i > 0 && "border-t border-hairline", !tr.enabled && "opacity-60")}>
              <button type="button" onClick={() => openPanelItem("triggers", tr.id)} className="min-w-0 flex-1 text-left hover:underline-offset-2 [&:hover_.name]:underline">
                <div className="name truncate text-[13.5px] font-medium">{tr.name}</div>
                <div className="truncate text-[12px] text-muted">
                  {tr.when}
                  {tr.workflow && <> · {project.workflows?.find((w) => w.id === tr.workflow || w.name === tr.workflow)?.name ?? tr.workflow}</>}
                </div>
              </button>
              {busy === tr.id ? (
                <Spinner size={14} />
              ) : (
                <Toggle checked={tr.enabled} onChange={(v) => void toggle(tr, v)} label={<span className="sr-only">{tr.enabled ? t("triggers.detail.disable") : t("triggers.detail.enable")}</span>} />
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

// ---------- how the work went: the done tasks in a line, and behind it who ran what and how it passed ----------

/** "45s", "14m", "3h 20m": a span to the minute. */
function span(ms: number): string {
  const sec = Math.round(ms / 1000);
  const min = Math.round(sec / 60);
  return sec < 60 ? shortDuration(sec) : min < 60 ? `${min}m` : shortDuration(min * 60);
}

/**
 * The project's memory of its work (GET /api/projects/:id/stats): nothing until a few tasks finished, then one quiet
 * line that opens the rows. `ended`: the project's tasks that are over, so the numbers are read again when one ends.
 */
export function HistorySection({ project, ended }: { project: Project; ended: number }) {
  const team = useStore(agents);
  const [stats, setStats] = useState<ProjectStats>();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let alive = true;
    void projectStats(project.id).then(
      (s) => alive && setStats(s),
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [project.id, ended]);
  if (!stats?.enough || stats.projectId !== project.id) return null;
  const line = [
    t("projects.history.tasks", { n: stats.tasks.done, days: stats.days }),
    ...(stats.noRework !== undefined ? [t("projects.history.noRework", { pct: Math.round(stats.noRework * 100) })] : []),
    ...(stats.cost ? [t("projects.history.aTask", { usd: formatUsd(stats.cost.medianUsd) })] : []),
    ...(stats.time && stats.time.personMs >= 60_000 ? [t("projects.history.waited", { time: span(stats.time.personMs) })] : []),
  ].join(" · ");
  const more = (r: ProjectStatsRow) =>
    [...(r.avgUsd !== undefined ? [t("projects.history.aRun", { usd: formatUsd(r.avgUsd) })] : []), ...(r.avgAttemptMs !== undefined ? [t("projects.history.anAttempt", { time: span(r.avgAttemptMs) })] : [])].join(" · ");
  return (
    <section>
      <button
        type="button"
        aria-expanded={open}
        disabled={!stats.rows.length}
        onClick={() => setOpen((v) => !v)}
        className="press flex min-h-7 w-full items-start gap-1.5 rounded-lg px-2 py-1 text-left text-[12.5px] leading-snug text-muted enabled:hover:text-fg"
      >
        {stats.rows.length > 0 && <ChevronRight className={cx("mt-0.5 size-3.5 shrink-0 transition-transform", open && "rotate-90")} />}
        <span className="min-w-0">{line}</span>
      </button>
      {open && stats.rows.length > 0 && (
        <>
          <div className="mt-1.5 overflow-hidden rounded-xl border border-hairline bg-surface">
            {stats.rows.map((r, i) => {
              const who = team?.find((a) => a.id === r.agentId);
              return (
                <div key={`${r.kind} ${r.agentId} ${r.brain ?? ""} ${r.model ?? ""}`} className={cx("flex items-center gap-3 px-3.5 py-2.5", i > 0 && "border-t border-hairline")}>
                  <AgentAvatar id={r.agentId} name={who?.name ?? r.agentName} avatar={who?.avatar} size={24} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13.5px] font-medium">{who?.name ?? r.agentName}</div>
                    <div className="truncate text-[12px] text-muted">{[kindName(r.kind), r.brain, r.model].filter(Boolean).join(" · ")}</div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="text-[12.5px]">{t("projects.history.firstTry", { n: r.firstPass, runs: r.runs })}</div>
                    {more(r) && <div className="text-[12px] text-muted max-sm:hidden">{more(r)}</div>}
                  </div>
                </div>
              );
            })}
          </div>
          <p className="mt-1.5 px-2 text-[12px] leading-relaxed text-muted">{t("projects.history.note")}</p>
        </>
      )}
    </section>
  );
}
