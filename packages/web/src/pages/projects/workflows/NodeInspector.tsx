// The builder's right pane: one step set up (kind, name, agent, brain/model/effort, instructions, commands, may
// fail, where a failure goes, how to merge, where it stands), or, with no step picked, the workflow's own settings.

import { useEffect, useState, type ReactNode } from "react";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Columns3, Plus, Trash2, X } from "lucide-react";
import type { Project } from "@piomio/shared";
import { MAX_ROUNDS, nodeThinks, nodeWrites, WORKFLOW_NODE_KINDS, type Workflow, type WorkflowNode, type WorkflowProblem } from "@piomio/shared/workflows";
import { useStore } from "../../../lib/store";
import { agents, ensureAgents, session } from "../../../state/app";
import { ensureThinking, effortName, thinking } from "../../../state/thinking";
import { cx, Field, IconButton, Input, Select, Textarea, Toggle } from "../../../components/ui";
import { BrainMark } from "../BrainMark";
import { brainId, KIND_ICON, kindHint, kindName, stageLabel } from "./kinds";
import { problemText } from "./problems";
import { t } from "../../../i18n";

const chip = (on: boolean) =>
  cx(
    "inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-[12px] font-medium transition-colors",
    on ? "border-accent bg-accent text-accent-fg" : "border-border text-muted hover:border-fg/30 hover:text-fg",
  );

export interface Move {
  left?: () => void;
  right?: () => void;
  up?: () => void;
  down?: () => void;
  split?: () => void;
}

/** The brains the hub has, by id, with their models and efforts (from the agent's thinking view). */
function useBrainOptions(agentId: string | undefined) {
  const views = useStore(thinking);
  useEffect(() => {
    if (agentId) ensureThinking(agentId);
  }, [agentId]);
  const view = agentId ? views[agentId] : undefined;
  const out: Array<{ id: string; label: string; models: Array<{ id: string; name: string }>; efforts: string[] }> = [];
  for (const b of view?.brains ?? []) {
    const id = brainId(b.ref);
    if (!id || out.some((o) => o.id === id)) continue;
    out.push({ id, label: b.label.split(" · ")[0], models: b.models, efforts: b.efforts });
  }
  return out;
}

