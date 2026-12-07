// The workflow builder: a full-height sheet over the project. Stages run left to right as columns of step cards (the
// steps of a stage run at once); "+" between stages adds a stage, "+" under a stage a parallel step — each a step the
// person describes in words, its doer picked from them and shown as a badge they can switch; a click on a step opens
// it on the right. Steps and stages move by drag, by the arrows, or Alt+arrows on a focused step. Problems
// show where they are, as the hub would refuse them. On top, "Describe a change": the person's words become a
// proposal the hub's quick model makes, shown as a diff to apply or discard; "Edit in chat" takes the same words to
// the project's agent instead (the interface law: the chat can do all of it). Undo with ⌘Z inside the sheet.

import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useLocation } from "wouter";
import { AlertCircle, ArrowLeft, ArrowRight, Check, CircleCheck, MessageSquare, Monitor, Plus, Redo2, Sparkles, Trash2, Undo2, X } from "lucide-react";
import type { Project } from "@piomio/shared";
import { allRemote, nodeThinks, nodeWrites, validateWorkflow, type Workflow, type WorkflowNode, type WorkflowNodeKind, type WorkflowStage } from "@piomio/shared/workflows";
import {
  aloneKind,
  canAddNode,
  canAddStage,
  cleanWorkflow,
  commit,
  diffIsEmpty,
  diffWorkflows,
  historyOf,
  insertNode,
  insertStage,
  moveNode,
  moveStage,
  patchNode,
  patchStage,
  problemsOf,
  redo,
  removeNode,
  removeStage,
  splitNode,
  undo,
  type History,
  type Mark,
} from "../../../lib/workflows";
import { errorText } from "../../../lib/api";
import { useStore } from "../../../lib/store";
import type { MenuAnchor } from "../../../lib/menu";
import { agents, machineActivity, session } from "../../../state/app";
import { deleteWorkflow, draftWorkflow, saveWorkflow } from "../../../state/workflows";
import { toast } from "../../../state/toast";
import { ContextMenu, type MenuItem } from "../../../components/ContextMenu";
import { Button, cx, IconButton, Modal, Spinner } from "../../../components/ui";
import { WindowTitlebar } from "../../../components/WindowTitlebar";
import { BrainMark } from "../BrainMark";
import { typeInChat } from "../type-in-chat";
import { brainId, KIND_ICON, kindHint, kindName, stageLabel, stepBadge, WHO, whoName } from "./kinds";
import { StepComposer } from "./StepComposer";
import { stepWords, switchKind } from "../../../lib/step-words";
import { NodeInspector, WorkflowSettings, type Move } from "./NodeInspector";
import { PipelineStrip } from "./Pipeline";
import { problemText, problemWhere } from "./problems";
import { effortName } from "../../../state/thinking";
import { t } from "../../../i18n";

type Drag = { kind: "node"; id: string } | { kind: "stage"; index: number };
const DRAG_TYPE = "application/x-piomio-workflow";

const sameWorkflow = (a: Workflow, b: Workflow) => JSON.stringify(cleanWorkflow(a)) === JSON.stringify(cleanWorkflow(b));

