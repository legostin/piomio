// A project task: its title, branch and state, its way through the project's workflow (a strip of live dots, each
// node opening its panel), under the strip what the task has for the person in one block ("Needs you": its open
// choices, what done means, its budget, the tasks that change the same files) and, as the main way to talk to it, its
// chat. Finish, Cancel, "Copy link" and, once the task is over, Delete are in the header's menu.

import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { ArrowLeft, CircleStop, Flag, GitBranch, Link2, RotateCcw, Trash2 } from "lucide-react";
import { useStore } from "../../lib/store";
import { errorText } from "../../lib/api";
import { ACTIVE_STATUSES, taskStatus } from "../../lib/format";
import type { MenuAnchor } from "../../lib/menu";
import { canDelete } from "../../lib/task-list";
import { stepNode, taskPath } from "../../lib/task-path";
import { reconnected } from "../../state/app";
import { loadProject, projectView } from "../../state/projects";
import { cancelTask, flowAction, retryTask } from "../../state/workflows";
import { loadReviews, reviewHref, reviewsByTask } from "../../state/reviews";
import { toast } from "../../state/toast";
import { Badge, Button, EmptyState, ErrorNote, Loading, Modal } from "../../components/ui";
import { ContextMenu, type MenuItem } from "../../components/ContextMenu";
import { DeleteTaskDialog } from "../../components/DeleteTaskDialog";
import { TopBar } from "../../components/Layout";
import { ChatView } from "../chat/ChatView";
import { copyLink, MoreButton } from "../chat/AgentMenu";
import { FlowStrip, NodePanel, useFlowSelection } from "./workflows/FlowPanel";
import { NeedsYou } from "./workflows/Decisions";
import { stageLabel } from "./workflows/kinds";
import { ReviewPage } from "./review/ReviewPage";
import { findNode } from "@piomio/shared/workflows";
import type { Review } from "@piomio/shared";
import { t } from "../../i18n";

/** The states a task with no workflow can be tried again from (as the task's own page offers it). */
const RETRYABLE: readonly string[] = ["failed", "cancelled", "interrupted", "paused", "done"];

/** What accepting a review's page also settles, shown above it. */
const REVIEW_NEEDS = ["decisions", "criteria"] as const;

