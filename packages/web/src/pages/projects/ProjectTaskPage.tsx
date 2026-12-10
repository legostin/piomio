// A project task: its title, branch and state, its way through the project's workflow (a strip of live dots, each
// node opening its panel) and, as the main way to talk to it, its chat. Finish and Cancel are in the header's menu.

import { useEffect, useState } from "react";
import { Link } from "wouter";
import { ArrowLeft, CircleStop, Flag, GitBranch } from "lucide-react";
import { useStore } from "../../lib/store";
import { errorText } from "../../lib/api";
import { ACTIVE_STATUSES, taskStatus } from "../../lib/format";
import type { MenuAnchor } from "../../lib/menu";
import { reconnected } from "../../state/app";
import { loadProject, projectView } from "../../state/projects";
import { cancelTask, flowAction } from "../../state/workflows";
import { toast } from "../../state/toast";
import { Badge, Button, EmptyState, ErrorNote, Loading, Modal } from "../../components/ui";
import { ContextMenu, type MenuItem } from "../../components/ContextMenu";
import { TopBar } from "../../components/Layout";
import { ChatView } from "../chat/ChatView";
import { MoreButton } from "../chat/AgentMenu";
import { FlowStrip, NodePanel, useFlowSelection } from "./workflows/FlowPanel";
import { CriteriaBar, DecisionsBar } from "./workflows/Decisions";
import { t } from "../../i18n";

export function ProjectTaskPage({ projectId, taskId }: { projectId: string; taskId: string }) {
  const view = useStore(projectView);
  const [error, setError] = useState<string>();
  const [menu, setMenu] = useState<MenuAnchor>();
  const [confirmCancel, setConfirmCancel] = useState(false);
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
  if (error && !current) return <ErrorNote onRetry={() => void loadProject(projectId).catch((e) => setError(errorText(e)))}>{error}</ErrorNote>;
  if (!current) return <Loading />;
  if (!task) return <EmptyState icon="list-todo" title={t("task.notFound")} />;
  const p = current.project;
  const st = taskStatus(task.status, task.question);
  const active = ACTIVE_STATUSES.includes(task.status);
  const items: MenuItem[] = [
    ...(task.flow && active ? [{ id: "finish", label: t("flow.finish"), hint: t("flow.finishHint"), icon: <Flag className="size-4" />, onSelect: () => void finish() }] : []),
    ...(active ? [{ id: "cancel", label: t("flow.cancel"), icon: <CircleStop className="size-4" />, danger: true, divider: !!task.flow, onSelect: () => setConfirmCancel(true) }] : []),
  ];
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
        {items.length > 0 && (
          <span className="group/agent relative size-7 shrink-0">
            <MoreButton label={t("flow.menu")} open={!!menu} onOpen={(a) => setMenu((m) => (m ? undefined : a))} className="pointer-events-auto inset-0.5 opacity-100" />
          </span>
        )}
      </TopBar>
      {task.flow ? (
        <>
          <FlowStrip project={p} task={task} selected={selected} onSelect={select} />
          <DecisionsBar task={task} />
          <CriteriaBar task={task} />
          {selected ? <NodePanel key={selected} project={p} task={task} nodeId={selected} onSelect={select} /> : null}
        </>
      ) : (
        <div className="relative min-h-0 flex-1">
          <ChatView key={task.conversationId} conversationId={task.conversationId} header={false} emptyHint={t("task.notStarted")} />
        </div>
      )}
      {menu && <ContextMenu anchor={menu} items={items} label={task.title} onClose={() => setMenu(undefined)} />}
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
