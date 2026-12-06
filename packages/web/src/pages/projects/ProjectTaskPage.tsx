// A project task: its title, branch and state over its chat, where the person follows and steers the agent working
// in the task's worktree.

import { useEffect, useState } from "react";
import { Link } from "wouter";
import { ArrowLeft, GitBranch } from "lucide-react";
import { useStore } from "../../lib/store";
import { errorText } from "../../lib/api";
import { taskStatus } from "../../lib/format";
import { reconnected } from "../../state/app";
import { loadProject, projectView } from "../../state/projects";
import { Badge, EmptyState, ErrorNote, Loading } from "../../components/ui";
import { TopBar } from "../../components/Layout";
import { ChatView } from "../chat/ChatView";
import { t } from "../../i18n";

export function ProjectTaskPage({ projectId, taskId }: { projectId: string; taskId: string }) {
  const view = useStore(projectView);
  const [error, setError] = useState<string>();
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
  if (error && !current) return <ErrorNote onRetry={() => void loadProject(projectId).catch((e) => setError(errorText(e)))}>{error}</ErrorNote>;
  if (!current) return <Loading />;
  if (!task) return <EmptyState icon="list-todo" title={t("task.notFound")} />;
  const p = current.project;
  const st = taskStatus(task.status, task.question);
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
      </TopBar>
      <div className="relative min-h-0 flex-1">
        <ChatView conversationId={task.conversationId} header={false} emptyHint={t("task.notStarted")} />
      </div>
    </div>
  );
}
