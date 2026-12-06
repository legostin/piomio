// A project task: one session, two views — its CLI in the terminal as it is, and the same work as a chat — plus the
// person's shell tabs in its worktree (a plain shell or one of the project's commands; only with commands on there).
// Shell tabs are named by their command, close with their ×, and an ended one stays while it is open so its output
// can be read. In the desktop app ⌘T opens a shell, ⌘W closes it, ⌘1–9 and ⌘⇧[ ⌘⇧] move between the tabs.

import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { ArrowLeft, GitBranch, Plus, X } from "lucide-react";
import { useStore } from "../../lib/store";
import { api, errorText } from "../../lib/api";
import { desktopApp } from "../../lib/desktop";
import { shellLabels, terminalShortcut } from "../../lib/terminal-keys";
import { taskStatus } from "../../lib/format";
import { machineActivity, reconnected } from "../../state/app";
import { canOpenShell, loadProject, openShell, projectView } from "../../state/projects";
import { toast } from "../../state/toast";
import { Badge, cx, EmptyState, ErrorNote, IconButton, Loading } from "../../components/ui";
import { TopBar } from "../../components/Layout";
import { isMac, MOD } from "../../components/shortcuts";
import { Terminal } from "../../components/Terminal";
import { ChatView } from "../chat/ChatView";
import { t } from "../../i18n";

type Tab = "terminal" | "chat" | string;

