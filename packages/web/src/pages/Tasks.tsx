// Task feed in three kinds (work for the person, channel runs, schedules with the configured triggers), each grouped
// as everywhere by what its tasks need (what waits for the person, what works, what waits in line, what is over:
// lib/agent-tasks.ts), search, create. A trigger is changed in the chat with its agent. The finished group shows its
// latest few; the rest of the last month waits behind "Show N more" and older ones behind "Earlier", which can also
// delete them in one go.

import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { AlarmClock, Bot, ChevronRight, FolderGit2, MessageCircleMore, Search, Timer, Trash2, User, Zap } from "lucide-react";
import { AgentAvatar } from "../components/AgentAvatar";
import type { AgentDef, Task } from "@piomio/shared";
import { useStore } from "../lib/store";
import { api, errorText } from "../lib/api";
import { ACTIVE_STATUSES, formatDateTime, formatTime, relativeTime, taskStatus } from "../lib/format";
import { TRIGGERS_API } from "../lib/triggers";
import { AGENT_TASK_GROUPS, groupAgentTasks, OVER_SHOWN } from "../lib/agent-tasks";
import { foldOver, manyDeleted } from "../lib/task-list";
import { listed, taskPath } from "../lib/task-path";
import { agents, ensureAgents, refreshTasks, session, tasks } from "../state/app";
import { askInChat, useAsk } from "../state/ask";
import { ensureProjects, projects } from "../state/projects";
import { deleteTasks } from "../state/taskActions";
import { toast } from "../state/toast";
import { t, type MessageKey } from "../i18n";
import { Badge, Button, EmptyState, ErrorNote, Field, Input, Loading, Modal, Page, Segmented, Select, Textarea, Toggle } from "../components/ui";

type Kind = "work" | "channels" | "schedules";

const KIND_LABELS: Record<Kind, MessageKey> = { work: "tasks.kind.work", channels: "tasks.kind.channels", schedules: "tasks.kind.schedules" };
const KIND_EMPTY: Record<Kind, { title: MessageKey; hint: MessageKey; icon: string }> = {
  work: { title: "tasks.empty", hint: "tasks.emptyHint", icon: "list-todo" },
  channels: { title: "tasks.emptyChannels", hint: "tasks.emptyChannelsHint", icon: "newspaper" },
  schedules: { title: "tasks.emptySchedules", hint: "tasks.emptySchedulesHint", icon: "alarm-clock" },
};

function kindOf(task: Task): Kind {
  if (task.feedId) return "channels";
  return task.createdBy === "trigger" ? "schedules" : "work";
}

/** A configured trigger as the hub lists it (only what this page shows). */
interface TriggerSummary {
  id: string;
  kind: string;
  name: string;
  agentId: string;
  /** The computer its runs happen on, when one is set. */
  machineName?: string;
  enabled: boolean;
  times?: string[];
  nextRunAt?: string | null;
}

const CREATED_BY: Record<Task["createdBy"], { label: MessageKey; icon: typeof User }> = {
  user: { label: "tasks.by.user", icon: User },
  agent: { label: "tasks.by.agent", icon: Bot },
  trigger: { label: "tasks.by.trigger", icon: Zap },
};