export function NodeInspector({
  project,
  workflow,
  node,
  stageIndex,
  problems,
  onPatch,
  onRemove,
  move,
}: {
  project: Project;
  workflow: Workflow;
  node: WorkflowNode;
  stageIndex: number;
  problems: WorkflowProblem[];
  onPatch: (patch: Partial<WorkflowNode>, coalesce?: string) => void;
  onRemove: () => void;
  move: Move;
}) {
  const s = useStore(session);
  const team = useStore(agents);
  useEffect(() => ensureAgents(), []);
  const allowed = (team ?? []).filter((a) => !project.agents?.length || project.agents.includes(a.id));
  const thinkingAgent = node.agent ?? project.lead ?? s?.defaultAgent;
  const brains = useBrainOptions(thinkingAgent);
  const Icon = KIND_ICON[node.kind];
  const th = node.thinking ?? {};
  const brain = brains.find((b) => b.id === brainId(th.brain));
  const setThinking = (patch: Partial<NonNullable<WorkflowNode["thinking"]>>) => {
    const next = { ...th, ...patch };
    for (const k of Object.keys(next) as Array<keyof typeof next>) if (next[k] === undefined || next[k] === "") delete next[k];
    onPatch({ thinking: Object.keys(next).length ? next : undefined });
  };
  const stage = workflow.stages[stageIndex];
  const writers = stage.nodes.filter((n) => n.id !== node.id && nodeWrites(n.kind)).length;
  const id = `node-${node.id}`;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-hairline bg-surface-2">
          <Icon className="size-[18px]" />
        </span>
        <div className="min-w-0 flex-1">
          <Select
            aria-label={t("workflow.node.kind")}
            value={node.kind}
            onChange={(e) => onPatch({ kind: e.target.value as WorkflowNode["kind"] })}
            className="h-8 border-transparent bg-transparent px-0 text-[14px] font-semibold hover:border-border hover:px-2 focus:px-2"
          >
            {WORKFLOW_NODE_KINDS.map((k) => (
              <option key={k} value={k} disabled={nodeWrites(k) && writers > 0}>
                {kindName(k)}
              </option>
            ))}
          </Select>
          <p className="mt-0.5 text-[12px] leading-snug text-muted">{kindHint(node.kind)}</p>
        </div>
        <IconButton label={t("workflow.node.remove")} onClick={onRemove} className="text-muted hover:text-danger">
          <Trash2 className="size-4" />
        </IconButton>
      </div>

      {problems.length > 0 && (
        <div className="flex flex-col gap-1 rounded-lg bg-danger-soft px-3 py-2 text-[12.5px] text-danger">
          {problems.map((p, i) => (
            <span key={i}>{problemText(p)}</span>
          ))}
        </div>
      )}

      <Field label={t("workflow.node.title")}>
        <Input id={`${id}-title`} value={node.title ?? ""} placeholder={kindName(node.kind)} onChange={(e) => onPatch({ title: e.target.value }, `title:${node.id}`)} />
      </Field>

      {nodeThinks(node.kind) && (
        <>
          <Field label={t("workflow.node.agent")}>
            <Select value={node.agent ?? ""} onChange={(e) => onPatch({ agent: e.target.value || undefined })}>
              <option value="">{t("workflow.node.agentDefault")}</option>
              {allowed.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t("workflow.node.brain")} group>
            <div className="flex flex-wrap gap-1">
              <button type="button" className={chip(!th.brain)} onClick={() => setThinking({ brain: undefined, model: undefined, effort: undefined })}>
                {t("workflow.node.brainDefault")}
              </button>
              {brains.map((b) => (
                <button key={b.id} type="button" className={chip(brainId(th.brain) === b.id)} onClick={() => setThinking({ brain: b.id, model: undefined, effort: th.effort && b.efforts.includes(th.effort) ? th.effort : undefined })}>
                  <BrainMark brain={b.id} />
                  {b.label}
                </button>
              ))}
              {th.brain && !brain && <span className={chip(true)}>{th.brain}</span>}
            </div>
          </Field>
          {brain && brain.models.length > 0 && (
            <Field label={t("workflow.node.model")} group>
              <div className="flex flex-wrap gap-1">
                <button type="button" className={chip(!th.model)} onClick={() => setThinking({ model: undefined })}>
                  {t("thinking.default")}
                </button>
                {brain.models.map((m) => (
                  <button key={m.id} type="button" className={chip(th.model === m.id)} onClick={() => setThinking({ model: m.id })}>
                    {m.name}
                  </button>
                ))}
              </div>
            </Field>
          )}
          {brain && brain.efforts.length > 0 && (
            <Field label={t("workflow.node.effort")} group>
              <div className="flex flex-wrap gap-1">
                <button type="button" className={chip(!th.effort)} onClick={() => setThinking({ effort: undefined })}>
                  {t("thinking.default")}
                </button>
                {brain.efforts.map((e) => (
                  <button key={e} type="button" className={chip(th.effort === e)} onClick={() => setThinking({ effort: e })}>
                    {effortName(e)}
                  </button>
                ))}
              </div>
            </Field>
          )}
          <Field label={t("workflow.node.prompt")} hint={t("workflow.node.promptHint")}>
            <Textarea rows={4} value={node.prompt ?? ""} placeholder={t(`workflow.node.promptPlaceholder.${node.kind as "code" | "review" | "agent"}`)} onChange={(e) => onPatch({ prompt: e.target.value }, `prompt:${node.id}`)} />
          </Field>
        </>
      )}

      {node.kind === "run" && <Commands project={project} value={node.commands ?? []} onChange={(commands) => onPatch({ commands })} />}

      {node.kind === "merge" && (
        <Field label={t("workflow.node.method")} group>
          <div className="flex flex-wrap gap-1">
            {(["squash", "merge", "rebase"] as const).map((m) => (
              <button key={m} type="button" className={chip((node.method ?? "squash") === m)} onClick={() => onPatch({ method: m })}>
                {t(`workflow.method.${m}`)}
              </button>
            ))}
          </div>
        </Field>
      )}

      {node.kind !== "gate" && (
        <Field label={t("workflow.node.onFail")} hint={node.kind === "code" && !node.onFail ? t("workflow.node.onFailCode") : undefined}>
          <Select value={node.onFail ?? ""} onChange={(e) => onPatch({ onFail: e.target.value || undefined })}>
            <option value="">{t("workflow.node.onFailDefault")}</option>
            {workflow.stages.slice(0, stageIndex + 1).map((st) => (
              <option key={st.id} value={st.id}>
                {t("workflow.node.onFailStage", { stage: stageLabel(st) })}
              </option>
            ))}
            <option value="stop">{t("workflow.node.onFailStop")}</option>
          </Select>
        </Field>
      )}

      {node.kind !== "gate" && node.kind !== "merge" && (
        <div className="flex flex-col gap-1">
          <Toggle checked={!!node.allowFailure} onChange={(v) => onPatch({ allowFailure: v || undefined })} label={t("workflow.node.allowFailure")} />
          <span className="pl-[46px] text-xs text-muted">{t("workflow.node.allowFailureHint")}</span>
        </div>
      )}

      <div>
        <div className="mb-1.5 text-[13px] font-medium">{t("workflow.node.position")}</div>
        <div className="flex flex-wrap items-center gap-1">
          <MoveButton label={t("workflow.builder.moveLeft")} onClick={move.left}>
            <ArrowLeft className="size-4" />
          </MoveButton>
          <MoveButton label={t("workflow.builder.moveRight")} onClick={move.right}>
            <ArrowRight className="size-4" />
          </MoveButton>
          <MoveButton label={t("workflow.builder.moveUp")} onClick={move.up}>
            <ArrowUp className="size-4" />
          </MoveButton>
          <MoveButton label={t("workflow.builder.moveDown")} onClick={move.down}>
            <ArrowDown className="size-4" />
          </MoveButton>
          {move.split && (
            <button type="button" onClick={move.split} className="press ml-1 inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-[12.5px] text-muted hover:bg-surface-2 hover:text-fg">
              <Columns3 className="size-4" />
              {t("workflow.builder.ownStage")}
            </button>
          )}
        </div>
        <p className="mt-1 text-xs text-muted">{t("workflow.builder.moveHint")}</p>
      </div>
    </div>
  );
}