export function ProjectTaskPage({ projectId, taskId, review }: { projectId: string; taskId: string; review?: string | true }) {
  const view = useStore(projectView);
  const allReviews = useStore(reviewsByTask);
  const [, navigate] = useLocation();
  useEffect(() => {
    void loadReviews(taskId).catch(() => {});
    const off = reconnected.on(() => void loadReviews(taskId).catch(() => {}));
    return off;
  }, [taskId]);
  const [error, setError] = useState<string>();
  const [menu, setMenu] = useState<MenuAnchor>();
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    const load = () => loadProject(projectId).then(() => alive && setError(undefined), (e) => alive && setError(errorText(e)));
    if (projectView.get()?.project.id !== projectId) void load();
    const off = reconnected.on(() => void load());
    return () => {
      alive = false;
      off();
    };
  }, [projectId]);
  const current = view?.project.id === projectId ? view : undefined;
  const task = current?.tasks.find((x) => x.id === taskId);
  const [selected, select] = useFlowSelection(task);
  const [picked, pick] = useState<"work" | "review">();
  // A link to one step of the workflow (`?step=<its task>`: a line in a chat, the computers' list) opens that step,
  // on the Work tab even while a review waits: the step's panel is there.
  const step = stepNode(task?.flow?.jobs, new URLSearchParams(useSearch()).get("step"));
  useEffect(() => {
    if (!step) return;
    select(step);
    pick("work");
  }, [step, select]);
  // A facts page the agent's own review took the place of is not a round of its own, nor a page its gate went on
  // without (superseded): that one still opens by its own address, to say it is no longer current.
  const all = useMemo(() => [...(allReviews[taskId] ?? [])].sort((a, b) => a.createdAt.localeCompare(b.createdAt)), [allReviews, taskId]);
  const reviews = useMemo(() => all.filter((r) => r.status !== "replaced" && r.status !== "superseded"), [all]);
  const open = [...reviews].reverse().find((r) => r.status === "open");
  // The tab: the address says Review, else the person's pick, else Review while one waits for them (a link to a step
  // opens Work).
  const tab = review ? "review" : (picked ?? (open && !step ? "review" : "work"));
  const shown: Review | undefined = typeof review === "string" ? all.find((r) => r.id === review) : (open ?? reviews.at(-1));
  if (error && !current) return <ErrorNote onRetry={() => void loadProject(projectId).catch((e) => setError(errorText(e)))}>{error}</ErrorNote>;
  if (!current) return <Loading />;
  if (!task) return <EmptyState icon="list-todo" title={t("task.notFound")} />;
  const p = current.project;
  const st = taskStatus(task.status, task.question);
  const active = ACTIVE_STATUSES.includes(task.status);
  const items: MenuItem[] = [
    ...(task.flow && active ? [{ id: "finish", label: t("flow.finish"), hint: t("flow.finishHint"), icon: <Flag className="size-4" />, onSelect: () => void finish() }] : []),
    { id: "link", label: t("common.copyLink"), icon: <Link2 className="size-4" />, onSelect: () => copyLink(taskPath(task)) },
    // A task with no workflow has no step to retry from: it is tried again as a whole.
    ...(!task.flow && RETRYABLE.includes(task.status) ? [{ id: "retry", label: t("common.retry"), icon: <RotateCcw className="size-4" />, onSelect: () => void retry() }] : []),
    ...(active ? [{ id: "cancel", label: t("flow.cancel"), icon: <CircleStop className="size-4" />, danger: true, divider: true, onSelect: () => setConfirmCancel(true) }] : []),
    ...(canDelete(task, ACTIVE_STATUSES) ? [{ id: "delete", label: t("agentMenu.delete"), icon: <Trash2 className="size-4" />, danger: true, divider: true, onSelect: () => setDeleting(true) }] : []),
  ];
  async function retry() {
    try {
      await retryTask(task!.id);
      toast(t("task.requeued"), "success");
    } catch (e) {
      toast(errorText(e), "error");
    }
  }
  async function finish() {
    try {
      await flowAction(task!.id, "finish");
      toast(t("flow.did.finish"), "success");
    } catch (e) {
      toast(errorText(e), "error");
    }
  }
  const cancel = async () => {
    setBusy(true);
    try {
      await cancelTask(task.id);
      toast(t("flow.cancelled"), "success");
      setConfirmCancel(false);
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <TopBar>
        <Link href={`/projects/${encodeURIComponent(p.id)}`} aria-label={p.name} title={p.name} className="press flex size-8 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-row-hover hover:text-fg">
          <ArrowLeft className="size-[18px]" />
        </Link>
        <span className="truncate text-[15px] font-semibold">{task.title}</span>
        {task.branch && (
          <span className="flex min-w-0 items-center gap-1 truncate font-mono text-[12px] text-muted max-sm:hidden">
            <GitBranch className="size-3.5 shrink-0" />
            {task.branch}
          </span>
        )}
        <Badge tone={st.tone}>{st.label}</Badge>
        <span className="group/agent relative size-7 shrink-0">
          <MoreButton label={t("flow.menu")} open={!!menu} onOpen={(a) => setMenu((m) => (m ? undefined : a))} className="pointer-events-auto inset-0.5 opacity-100" />
        </span>
      </TopBar>
      {reviews.length > 0 && (
        <div role="tablist" className="flex shrink-0 items-center gap-1 border-b border-hairline px-4 py-1.5">
          {(["work", "review"] as const).map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={tab === k}
              onClick={() => {
                pick(k);
                if (k === "work" && review) navigate(`/projects/${encodeURIComponent(p.id)}/${encodeURIComponent(task.id)}`);
                if (k === "review" && !review) navigate(reviewHref(p.id, task.id));
              }}
              className={`press rounded-lg px-2.5 py-1 text-[13px] font-medium ${tab === k ? "bg-row-active text-fg" : "text-muted hover:bg-row-hover hover:text-fg"}`}
            >
              {t(`review.tab.${k}`)}
              {k === "review" && open && <span className="ml-1.5 inline-block size-1.5 rounded-full bg-warning align-middle" />}
            </button>
          ))}
          {tab === "review" && reviews.length > 1 && (
            <span className="ml-auto flex items-center gap-1 text-[12px] text-muted">
              {t("review.rounds")}
              {reviews.map((r, i) => (
                <button
                  key={r.id}
                  type="button"
                  aria-pressed={r.id === shown?.id}
                  onClick={() => navigate(reviewHref(p.id, task.id, r.id))}
                  className={`press min-w-6 rounded-md px-1.5 py-0.5 tabular-nums ${r.id === shown?.id ? "bg-row-active text-fg" : "hover:bg-row-hover"}`}
                >
                  {i + 1}
                </button>
              ))}
            </span>
          )}
        </div>
      )}
      {tab === "review" && shown ? (
        <>
          {/* What accepting an open page also settles: the coder's open choices, and lines of "done" nobody showed. */}
          {shown.status === "open" && <NeedsYou project={p} task={task} only={REVIEW_NEEDS} />}
          <ReviewPage key={shown.id} review={shown} task={task} where={reviewWhere(task, shown)} />
        </>
      ) : task.flow ? (
        <>
          <FlowStrip project={p} task={task} selected={selected} onSelect={select} />
          <NeedsYou project={p} task={task} />
          {selected ? <NodePanel key={selected} project={p} task={task} nodeId={selected} onSelect={select} /> : null}
        </>
      ) : (
        <div className="relative min-h-0 flex-1">
          <ChatView key={task.conversationId} conversationId={task.conversationId} header={false} emptyHint={t("task.notStarted")} />
        </div>
      )}
      {menu && <ContextMenu anchor={menu} items={items} label={task.title} onClose={() => setMenu(undefined)} />}
      <DeleteTaskDialog task={task} open={deleting} onClose={() => setDeleting(false)} onGone={() => navigate(`/projects/${encodeURIComponent(p.id)}`, { replace: true })} />
      <Modal
        open={confirmCancel}
        onClose={() => setConfirmCancel(false)}
        title={t("flow.cancelTitle", { title: task.title })}
        footer={
          <>
            <Button onClick={() => setConfirmCancel(false)}>{t("common.cancel")}</Button>
            <Button variant="danger" loading={busy} onClick={() => void cancel()}>
              {t("flow.cancel")}
            </Button>
          </>
        }
      >
        <p className="text-[13.5px] leading-relaxed">{t("flow.cancelBody")}</p>
      </Modal>
    </div>
  );
}

/** The stage a gate's review belongs to, or the task's end. */
function reviewWhere(task: { flow?: import("@piomio/shared/workflows").WorkflowRun }, r: Review): string {
  const found = r.nodeId && task.flow ? findNode(task.flow.stages, r.nodeId) : undefined;
  return found ? stageLabel(task.flow!.stages[found.stage]) : t("review.end");
}