export function TasksPage() {
  const list = useStore(tasks);
  const agentList = useStore(agents);
  const search = useSearch();
  const [, navigate] = useLocation();
  const ask = useAsk();
  const [kind, setKind] = useState<Kind>("work");
  const [triggers, setTriggers] = useState<TriggerSummary[]>();
  const [q, setQ] = useState("");
  const [error, setError] = useState<string>();
  const [creating, setCreating] = useState(() => new URLSearchParams(search).get("new") === "1");

  const load = () => {
    setError(undefined);
    refreshTasks().catch((e) => setError(errorText(e)));
  };
  useEffect(() => {
    load();
    ensureAgents();
    ensureProjects();
    // A hub that does not run triggers (it does not lead) has nothing configured to list.
    api
      .get<{ triggers: TriggerSummary[] }>(TRIGGERS_API)
      .then((r) => setTriggers(r.triggers))
      .catch(() => setTriggers([]));
  }, []);
  useEffect(() => {
    if (new URLSearchParams(search).get("new") === "1") setCreating(true);
  }, [search]);

  const agentNames = useMemo(() => new Map((agentList ?? []).map((a) => [a.id, a.name])), [agentList]);
  const projectList = useStore(projects);
  const projectNames = useMemo(() => new Map((projectList ?? []).map((p) => [p.id, p.name])), [projectList]);
  // Short errands are the agents' thinking, not tasks: they show in their chat only.
  const ofKind = useMemo(() => (list ?? []).filter((task) => task.kind !== "errand" && listed(task) && kindOf(task) === kind), [list, kind]);
  const searching = !!q.trim();
  // Searching looks through everything.
  const groups = useMemo(() => {
    const query = q.trim().toLowerCase();
    return groupAgentTasks(query ? ofKind.filter((task) => task.title.toLowerCase().includes(query) || task.goal.toLowerCase().includes(query)) : ofKind);
  }, [ofKind, q]);
  // The finished group: its latest few, then the rest of the month, then (behind "Earlier") what finished long ago.
  const [overAll, setOverAll] = useState(false);
  const [earlierOpen, setEarlierOpen] = useState(false);
  const over = useMemo(() => foldOver(groups.over, { few: OVER_SHOWN, all: overAll, earlier: earlierOpen, searching, active: ACTIVE_STATUSES }), [groups.over, overAll, earlierOpen, searching]);
  const any = AGENT_TASK_GROUPS.some((g) => groups[g].length);
  // "Delete them" on the Earlier row: the finished tasks older than a month of this tab.
  const [clearing, setClearing] = useState(false);
  const [clearBusy, setClearBusy] = useState(false);
  const old = over.old;
  const clear = async () => {
    setClearBusy(true);
    try {
      const r = manyDeleted(await deleteTasks(old));
      toast(r.kept ? t("tasks.deletedSome", { n: r.deleted, kept: r.kept, why: r.why ?? "" }) : t("tasks.deletedMany", { n: r.deleted }), r.kept ? "info" : "success");
      setClearing(false);
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setClearBusy(false);
    }
  };
  const setUp = kind === "schedules" ? (triggers ?? []) : [];
  const empty = KIND_EMPTY[kind];

  const closeCreate = () => {
    setCreating(false);
    if (search) navigate("/tasks", { replace: true });
  };

  return (
    <Page
      title={t("nav.tasks")}
      subtitle={t("tasks.subtitle")}
      actions={
        <>
          <Button variant="primary" icon={<MessageCircleMore className="size-4" />} onClick={() => ask(t("tasks.ask.new"))}>
            {t("tasks.new")}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setCreating(true)}>
            {t("triggers.useForm")}
          </Button>
        </>
      }
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <Segmented<Kind> value={kind} onChange={setKind} options={(Object.keys(KIND_LABELS) as Kind[]).map((k) => ({ value: k, label: t(KIND_LABELS[k]) }))} />
        <div className="relative w-full sm:w-52">
          <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("common.search")} className="h-9 rounded-lg border-transparent! bg-surface-2! pl-10 focus:border-accent! focus:bg-surface!" aria-label={t("tasks.searchLabel")} />
        </div>
      </div>
      {error && <ErrorNote onRetry={load}>{error}</ErrorNote>}
      {!list && !error && <Loading />}
      {setUp.length > 0 && (
        <section className="mb-5">
          <h2 className="mb-1.5 px-3 text-[12px] font-medium text-muted">{t("tasks.setUp")}</h2>
          <div className="overflow-hidden rounded-2xl border border-hairline bg-surface shadow-card">
            {setUp.map((trigger, i) => (
              <button
                key={trigger.id}
                type="button"
                onClick={() => void askInChat(trigger.agentId, t("tasks.trigger.ask", { name: trigger.name }), navigate)}
                className={`group relative flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-2/60 ${trigger.enabled ? "" : "opacity-60"}`}
              >
                {i > 0 && <span className="absolute top-0 right-0 left-[52px] h-px bg-border" aria-hidden />}
                <span className="flex size-[26px] shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent-text">
                  <AlarmClock className="size-3.5" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{trigger.name}</div>
                  <div className="mt-0.5 truncate text-xs text-muted">{[agentNames.get(trigger.agentId) ?? trigger.agentId, trigger.machineName, triggerWhen(trigger)].filter(Boolean).join(" · ")}</div>
                </div>
                <ChevronRight className="size-4 shrink-0 text-muted" />
              </button>
            ))}
          </div>
        </section>
      )}
      {list && !any && (setUp.length === 0 || ofKind.length > 0) && (
        <EmptyState icon={empty.icon} title={ofKind.length ? t("tasks.emptySearch") : t(empty.title)} hint={ofKind.length ? undefined : t(empty.hint)} />
      )}
      {AGENT_TASK_GROUPS.filter((g) => groups[g].length).map((g) => {
        const rows = g === "over" ? over.rows : groups[g];
        return (
          <section key={g} className="mb-5">
            <h2 className="mb-1.5 flex items-center gap-1.5 px-3 text-[12px] font-medium text-muted">
              <span className={g === "needsYou" ? "text-warning" : undefined}>{t(`agentTasks.group.${g}`)}</span>
              <span className="text-muted/70 tabular-nums">{groups[g].length}</span>
            </h2>
            {rows.length > 0 && (
              <div className="overflow-hidden rounded-2xl border border-hairline bg-surface shadow-card">
                {rows.map((task, i) => (
                  <TaskRow key={task.id} task={task} first={i === 0} agent={agentList?.find((a) => a.id === task.agentId)} project={task.projectId ? projectNames.get(task.projectId) : undefined} />
                ))}
              </div>
            )}
            {g === "over" && (over.more > 0 || over.behind > 0 || old.length > 0) && (
              <div className={`flex items-center gap-1 ${rows.length ? "mt-2" : ""}`}>
                {over.more > 0 && (
                  <button type="button" onClick={() => setOverAll(true)} className={MORE_BUTTON}>
                    {t("agentTasks.more", { n: over.more })}
                  </button>
                )}
                {over.behind > 0 && (
                  <button type="button" onClick={() => setEarlierOpen(true)} className={MORE_BUTTON}>
                    {t("tasks.earlier", { n: over.behind })}
                  </button>
                )}
                {old.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setClearing(true)}
                    title={t("tasks.deleteEarlier", { n: old.length })}
                    aria-label={t("tasks.deleteEarlier", { n: old.length })}
                    className={`press flex items-center justify-center gap-1.5 rounded-xl px-3 py-2.5 text-[13px] font-medium text-muted hover:bg-surface-2 hover:text-danger ${over.behind > 0 ? "shrink-0" : "w-full"}`}
                  >
                    <Trash2 className="size-4" />
                    {over.behind === 0 && t("tasks.deleteEarlier", { n: old.length })}
                  </button>
                )}
              </div>
            )}
          </section>
        );
      })}
      <Modal
        open={clearing && old.length > 0}
        onClose={() => setClearing(false)}
        title={t("tasks.deleteEarlierTitle", { n: old.length })}
        footer={
          <>
            <Button onClick={() => setClearing(false)} disabled={clearBusy}>
              {t("common.cancel")}
            </Button>
            <Button variant="danger" loading={clearBusy} onClick={() => void clear()}>
              {t("agentMenu.delete")}
            </Button>
          </>
        }
      >
        <p className="text-sm">{t("tasks.deleteEarlierText")}</p>
      </Modal>

      <CreateTaskModal open={creating} onClose={closeCreate} />
    </Page>
  );
}