export function ProjectTaskPage({ projectId, taskId }: { projectId: string; taskId: string }) {
  const view = useStore(projectView);
  const [error, setError] = useState<string>();
  const [tab, setTab] = useState<Tab>("terminal");
  const [menu, setMenu] = useState(false);
  const [closed, setClosed] = useState<string[]>([]);
  const machines = useStore(machineActivity);
  // The tab keys, read from the latest render (the listener is set once).
  const keys = useRef<(e: KeyboardEvent) => void>(undefined);
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current?.(e);
    window.addEventListener("keydown", on, true);
    return () => window.removeEventListener("keydown", on, true);
  }, []);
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
  // An ended shell stays while it is the open tab, so its last output can be read; × takes it away.
  const shells = current.terminals.filter((x) => x.taskId === task.id && x.kind === "shell" && !closed.includes(x.id) && (x.status !== "exited" || x.id === tab));
  const labels = shellLabels(shells, Object.keys(p.run), t("projects.plainShell"));
  // A task that runs headless (another brain) has no terminal: its chat is the view.
  const shown: Tab = tab === "terminal" && !task.terminalId ? "chat" : tab;
  const order: Tab[] = [...(task.terminalId ? ["terminal"] : []), "chat", ...shells.map((x) => x.id)];
  const st = taskStatus(task.status, task.question);
  const agentTerm = task.terminalId ? current.terminals.find((x) => x.id === task.terminalId) : undefined;
  const rows = machines ?? [];
  const machineName = (id: string) => rows.find((m) => m.id === id)?.name ?? rows.find((m) => m.id === "local")?.name;
  const place = { machine: machineName(p.machine), branch: task.branch, folder: task.worktree };
  const canShell = !!task.worktree && canOpenShell(current);
  const shell = async (command?: string, replacing?: string) => {
    setMenu(false);
    try {
      const term = await openShell(task.id, command);
      if (replacing) setClosed((c) => [...c, replacing]);
      setTab(term.id);
    } catch (e) {
      toast(errorText(e), "error");
    }
  };
  const close = async (id: string) => {
    const term = current.terminals.find((x) => x.id === id);
    setClosed((c) => [...c, id]);
    if (shown === id) {
      const i = order.indexOf(id);
      setTab(order[i - 1] ?? "chat");
    }
    if (term && term.status !== "exited") await api.del(`/api/terminals/${encodeURIComponent(id)}`).catch((e: unknown) => toast(errorText(e), "error"));
  };
  keys.current = (e: KeyboardEvent) => {
    const a = terminalShortcut(e, { mac: isMac, desktop: !!desktopApp() });
    if (!a || a === "search" || a === "clear" || a === "bigger" || a === "smaller" || a === "resetSize") return;
    let to: Tab | undefined;
    if (a === "newShell") {
      if (!canShell) return;
      void shell();
    } else if (a === "closeTab") {
      if (!shells.some((x) => x.id === shown)) return;
      void close(shown);
    } else if (a === "prevTab" || a === "nextTab") {
      const i = order.indexOf(shown);
      to = order[(i + (a === "nextTab" ? 1 : order.length - 1)) % order.length];
    } else {
      to = order[a.tab];
      if (!to) return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (to) setTab(to);
  };
  const dotOf = (status?: string) =>
    status === "unreachable" ? "bg-[var(--warning)]" : status === "exited" ? "bg-[var(--muted)]/50" : undefined;
  const tabButton = (key: Tab, label: string, status?: string, closable = false) => (
    <div key={key} className={cx("group flex h-7 shrink-0 items-center rounded-md", shown === key ? "bg-row-active" : "hover:bg-row-hover")}>
      <button
        type="button"
        role="tab"
        aria-selected={shown === key}
        onClick={() => setTab(key)}
        className={cx("press flex h-7 items-center gap-1.5 rounded-md text-[13px]", closable ? "pr-1 pl-2.5" : "px-2.5", shown === key ? "font-medium text-fg" : "text-muted group-hover:text-fg")}
      >
        {dotOf(status) && <span className={cx("size-1.5 rounded-full", dotOf(status))} />}
        <span className={cx(closable && "font-mono text-[12.5px]")}>{label}</span>
      </button>
      {closable && (
        <button
          type="button"
          aria-label={t("projects.closeShell", { name: label })}
          title={t("projects.closeShell", { name: label }) + (desktopApp() ? ` (${MOD}W)` : "")}
          onClick={() => void close(key)}
          className={cx("press mr-1 flex size-5 items-center justify-center rounded text-muted hover:bg-row-hover hover:text-fg", shown === key ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100")}
        >
          <X className="size-3" />
        </button>
      )}
    </div>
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
      <div className="flex h-10 shrink-0 items-center border-b border-hairline px-2">
        {task.terminalId ? (
          <ViewSwitch shown={shown} onPick={setTab} dot={dotOf(agentTerm?.status)} />
        ) : null}
        <div role="tablist" className={cx("flex min-w-0 items-center gap-1 overflow-x-auto", task.terminalId && shells.length > 0 && "ml-2 border-l border-hairline pl-2")}>
          {!task.terminalId && tabButton("chat", t("projects.tab.chat"))}
          {shells.map((x) => tabButton(x.id, labels[x.id] ?? x.title, x.status, true))}
        </div>
        {task.worktree &&
          !p.archivedAt &&
          (current.shell ? (
            <div className="relative ml-1 shrink-0">
              <IconButton label={t("projects.shell") + (desktopApp() ? ` (${MOD}T)` : "")} onClick={() => setMenu((v) => !v)} className="size-7">
                <Plus className="size-4" />
              </IconButton>
              {menu && (
                <>
                  <div className="fixed inset-0 z-20" onClick={() => setMenu(false)} />
                  <div role="menu" className="animate-in absolute top-8 left-0 z-30 flex min-w-48 flex-col rounded-lg border border-border bg-surface p-1 shadow-pop">
                    <button type="button" role="menuitem" onClick={() => void shell()} className="press rounded-md px-2.5 py-1.5 text-left font-mono text-[12.5px] hover:bg-row-hover">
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
                </>
              )}
            </div>
          ) : (
            <span className="ml-2 truncate text-[12px] text-muted">{t("projects.shellOff")}</span>
          ))}
      </div>
      <div className="relative min-h-0 flex-1">
        {shown === "chat" ? (
          <ChatView conversationId={task.conversationId} header={false} emptyHint={t("task.notStarted")} />
        ) : shown === "terminal" ? (
          <Terminal key={task.terminalId} terminalId={task.terminalId!} place={place} exitedHint={t("terminal.agentExited")} />
        ) : (
          <Terminal
            key={shown}
            terminalId={shown}
            place={place}
            onReopen={canShell ? () => {
              const was = current.terminals.find((x) => x.id === shown);
              void shell(was && p.run[was.title] !== undefined ? was.title : undefined, shown);
            } : undefined}
          />
        )}
      </div>
    </div>
  );
}

/**
 * The agent's two views of one session, as a switch: its terminal or its chat. The thumb slides to the one shown; with
 * a shell tab open, neither is lit and a tap comes back.
 */
function ViewSwitch({ shown, onPick, dot }: { shown: string; onPick: (v: "terminal" | "chat") => void; dot?: string }) {
  const on = shown === "terminal" || shown === "chat";
  const option = (v: "terminal" | "chat", label: string) => (
    <button
      type="button"
      role="radio"
      aria-checked={shown === v}
      onClick={() => onPick(v)}
      className={cx("press relative z-10 flex h-6 items-center justify-center gap-1.5 rounded-md px-3 text-[13px] transition-colors", shown === v ? "font-medium text-fg" : "text-muted hover:text-fg")}
    >
      {v === "terminal" && dot && <span className={cx("size-1.5 rounded-full", dot)} />}
      {label}
    </button>
  );
  return (
    <div role="radiogroup" aria-label={t("projects.viewMode")} className="relative grid h-7 shrink-0 grid-cols-2 rounded-lg bg-surface-2 p-0.5">
      <span
        aria-hidden
        className={cx(
          "absolute top-0.5 bottom-0.5 left-0.5 w-[calc(50%-2px)] rounded-md bg-surface shadow-sm ring-1 ring-black/5 transition-[transform,opacity] duration-200 ease-out",
          shown === "chat" && "translate-x-full",
          !on && "opacity-0",
        )}
      />
      {option("terminal", t("projects.tab.terminal"))}
      {option("chat", t("projects.tab.chat"))}
    </div>
  );
}
