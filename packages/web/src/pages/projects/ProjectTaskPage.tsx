// A project task: one session, two views — its CLI in the terminal as it is, and the same work as a chat — plus the
// person's shell tabs in its worktree (a plain shell or one of the project's commands; only with commands on there).

import { useEffect, useState } from "react";
import { Link } from "wouter";
import { ArrowLeft, GitBranch, Plus, X } from "lucide-react";
import { useStore } from "../../lib/store";
import { errorText } from "../../lib/api";
import { taskStatus } from "../../lib/format";
import { reconnected } from "../../state/app";
import { loadProject, openShell, projectView } from "../../state/projects";
import { toast } from "../../state/toast";
import { Badge, cx, EmptyState, ErrorNote, IconButton, Loading } from "../../components/ui";
import { TopBar } from "../../components/Layout";
import { Terminal } from "../../components/Terminal";
import { ChatView } from "../chat/ChatView";
import { t } from "../../i18n";

type Tab = "terminal" | "chat" | string;

export function ProjectTaskPage({ projectId, taskId }: { projectId: string; taskId: string }) {
  const view = useStore(projectView);
  const [error, setError] = useState<string>();
  const [tab, setTab] = useState<Tab>("terminal");
  const [menu, setMenu] = useState(false);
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
  useEffect(() => setTab("terminal"), [taskId]);
  const current = view?.project.id === projectId ? view : undefined;
  const task = current?.tasks.find((x) => x.id === taskId);
  if (error && !current) return <ErrorNote onRetry={() => void loadProject(projectId).catch((e) => setError(errorText(e)))}>{error}</ErrorNote>;
  if (!current) return <Loading />;
  if (!task) return <EmptyState icon="list-todo" title={t("task.notFound")} />;
  const p = current.project;
  const shells = current.terminals.filter((x) => x.taskId === task.id && x.kind === "shell" && x.status !== "exited");
  // A task that runs headless (another brain) has no terminal: its chat is the view.
  const shown: Tab = tab === "terminal" && !task.terminalId ? "chat" : tab;
  const st = taskStatus(task.status);
  const shell = async (command?: string) => {
    setMenu(false);
    try {
      const term = await openShell(task.id, command);
      setTab(term.id);
    } catch (e) {
      toast(errorText(e), "error");
    }
  };
  const tabButton = (key: Tab, label: string) => (
    <button
      key={key}
      type="button"
      role="tab"
      aria-selected={shown === key}
      onClick={() => setTab(key)}
      className={cx("press h-7 shrink-0 rounded-md px-2.5 text-[13px]", shown === key ? "bg-row-active font-medium text-fg" : "text-muted hover:bg-row-hover hover:text-fg")}
    >
      {label}
    </button>
  );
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
      <div role="tablist" className="flex h-10 shrink-0 items-center gap-1 overflow-x-auto border-b border-hairline px-2">
        {task.terminalId && tabButton("terminal", t("projects.tab.terminal"))}
        {tabButton("chat", t("projects.tab.chat"))}
        {shells.map((s) => tabButton(s.id, s.title))}
        {task.worktree &&
          (current.shell ? (
            <div className="relative">
              <IconButton label={t("projects.shell")} onClick={() => setMenu((v) => !v)} className="size-7">
                <Plus className="size-4" />
              </IconButton>
              {menu && (
                <div role="menu" className="animate-in absolute top-8 left-0 z-30 flex min-w-44 flex-col rounded-lg border border-border bg-surface p-1 shadow-pop">
                  <button type="button" role="menuitem" onClick={() => void shell()} className="press rounded-md px-2.5 py-1.5 text-left text-[13px] hover:bg-row-hover">
                    {t("projects.plainShell")}
                  </button>
                  {Object.entries(p.run).map(([name, command]) => (
                    <button key={name} type="button" role="menuitem" title={command} onClick={() => void shell(name)} className="press flex max-w-80 flex-col rounded-md px-2.5 py-1.5 text-left font-mono text-[12.5px] hover:bg-row-hover">
                      <span>{name}</span>
                      <span className="truncate text-[11.5px] text-muted">{command}</span>
                    </button>
                  ))}
                  <button type="button" aria-label={t("common.close")} onClick={() => setMenu(false)} className="sr-only">
                    <X />
                  </button>
                </div>
              )}
            </div>
          ) : (
            <span className="ml-1 truncate text-[12px] text-muted">{t("projects.shellOff")}</span>
          ))}
      </div>
      <div className="relative min-h-0 flex-1">
        {shown === "chat" ? (
          <ChatView conversationId={task.conversationId} header={false} emptyHint={t("task.notStarted")} />
        ) : shown === "terminal" ? (
          <Terminal key={task.terminalId} terminalId={task.terminalId!} />
        ) : (
          <Terminal key={shown} terminalId={shown} />
        )}
      </div>
    </div>
  );
}