const MORE_BUTTON = "press flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-xl px-4 py-2.5 text-[13px] font-medium text-muted hover:bg-surface-2 hover:text-fg";

/** One task: who works on it, its project, who started it, when it last changed and how it stands. It opens where the app shows the task. */
function TaskRow({ task, first, agent, project }: { task: Task; first: boolean; agent?: AgentDef; project?: string }) {
  const st = taskStatus(task.status, task.question);
  const by = CREATED_BY[task.createdBy] ?? CREATED_BY.user;
  const running = task.status === "running";
  return (
    <Link href={taskPath(task)} className="group relative flex items-center gap-3 px-4 py-3 transition-colors hover:bg-surface-2/60">
      {!first && <span className="absolute top-0 right-0 left-[60px] h-px bg-border" aria-hidden />}
      <AgentAvatar avatar={agent?.avatar} id={task.agentId} name={agent?.name ?? task.agentId} size={30} running={running} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="min-w-0 truncate text-[14.5px] font-medium">{task.title || task.goal}</span>
          {task.background && <Badge>{t("tasks.background")}</Badge>}
        </div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-muted">
          <span>{agent?.name ?? task.agentId}</span>
          {/* A project's task says which project: it opens there, on its page. */}
          {project && (
            <span className="inline-flex min-w-0 items-center gap-1">
              <FolderGit2 className="size-3 shrink-0" />
              <span className="truncate">{project}</span>
            </span>
          )}
          <span className="inline-flex items-center gap-1" title={t(by.label)}>
            <by.icon className="size-3" />
            {t(by.label)}
          </span>
          {task.resumeAt && task.status === "paused" && (
            <span className="inline-flex items-center gap-1">
              <Timer className="size-3" />
              {t("tasks.resumes", { time: relativeTime(task.resumeAt) })}
            </span>
          )}
          <span className="tabular-nums">{relativeTime(task.updatedAt)}</span>
        </div>
      </div>
      {running ? (
        <span className="inline-flex items-center gap-1.5 rounded-md bg-accent-soft px-2 py-0.5 text-xs font-medium text-accent-text">
          <span className="live-dot size-1.5 rounded-full" />
          {st.label}
        </span>
      ) : (
        <Badge tone={st.tone}>{st.label}</Badge>
      )}
      <ChevronRight className="size-4 shrink-0 text-muted/50 transition-transform group-hover:translate-x-0.5" />
    </Link>
  );
}