function MoveButton({ label, onClick, children }: { label: string; onClick?: () => void; children: ReactNode }) {
  return (
    <IconButton label={label} onClick={onClick} disabled={!onClick} className="border border-border">
      {children}
    </IconButton>
  );
}

/** A run step's commands: chips in order, the project's named commands offered, any command line typed. */
function Commands({ project, value, onChange }: { project: Project; value: string[]; onChange: (v: string[]) => void }) {
  const [draft, setDraft] = useState("");
  const named = Object.keys(project.run ?? {});
  const offer = named.filter((n) => !value.includes(n));
  const add = (c: string) => {
    const v = c.trim();
    if (v && !value.includes(v)) onChange([...value, v]);
    setDraft("");
  };
  return (
    <Field label={t("workflow.node.commands")} hint={t("workflow.node.commandsHint")} group>
      <div className="flex flex-col gap-1.5">
        {value.map((c, i) => (
          <div key={c + i} className="flex items-center gap-2 rounded-lg border border-hairline bg-surface-2/60 py-1 pr-1 pl-2.5">
            <span className="w-4 shrink-0 text-right font-mono text-[11px] text-muted tabular-nums">{i + 1}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-mono text-[12.5px]">{c}</span>
              {project.run?.[c] && <span className="block truncate font-mono text-[11px] text-muted">{project.run[c]}</span>}
            </span>
            <button type="button" aria-label={t("common.removeItem", { value: c })} onClick={() => onChange(value.filter((_, j) => j !== i))} className="rounded p-1 text-muted hover:bg-surface-3 hover:text-fg">
              <X className="size-3.5" />
            </button>
          </div>
        ))}
        {offer.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {offer.map((n) => (
              <button key={n} type="button" title={project.run[n]} onClick={() => add(n)} className="press inline-flex h-7 items-center gap-1 rounded-md border border-dashed border-border px-2 font-mono text-[12px] text-muted hover:border-fg/30 hover:text-fg">
                <Plus className="size-3" />
                {n}
              </button>
            ))}
          </div>
        )}
        <Input
          value={draft}
          placeholder={t("workflow.node.commandAdd")}
          className="h-8 font-mono text-[12.5px]"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => draft.trim() && add(draft)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add(draft);
            }
          }}
        />
      </div>
    </Field>
  );
}

/** With no step picked: the workflow's name, what it is for, its rounds and whether new tasks take it. */
export function WorkflowSettings({ workflow, problems, onChange }: { workflow: Workflow; problems: WorkflowProblem[]; onChange: (patch: Partial<Workflow>, coalesce?: string) => void }) {
  const rounds = problems.find((p) => p.key === "rounds");
  return (
    <div className="flex flex-col gap-5">
      <div>
        <div className="text-[14px] font-semibold">{t("workflow.builder.settings")}</div>
        <p className="mt-0.5 text-[12px] leading-snug text-muted">{t("workflow.builder.pickHint")}</p>
      </div>
      <Field label={t("workflow.builder.description")}>
        <Textarea rows={3} value={workflow.description ?? ""} placeholder={t("workflow.builder.descriptionPlaceholder")} onChange={(e) => onChange({ description: e.target.value }, "description")} />
      </Field>
      <Field label={t("workflow.builder.maxRounds")} hint={t("workflow.builder.maxRoundsHint")} error={rounds ? problemText(rounds) : undefined} group>
        <div className="flex items-center gap-1">
          <IconButton label={t("workflow.builder.fewer")} disabled={workflow.maxRounds <= 1} onClick={() => onChange({ maxRounds: Math.max(1, workflow.maxRounds - 1) })} className="border border-border">
            <span className="text-[15px] leading-none">−</span>
          </IconButton>
          <span className="w-10 text-center text-[15px] font-semibold tabular-nums">{workflow.maxRounds}</span>
          <IconButton label={t("workflow.builder.more")} disabled={workflow.maxRounds >= MAX_ROUNDS} onClick={() => onChange({ maxRounds: Math.min(MAX_ROUNDS, workflow.maxRounds + 1) })} className="border border-border">
            <span className="text-[15px] leading-none">+</span>
          </IconButton>
        </div>
      </Field>
      <div className="flex flex-col gap-1">
        <Toggle checked={!!workflow.isDefault} onChange={(v) => onChange({ isDefault: v || undefined })} label={t("workflow.builder.makeDefault")} />
        <span className="pl-[46px] text-xs text-muted">{t("workflow.builder.makeDefaultHint")}</span>
      </div>
    </div>
  );
}