export function WorkflowBuilder({ project, initial, onClose }: { project: Project; initial: Workflow; onClose: () => void }) {
  const [, navigate] = useLocation();
  const s = useStore(session);
  const [h, setH] = useState<History<Workflow>>(() => historyOf(initial));
  const w = h.present;
  const [selected, setSelected] = useState<string>();
  const [menu, setMenu] = useState<{ anchor: MenuAnchor; items: MenuItem[]; label: string }>();
  /** Where a new step goes while the person says what it does. */
  const [adding, setAdding] = useState<{ anchor: MenuAnchor; stage: number; parallel: boolean }>();
  const [drag, setDrag] = useState<Drag>();
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState<"delete" | "close">();
  const [words, setWords] = useState("");
  const [drafting, setDrafting] = useState(false);
  const [proposal, setProposal] = useState<{ workflow: Workflow; said?: string }>();
  const isNew = !initial.id;
  const problems = useMemo(() => validateWorkflow(w, { remote: project.remote, allRemote: allRemote(project), machine: project.machine }), [w, project]);
  const dirty = isNew || !sameWorkflow(w, initial);
  const panel = useRef<HTMLDivElement>(null);

  const edit = (next: Workflow | ((w: Workflow) => Workflow), coalesce?: string) => setH((x) => commit(x, typeof next === "function" ? next(x.present) : next, coalesce));
  const found = selected ? w.stages.findIndex((st) => st.nodes.some((n) => n.id === selected)) : -1;
  const node = found >= 0 ? w.stages[found].nodes.find((n) => n.id === selected) : undefined;

  const close = () => (dirty && !isNew ? setConfirm("close") : onClose());
  const closeRef = useRef(close);
  closeRef.current = close;

  // Escape closes (asking first about unsaved changes); ⌘Z / ⇧⌘Z undo and redo outside text fields.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (menu || adding || confirm) return;
      const typing = e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
      if (e.key === "Escape" && !typing) {
        e.preventDefault();
        if (proposal) setProposal(undefined);
        else if (selected) setSelected(undefined);
        else closeRef.current();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && !typing) {
        e.preventDefault();
        setH((x) => (e.shiftKey ? redo(x) : undo(x)));
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "y" && !typing) {
        e.preventDefault();
        setH(redo);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menu, adding, confirm, proposal, selected]);

  useEffect(() => panel.current?.focus(), []);

  // One ship per workflow, alone in its stage.
  const shipped = w.stages.some((st) => st.nodes.some((n) => n.kind === "ship"));
  const addStageAt = (at: number, anchor: MenuAnchor) => setAdding({ anchor, stage: at, parallel: false });
  const addParallel = (stage: number, anchor: MenuAnchor) => setAdding({ anchor, stage, parallel: true });
  const addStep = (seed: Omit<WorkflowNode, "id">) => {
    if (!adding) return;
    const { kind, ...rest } = seed;
    const r = adding.parallel ? insertNode(w, adding.stage, kind, project, rest) : insertStage(w, adding.stage, kind, project, rest);
    edit(r.workflow);
    setSelected(r.node);
    setAdding(undefined);
  };

  /** The card's badge: who does the step, switched from a menu. */
  const switchMenu = (node: WorkflowNode, anchor: MenuAnchor) => {
    const st = w.stages.find((x) => x.nodes.some((n) => n.id === node.id))!;
    const writerBeside = st.nodes.some((n) => n.id !== node.id && nodeWrites(n.kind));
    const otherShip = w.stages.some((x) => x.nodes.some((n) => n.id !== node.id && n.kind === "ship"));
    setMenu({
      anchor,
      label: t("workflow.step.switch"),
      items: WHO.filter((k) => k !== node.kind && !(nodeWrites(k) && writerBeside) && !(k === "ship" && (st.nodes.length > 1 || otherShip))).map((k) => {
        const Icon = KIND_ICON[k];
        return { id: k, label: whoName(k), hint: kindHint(k), icon: <Icon className="size-4" />, onSelect: () => edit((x) => patchNode(x, node.id, switchKind(node, k, project))) };
      }),
    });
  };

  const moves = (id: string): Move => {
    const si = w.stages.findIndex((st) => st.nodes.some((n) => n.id === id));
    if (si < 0) return {};
    const st = w.stages[si];
    const ni = st.nodes.findIndex((n) => n.id === id);
    const alone = st.nodes.length === 1;
    const n = st.nodes[ni];
    const fits = (target: WorkflowStage) => canAddNode(target) && !aloneKind(n.kind) && !target.nodes.some((x) => aloneKind(x.kind));
    // Left/right: alone in its stage, the stage moves; otherwise the step joins the neighbouring stage when it may.
    const side = (d: -1 | 1) => {
      const ti = si + d;
      if (ti < 0 || ti >= w.stages.length) return undefined;
      if (alone) return () => edit(moveStage(w, si, ti));
      return fits(w.stages[ti]) ? () => edit(moveNode(w, id, ti, w.stages[ti].nodes.length)) : () => edit(splitNode(w, id, d < 0 ? si : si + 1));
    };
    return {
      left: side(-1),
      right: side(1),
      up: ni > 0 ? () => edit(moveNode(w, id, si, ni - 1)) : undefined,
      down: ni < st.nodes.length - 1 ? () => edit(moveNode(w, id, si, ni + 1)) : undefined,
      split: alone ? undefined : () => edit(splitNode(w, id, si + 1)),
    };
  };

  const onCardKey = (e: KeyboardEvent, id: string) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      setSelected(id);
      return;
    }
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      edit(removeNode(w, id));
      setSelected(undefined);
      return;
    }
    if (!e.altKey) return;
    const m = moves(id);
    const go = { ArrowLeft: m.left, ArrowRight: m.right, ArrowUp: m.up, ArrowDown: m.down }[e.key];
    if (go) {
      e.preventDefault();
      go();
      // The card keeps the keyboard after it moved.
      requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-node-card="${id}"]`)?.focus());
    }
  };

  // ----- drag and drop -----
  const startDrag = (e: DragEvent, d: Drag) => {
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(d));
    setDrag(d);
  };
  const allow = (e: DragEvent) => {
    if (!drag) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
  };
  const dropOnGap = (at: number) => {
    if (!drag) return;
    if (drag.kind === "stage") edit(moveStage(w, drag.index, drag.index < at ? at - 1 : at));
    else edit(splitNode(w, drag.id, at));
    setDrag(undefined);
  };
  const dropOnStage = (stage: number, index?: number) => {
    if (!drag || drag.kind !== "node") return;
    const st = w.stages[stage];
    const n = w.stages.flatMap((x) => x.nodes).find((x) => x.id === drag.id);
    const own = st.nodes.some((x) => x.id === drag.id);
    if (!n || (!own && (!canAddNode(st) || aloneKind(n.kind) || st.nodes.some((x) => aloneKind(x.kind))))) {
      setDrag(undefined);
      return;
    }
    edit(moveNode(w, drag.id, stage, index ?? st.nodes.length));
    setDrag(undefined);
  };

  // ----- words -----
  const propose = async () => {
    const text = words.trim();
    if (!text || drafting) return;
    setDrafting(true);
    try {
      const r = await draftWorkflow(project.id, text, cleanWorkflow(w));
      setProposal({ workflow: { ...r.workflow, id: w.id }, said: r.said });
      setSelected(undefined);
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setDrafting(false);
    }
  };
  const diff = useMemo(() => (proposal ? diffWorkflows(w, proposal.workflow) : undefined), [proposal, w]);
  const apply = () => {
    if (!proposal) return;
    edit(proposal.workflow);
    setProposal(undefined);
    setWords("");
  };

  const inChat = () => {
    const text = t(isNew ? "workflow.builder.chatRequestNew" : "workflow.builder.chatRequest", { name: w.name.trim() || initial.name, project: project.name }) + (words.trim() ? words.trim() : "");
    onClose();
    void typeInChat(project.lead ?? s?.defaultAgent, text, navigate);
  };

  const save = async () => {
    if (problems.length || saving) return;
    setSaving(true);
    try {
      await saveWorkflow(project.id, cleanWorkflow(w));
      toast(t("workflow.builder.saved", { name: w.name.trim() }), "success");
      onClose();
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    setSaving(true);
    try {
      await deleteWorkflow(project.id, initial.id);
      toast(t("workflow.builder.deleted", { name: initial.name }), "success");
      onClose();
    } catch (e) {
      toast(errorText(e), "error");
      setSaving(false);
    }
  };

  const topProblems = problems.filter((p) => !p.stage);
  const nameProblem = problems.find((p) => p.key === "noName");

  return createPortal(
    <div className="window-modal fixed inset-0 z-50 flex flex-col">
      <div className="animate-fade absolute inset-0 bg-scrim" onClick={close} />
      <WindowTitlebar className="absolute inset-x-0 top-0 z-10" />
      <div
        ref={panel}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={w.name || t("workflow.builder.titleNew")}
        className="animate-zoom relative mx-auto mt-[max(var(--owl-safe-top),12px)] flex min-h-0 w-full max-w-[1400px] flex-1 flex-col overflow-hidden rounded-t-3xl border border-hairline bg-surface shadow-pop outline-none sm:mx-3 sm:mb-3 sm:w-auto sm:rounded-2xl xl:mx-auto xl:w-[calc(100%-24px)]"
      >
        {/* Name, history, the ways out */}
        <header className="flex shrink-0 items-center gap-2 border-b border-hairline py-2 pr-2 pl-4">
          <input
            value={w.name}
            onChange={(e) => edit({ ...w, name: e.target.value }, "name")}
            placeholder={t("workflow.builder.namePlaceholder")}
            aria-label={t("workflow.builder.name")}
            aria-invalid={!!nameProblem}
            className={cx(
              "h-9 min-w-0 flex-1 rounded-lg bg-transparent px-2 -ml-2 text-[16px] font-semibold tracking-[-0.01em] outline-none placeholder:text-muted/60 hover:bg-surface-2/70 focus:bg-surface-2/70",
              nameProblem && "placeholder:text-danger/60",
            )}
          />
          {w.isDefault && <span className="rounded-md bg-surface-2 px-1.5 py-0.5 text-[11.5px] font-medium text-muted max-sm:hidden">{t("workflow.default")}</span>}
          <div className="flex items-center">
            <IconButton label={t("workflow.builder.undo")} onClick={() => setH(undo)} disabled={!h.past.length}>
              <Undo2 className="size-4" />
            </IconButton>
            <IconButton label={t("workflow.builder.redo")} onClick={() => setH(redo)} disabled={!h.future.length}>
              <Redo2 className="size-4" />
            </IconButton>
          </div>
          {!isNew && (
            <IconButton label={t("workflow.builder.delete")} onClick={() => setConfirm("delete")} className="hover:text-danger">
              <Trash2 className="size-4" />
            </IconButton>
          )}
          <Button variant="primary" size="sm" loading={saving} disabled={!!problems.length || !dirty || !!proposal} onClick={() => void save()} className="ml-1">
            {t("workflow.builder.save")}
          </Button>
          <IconButton label={t("common.close")} onClick={close}>
            <X className="size-4" />
          </IconButton>
        </header>

        {/* Describe a change */}
        <div className="flex shrink-0 items-center gap-2 border-b border-hairline px-3 py-2">
          <form
            className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-xl border border-border bg-surface-2/50 pr-1 pl-3 transition focus-within:border-muted focus-within:bg-surface focus-within:ring-[3px] focus-within:ring-fg/10"
            onSubmit={(e) => {
              e.preventDefault();
              void propose();
            }}
          >
            {drafting ? <Spinner size={15} /> : <Sparkles className="size-4 shrink-0 text-muted" />}
            <input
              value={words}
              onChange={(e) => setWords(e.target.value)}
              placeholder={t("workflow.builder.describe")}
              aria-label={t("workflow.builder.describeLabel")}
              disabled={drafting}
              className="h-full min-w-0 flex-1 bg-transparent text-[13.5px] outline-none placeholder:text-muted/70"
            />
            {words.trim() && (
              <Button type="submit" size="sm" variant="ghost" disabled={drafting} className="h-7">
                {drafting ? t("workflow.builder.drafting") : t("workflow.builder.propose")}
              </Button>
            )}
          </form>
          <Button size="sm" variant="ghost" icon={<MessageSquare className="size-3.5" />} onClick={inChat} className="max-sm:px-2">
            <span className="max-sm:hidden">{t("workflow.builder.inChat")}</span>
          </Button>
        </div>

        <div className="flex min-h-0 flex-1 max-md:flex-col">
          {/* The canvas */}
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
            <div className="builder-canvas min-h-0 flex-1 overflow-auto" onClick={(e) => e.target === e.currentTarget && setSelected(undefined)}>
              {proposal && diff ? (
                <Proposal diff={diff} said={proposal.said} onApply={apply} onDiscard={() => setProposal(undefined)} />
              ) : (
                <div className="flex min-h-full w-max min-w-full items-start px-6 py-8" onClick={(e) => e.target === e.currentTarget && setSelected(undefined)}>
                  <Gap index={0} edge first drag={drag} onAdd={canAddStage(w) ? (a) => addStageAt(0, a) : undefined} onDrop={() => dropOnGap(0)} allow={allow} />
                  {w.stages.map((st, i) => (
                    <div key={st.id} className="flex items-start">
                      <StageColumn
                        stage={st}
                        index={i}
                        count={w.stages.length}
                        workflow={w}
                        problems={problems}
                        selected={selected}
                        drag={drag}
                        onSelect={setSelected}
                        onSwitch={switchMenu}
                        onTitle={(title) => edit(patchStage(w, i, { title }), `stage:${st.id}`)}
                        onMove={(to) => edit(moveStage(w, i, to))}
                        onRemove={() => {
                          edit(removeStage(w, i));
                          if (st.nodes.some((n) => n.id === selected)) setSelected(undefined);
                        }}
                        onAdd={canAddNode(st) && !st.nodes.some((n) => aloneKind(n.kind)) ? (a) => addParallel(i, a) : undefined}
                        onCardKey={onCardKey}
                        startDrag={startDrag}
                        endDrag={() => setDrag(undefined)}
                        allow={allow}
                        onDrop={(index) => dropOnStage(i, index)}
                        project={project}
                      />
                      <Gap index={i + 1} edge={i === w.stages.length - 1} drag={drag} onAdd={canAddStage(w) ? (a) => addStageAt(i + 1, a) : undefined} onDrop={() => dropOnGap(i + 1)} allow={allow} />
                    </div>
                  ))}
                </div>
              )}
            </div>
            {!proposal && <ProblemsBar problems={problems} workflow={w} onPick={(id) => id && setSelected(id)} top={topProblems.length} />}
          </div>

          {/* The inspector */}
          {!proposal && (
            <aside className="min-h-0 shrink-0 overflow-y-auto border-hairline bg-surface p-5 max-md:max-h-[45%] max-md:border-t md:w-[340px] md:border-l">
              {node ? (
                <NodeInspector
                  key={node.id}
                  project={project}
                  workflow={w}
                  node={node}
                  stageIndex={found}
                  problems={problemsOf(problems, w.stages[found].id, node.id)}
                  onPatch={(patch, coalesce) => edit((x) => patchNode(x, node.id, patch), coalesce)}
                  onRemove={() => {
                    edit(removeNode(w, node.id));
                    setSelected(undefined);
                  }}
                  move={moves(node.id)}
                />
              ) : (
                <WorkflowSettings workflow={w} problems={problems} onChange={(patch, coalesce) => edit((x) => ({ ...x, ...patch }), coalesce)} />
              )}
            </aside>
          )}
        </div>
      </div>
      {menu && <ContextMenu anchor={menu.anchor} items={menu.items} label={menu.label} onClose={() => setMenu(undefined)} />}
      {adding && (
        <StepComposer
          anchor={adding.anchor}
          project={project}
          place={
            adding.parallel
              ? { writerBeside: w.stages[adding.stage]?.nodes.some((n) => nodeWrites(n.kind)), shipAllowed: false }
              : { shipAllowed: !shipped }
          }
          onAdd={addStep}
          onClose={() => setAdding(undefined)}
        />
      )}
      <Modal
        open={confirm === "delete"}
        onClose={() => setConfirm(undefined)}
        title={t("workflow.builder.deleteTitle", { name: initial.name })}
        footer={
          <>
            <Button onClick={() => setConfirm(undefined)}>{t("common.cancel")}</Button>
            <Button variant="danger" loading={saving} onClick={() => void remove()}>
              {t("workflow.builder.delete")}
            </Button>
          </>
        }
      >
        <p className="text-[13.5px] leading-relaxed">{t("workflow.builder.deleteBody")}</p>
      </Modal>
      <Modal
        open={confirm === "close"}
        onClose={() => setConfirm(undefined)}
        title={t("workflow.builder.unsavedTitle")}
        footer={
          <>
            <Button onClick={() => setConfirm(undefined)}>{t("workflow.builder.keepEditing")}</Button>
            <Button variant="danger" onClick={onClose}>
              {t("workflow.builder.discardChanges")}
            </Button>
          </>
        }
      >
        <p className="text-[13.5px] leading-relaxed">{t("workflow.builder.unsavedBody")}</p>
      </Modal>
    </div>,
    document.body,
  );
}

const anchorOf = (el: HTMLElement): MenuAnchor => {
  const r = el.getBoundingClientRect();
  return { box: { left: r.left, top: r.top, right: r.right, bottom: r.bottom } };
};

/** The space between two stages: the line through, "+" for a new stage there, a drop place for a dragged step. */
function Gap({ index, edge, first, drag, onAdd, onDrop, allow }: { index: number; edge?: boolean; first?: boolean; drag?: Drag; onAdd?: (a: MenuAnchor) => void; onDrop: () => void; allow: (e: DragEvent) => void }) {
  const [over, setOver] = useState(false);
  const useful = drag && !(drag.kind === "stage" && (drag.index === index || drag.index === index - 1));
  return (
    <div
      className="group/gap relative flex w-12 shrink-0 self-stretch"
      onDragOver={(e) => {
        if (!useful) return;
        allow(e);
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        if (useful) onDrop();
      }}
    >
      {!first && !edge && <span aria-hidden className="absolute inset-x-0 top-[61px] h-px bg-border" />}
      {!first && edge && <span aria-hidden className="absolute top-[61px] left-0 h-px w-3 bg-border" />}
      {over && <span aria-hidden className="absolute inset-y-6 left-1/2 w-0.5 -translate-x-1/2 rounded-full bg-fg/50" />}
      {onAdd && (
        <button
          type="button"
          aria-label={t("workflow.builder.addStage")}
          title={t("workflow.builder.addStage")}
          onClick={(e) => onAdd(anchorOf(e.currentTarget))}
          className={cx(
            "press absolute top-[49px] left-1/2 flex size-6 -translate-x-1/2 items-center justify-center rounded-full border border-border bg-surface text-muted shadow-[0_1px_2px_rgb(0_0_0/0.06)] transition-opacity hover:border-fg/30 hover:text-fg focus-visible:opacity-100",
            edge && !first ? "opacity-100" : "opacity-0 group-hover/gap:opacity-100",
            drag && "pointer-events-none opacity-0",
          )}
        >
          <Plus className="size-3.5" />
        </button>
      )}
    </div>
  );
}

function StageColumn({
  stage,
  index,
  count,
  workflow,
  problems,
  selected,
  drag,
  onSelect,
  onSwitch,
  onTitle,
  onMove,
  onRemove,
  onAdd,
  onCardKey,
  startDrag,
  endDrag,
  allow,
  onDrop,
  project,
}: {
  stage: WorkflowStage;
  index: number;
  count: number;
  workflow: Workflow;
  problems: ReturnType<typeof validateWorkflow>;
  selected?: string;
  drag?: Drag;
  onSelect: (id: string) => void;
  onSwitch: (node: WorkflowNode, anchor: MenuAnchor) => void;
  onTitle: (title: string) => void;
  onMove: (to: number) => void;
  onRemove: () => void;
  onAdd?: (a: MenuAnchor) => void;
  onCardKey: (e: KeyboardEvent, id: string) => void;
  startDrag: (e: DragEvent, d: Drag) => void;
  endDrag: () => void;
  allow: (e: DragEvent) => void;
  onDrop: (index?: number) => void;
  project: Project;
}) {
  const [over, setOver] = useState(false);
  const own = problemsOf(problems, stage.id);
  const many = stage.nodes.length > 1;
  const nodeDrag = drag?.kind === "node" && !stage.nodes.some((n) => n.id === drag.id);
  return (
    <div
      className={cx("group/stage flex w-[224px] shrink-0 flex-col rounded-2xl p-1.5 transition-colors", over && "bg-fg/[0.04] ring-1 ring-fg/15")}
      onDragOver={(e) => {
        if (drag?.kind !== "node") return;
        allow(e);
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        onDrop();
      }}
    >
      <div
        className="flex h-8 items-center gap-0.5 pl-0.5"
        draggable
        onDragStart={(e) => startDrag(e, { kind: "stage", index })}
        onDragEnd={endDrag}
      >
        <span className="w-5 shrink-0 text-center font-mono text-[10.5px] text-muted/70 tabular-nums">{index + 1}</span>
        <input
          value={stage.title ?? ""}
          placeholder={stageLabel({ ...stage, title: undefined })}
          onChange={(e) => onTitle(e.target.value)}
          aria-label={t("workflow.builder.stageTitle", { n: index + 1 })}
          className="h-7 min-w-0 flex-1 truncate rounded-md bg-transparent px-1.5 text-[12px] font-semibold tracking-wide text-muted uppercase outline-none placeholder:text-muted hover:bg-surface-2 focus:bg-surface-2 focus:text-fg focus:normal-case"
        />
        <span className="flex items-center opacity-0 transition-opacity group-focus-within/stage:opacity-100 group-hover/stage:opacity-100">
          <StageButton label={t("workflow.builder.stageLeft")} disabled={index === 0} onClick={() => onMove(index - 1)}>
            <ArrowLeft className="size-3.5" />
          </StageButton>
          <StageButton label={t("workflow.builder.stageRight")} disabled={index === count - 1} onClick={() => onMove(index + 1)}>
            <ArrowRight className="size-3.5" />
          </StageButton>
          <StageButton label={t("workflow.builder.stageRemove")} onClick={onRemove} danger>
            <Trash2 className="size-3.5" />
          </StageButton>
        </span>
      </div>
      {own.length > 0 && (
        <div className="mx-1 mb-1 flex flex-col gap-0.5 text-[11.5px] leading-snug text-danger">
          {own.map((p, i) => (
            <span key={i}>{problemText(p)}</span>
          ))}
        </div>
      )}
      <div className={cx("relative mt-1 flex flex-col gap-2", many && "border-l-2 border-hairline pl-2")}>
        {stage.nodes.map((n, ni) => (
          <NodeCard
            key={n.id}
            node={n}
            problems={problemsOf(problems, stage.id, n.id)}
            selected={selected === n.id}
            dragging={drag?.kind === "node" && drag.id === n.id}
            onSelect={() => onSelect(n.id)}
            onSwitch={(a) => onSwitch(n, a)}
            onKey={(e) => onCardKey(e, n.id)}
            onDragStart={(e) => {
              e.stopPropagation();
              startDrag(e, { kind: "node", id: n.id });
            }}
            onDragEnd={endDrag}
            onDropBefore={drag?.kind === "node" && drag.id !== n.id ? () => onDrop(ni) : undefined}
            workflow={workflow}
            project={project}
          />
        ))}
        {nodeDrag && over && <div className="h-12 rounded-xl border-2 border-dashed border-fg/20" />}
      </div>
      {onAdd && (
        <button
          type="button"
          onClick={(e) => onAdd(anchorOf(e.currentTarget))}
          className="press mt-2 flex h-8 items-center justify-center gap-1.5 rounded-xl border border-dashed border-border text-[12px] text-muted opacity-0 transition-opacity group-focus-within/stage:opacity-100 group-hover/stage:opacity-100 hover:border-fg/30 hover:text-fg focus-visible:opacity-100"
        >
          <Plus className="size-3.5" />
          {t("workflow.builder.addParallel")}
        </button>
      )}
    </div>
  );
}

function StageButton({ label, onClick, disabled, danger, children }: { label: string; onClick: () => void; disabled?: boolean; danger?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={cx("press flex size-6 items-center justify-center rounded-md text-muted hover:bg-surface-2 disabled:opacity-30", danger ? "hover:text-danger" : "hover:text-fg")}
    >
      {children}
    </button>
  );
}

/** Beside the badge: the agent when one is named, its effort, and whether it may fail. */
function useExtra(n: WorkflowNode): string {
  const team = useStore(agents);
  const parts: string[] = [];
  if (nodeThinks(n.kind)) {
    if (n.agent) parts.push(team?.find((a) => a.id === n.agent)?.name ?? n.agent);
    if (n.thinking?.effort) parts.push(effortName(n.thinking.effort));
  }
  if (n.kind === "run" && !n.commands?.length) parts.push(t("workflow.node.noCommands"));
  if (n.allowFailure) parts.push(t("workflow.node.mayFail"));
  return parts.join(" · ");
}

function NodeCard({
  node,
  problems,
  selected,
  dragging,
  onSelect,
  onSwitch,
  onKey,
  onDragStart,
  onDragEnd,
  onDropBefore,
  project,
}: {
  node: WorkflowNode;
  problems: ReturnType<typeof validateWorkflow>;
  selected: boolean;
  dragging: boolean;
  onSelect: () => void;
  onSwitch: (anchor: MenuAnchor) => void;
  onKey: (e: KeyboardEvent) => void;
  onDragStart: (e: DragEvent) => void;
  onDragEnd: () => void;
  onDropBefore?: () => void;
  workflow: Workflow;
  project: Project;
}) {
  const Icon = KIND_ICON[node.kind];
  const machines = useStore(machineActivity);
  const elsewhere = node.machine && node.machine !== project.machine ? (machines?.find((m) => m.id === node.machine)?.name ?? node.machine) : undefined;
  // The step's words lead; a named agent step keeps its name on top and its instruction under it.
  const words = stepWords(node);
  const named = nodeThinks(node.kind) && node.title?.trim();
  const head = named || words || kindName(node.kind);
  const under = named ? words : "";
  const brain = nodeThinks(node.kind) ? brainId(node.thinking?.brain) : undefined;
  const extra = useExtra(node);
  const bad = problems.length > 0;
  return (
    <div
      role="button"
      tabIndex={0}
      data-node-card={node.id}
      aria-pressed={selected}
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragOver={(e) => onDropBefore && e.preventDefault()}
      onDrop={(e) => {
        if (!onDropBefore) return;
        e.preventDefault();
        e.stopPropagation();
        onDropBefore();
      }}
      onClick={onSelect}
      onKeyDown={onKey}
      title={`${kindName(node.kind)} — ${kindHint(node.kind)}`}
      className={cx(
        "animate-pop group/card relative cursor-pointer rounded-xl border bg-surface p-2.5 text-left shadow-[0_1px_2px_rgb(0_0_0/0.04)] outline-none transition-[border-color,box-shadow,opacity] duration-150",
        "focus-visible:ring-[3px] focus-visible:ring-fg/15",
        selected ? "border-fg/60 ring-[3px] ring-fg/10" : bad ? "border-danger/50" : "border-hairline hover:border-fg/25",
        dragging && "opacity-40",
      )}
    >
      <div className={cx("line-clamp-3 text-[13px] leading-snug", words || named ? "font-medium" : "text-muted")}>{head}</div>
      {under && <p className="mt-1 line-clamp-2 text-[12px] leading-snug text-fg/70">{under}</p>}
      <div className="mt-2 flex min-w-0 items-center gap-1.5">
        <button
          type="button"
          title={t("workflow.step.switch")}
          onClick={(e) => {
            e.stopPropagation();
            const r = e.currentTarget.getBoundingClientRect();
            onSwitch({ box: { left: r.left, top: r.top, right: r.left + 240, bottom: r.bottom } });
          }}
          className={cx(
            "press inline-flex min-w-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] hover:bg-surface-3 hover:text-fg",
            bad ? "bg-danger-soft text-danger" : "bg-surface-2 text-muted",
          )}
        >
          <Icon className="size-3 shrink-0" />
          <span className="truncate">{stepBadge(node, project)}</span>
        </button>
        {brain && <BrainMark brain={brain} className="size-3.5 shrink-0" />}
        {extra && <span className="truncate text-[11px] text-muted">{extra}</span>}
      </div>
      {elsewhere && (
        <div className="mt-2 flex items-center gap-1 text-[11px] text-muted">
          <Monitor className="size-3 shrink-0" />
          <span className="truncate">{elsewhere}</span>
        </div>
      )}
      {bad && (
        <div className="mt-2 flex items-start gap-1.5 text-[11.5px] leading-snug text-danger">
          <AlertCircle className="mt-px size-3.5 shrink-0" />
          <span>{problems.map((p) => problemText(p)).join(" ")}</span>
        </div>
      )}
    </div>
  );
}

/** Under the canvas: ready to save, or what is left to fix (a click goes to it). */
function ProblemsBar({ problems, workflow, onPick, top }: { problems: ReturnType<typeof validateWorkflow>; workflow: Workflow; onPick: (node?: string) => void; top: number }) {
  if (!problems.length)
    return (
      <div className="flex h-9 shrink-0 items-center gap-1.5 border-t border-hairline px-4 text-[12px] text-muted">
        <CircleCheck className="size-3.5 text-success" />
        {t("workflow.builder.ready")}
        <span className="flex-1" />
        <span className="max-sm:hidden">{t("workflow.builder.parallelHint")}</span>
      </div>
    );
  return (
    <div className="flex max-h-28 shrink-0 flex-col gap-0.5 overflow-y-auto border-t border-hairline px-4 py-2 text-[12px]" role="status">
      <div className="flex items-center gap-1.5 font-medium text-danger">
        <AlertCircle className="size-3.5" />
        {t("workflow.builder.problems", { n: problems.length })}
      </div>
      {problems.map((p, i) => {
        const where = problemWhere(p, workflow);
        return (
          <button key={i} type="button" onClick={() => onPick(p.node)} className="truncate pl-5 text-left text-muted hover:text-fg" data-top={top}>
            {where && <span className="font-medium text-fg/80">{where}: </span>}
            {problemText(p)}
          </button>
        );
      })}
    </div>
  );
}

/** A proposal from the person's words: the new pipeline with what changed marked, and Apply / Discard. */
function Proposal({ diff, said, onApply, onDiscard }: { diff: ReturnType<typeof diffWorkflows>; said?: string; onApply: () => void; onDiscard: () => void }) {
  const marks: Record<string, Mark> = {};
  const stageMarks: Record<string, Mark> = {};
  for (const s of diff.stages) {
    if (s.mark) stageMarks[s.stage.id] = s.mark;
    for (const n of s.nodes) if (n.mark) marks[n.node.id] = n.mark;
  }
  const empty = diffIsEmpty(diff);
  return (
    <div className="animate-in mx-auto flex min-h-full max-w-full flex-col items-center justify-center gap-6 px-6 py-10">
      <div className="flex max-w-xl flex-col items-center gap-1.5 text-center">
        <span className="flex items-center gap-1.5 text-[12px] font-semibold tracking-wide text-muted uppercase">
          <Sparkles className="size-3.5" />
          {t("workflow.builder.proposal")}
        </span>
        {said && <p className="text-[14px] leading-relaxed text-balance">{said}</p>}
        {empty ? (
          <p className="text-[13px] text-muted">{t("workflow.builder.noChange")}</p>
        ) : (
          <div className="flex flex-wrap items-center justify-center gap-3 text-[12px] text-muted">
            {diff.added > 0 && <Legend className="border-success/60 bg-success-soft" text={t("workflow.diff.added", { n: diff.added })} />}
            {diff.removed > 0 && <Legend className="border-dashed border-danger/50 bg-danger-soft/50" text={t("workflow.diff.removed", { n: diff.removed })} />}
            {diff.changed > 0 && <Legend className="border-info/60 bg-info-soft" text={t("workflow.diff.changed", { n: diff.changed })} />}
            {diff.meta.length > 0 && <span>{t("workflow.diff.meta", { what: diff.meta.map((m) => t(`workflow.diff.field.${m}`)).join(", ") })}</span>}
          </div>
        )}
      </div>
      <div className="max-w-full overflow-x-auto rounded-2xl border border-hairline bg-surface p-5 shadow-[0_1px_2px_rgb(0_0_0/0.04)]">
        <PipelineStrip stages={diff.stages.map((s) => ({ ...s.stage, nodes: s.nodes.map((n) => n.node) }))} size="full" marks={marks} stageMarks={stageMarks} />
      </div>
      <div className="flex items-center gap-2">
        <Button onClick={onDiscard}>{t("workflow.builder.discard")}</Button>
        <Button variant="primary" icon={<Check className="size-4" />} onClick={onApply} disabled={empty}>
          {t("workflow.builder.apply")}
        </Button>
      </div>
    </div>
  );
}

function Legend({ className, text }: { className: string; text: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={cx("size-3 rounded-[4px] border", className)} />
      {text}
    </span>
  );
}