/** When a trigger runs: off, its next run, or what it waits for. */
function triggerWhen(trigger: TriggerSummary): string {
  if (!trigger.enabled) return t("tasks.trigger.off");
  if (trigger.nextRunAt) {
    const today = new Date(trigger.nextRunAt).toDateString() === new Date().toDateString();
    return t("tasks.trigger.next", { time: today ? formatTime(trigger.nextRunAt) : formatDateTime(trigger.nextRunAt) });
  }
  if (trigger.kind === "watch") return t("tasks.trigger.watch");
  if (trigger.kind === "event") return t("tasks.trigger.webhook");
  return trigger.times?.join(", ") ?? "";
}

function CreateTaskModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const agentList = useStore(agents);
  const s = useStore(session);
  const [, navigate] = useLocation();
  const [goal, setGoal] = useState("");
  const [title, setTitle] = useState("");
  const [agentId, setAgentId] = useState("");
  const [background, setBackground] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (open) {
      ensureAgents();
      setError(undefined);
    }
  }, [open]);

  const submit = async () => {
    if (!goal.trim()) return setError(t("tasks.goalRequired"));
    setBusy(true);
    setError(undefined);
    try {
      const task = await api.post<Task>("/api/tasks", { goal: goal.trim(), title: title.trim() || undefined, agentId: agentId || s?.defaultAgent, background });
      toast(t("tasks.created"), "success");
      setGoal("");
      setTitle("");
      onClose();
      navigate(taskPath(task));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t("tasks.new")}
      footer={
        <>
          <Button onClick={onClose}>{t("common.cancel")}</Button>
          <Button variant="primary" onClick={() => void submit()} loading={busy}>
            {t("common.create")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label={t("tasks.goal")} hint={t("tasks.goalHint")}>
          <Textarea
            autoFocus
            rows={5}
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            placeholder={t("tasks.goalPlaceholder")}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void submit();
            }}
          />
        </Field>
        <Field label={t("tasks.title")} hint={t("tasks.titleHint")}>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} />
        </Field>
        <Field label={t("tasks.agent")}>
          <Select value={agentId || s?.defaultAgent || ""} onChange={(e) => setAgentId(e.target.value)}>
            {(agentList ?? []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
        </Field>
        <Toggle
          checked={background}
          onChange={setBackground}
          label={
            <span>
              {t("tasks.backgroundTask")}
              <span className="block text-xs text-muted">{t("tasks.backgroundHint")}</span>
            </span>
          }
        />
        {error && <ErrorNote>{error}</ErrorNote>}
      </div>
    </Modal>
  );
}
