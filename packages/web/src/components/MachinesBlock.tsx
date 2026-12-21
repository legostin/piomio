// The computers at the foot of the side column. Closed, they are one button on the bottom row: a dot and a name for each
// (MachinesToggle). Open, the list stands above that row: the hub's computer and the paired ones, and under a busy one
// who works there and what they do right now (MachinesList); a row opens that dialog, group chat or task. Kept current
// by "machines.activity". A machine with an update on offer (a server's hub, a node or a hub replica older than the
// hub) has "Update" on its row, and a dot on the button. The cup on a row keeps that computer awake (AwakeButton).

import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { ArrowUpCircle, ChevronUp, Hourglass } from "lucide-react";
import { machinesOpen, setMachinesOpen } from "../state/prefs";
import type { AgentDef, MachineActivity, MachineWork, UpdateWait, WorkStep } from "@piomio/shared";
import { useStore } from "../lib/store";
import { agentPath, groupPath } from "../lib/team";
import { agents, ensureMachineActivity, machineActivity, session, tasks, team } from "../state/app";
import { taskHref } from "../lib/task-path";
import { AgentAvatar } from "./AgentAvatar";
import { AwakeButton } from "./AwakeButton";
import { AppVersion } from "./AppVersion";
import { cx } from "./ui";
import { t, type MessageKey } from "../i18n";
import { api, errorText } from "../lib/api";
import { formatTime } from "../lib/format";
import { toast } from "../state/toast";

const STEP: Record<WorkStep, MessageKey> = {
  thinking: "machines.step.thinking",
  writing: "machines.step.writing",
  command: "machines.step.command",
  reading: "machines.step.reading",
  editing: "machines.step.editing",
  web: "machines.step.web",
  tool: "machines.step.tool",
  approval: "machines.step.approval",
  offline: "machines.step.offline",
};

/** The turns at work on a machine: not one that only waits for its brains to connect. */
const atWork = (m: MachineActivity) => m.work.filter((w) => w.step !== "offline").length;

/** Where a turn's row leads: its task's page (a project's task in its project, a workflow step on that step), else its dialog or group chat. */
export function useWorkPath(): (w: MachineWork) => string {
  const members = useStore(team);
  const s = useStore(session);
  const taskList = useStore(tasks);
  const dialogs = useMemo(() => new Map((members ?? []).map((m) => [m.conversationId, m.agentId])), [members]);
  return (w) => {
    if (w.taskId) return taskHref(w.taskId, taskList);
    const agentId = dialogs.get(w.conversationId);
    return agentId ? agentPath(agentId, s?.defaultAgent) : groupPath(w.conversationId);
  };
}

export function WorkRow({ work, agent, href, onNavigate, flat }: { work: MachineWork; agent?: AgentDef; href: string; onNavigate?: () => void; /** Not under a machine's row: no indent. */ flat?: boolean }) {
  const name = agent?.name ?? work.agentId;
  const waiting = work.step === "approval";
  // Waiting for its brains to connect: not at work, and nothing for the person to do.
  const still = waiting || work.step === "offline";
  return (
    <Link
      href={href}
      onClick={onNavigate}
      title={work.title ? `${name}: ${work.title}` : name}
      className={cx("animate-in flex items-center gap-2 rounded-lg py-1 pr-2 text-xs transition-colors", flat ? "pl-2 hover:bg-row-active/70" : "pl-[22px] hover:bg-row-hover")}
    >
      <AgentAvatar avatar={agent?.avatar} id={work.agentId} name={name} size={18} running={!still} />
      <span className="min-w-0 flex-1 truncate text-fg">{work.title ?? name}</span>
      <span className={cx("shrink-0", waiting ? "text-warning" : "text-muted")}>{t(STEP[work.step])}</span>
    </Link>
  );
}

/**
 * "Update" until it is pressed, then "Updating…" until the machine runs the new version; an update that ended without
 * it (the desktop app could not install) shows "Update" again, since the row's key changes with `updating`. While the
 * update waits for the agents' running turns there, an hourglass (how many, until when) and "Now" to stop waiting. Also on a
 * hub replica in Settings → Machines (its id; the same call).
 */
export function UpdateButton({ machine }: { machine: Pick<MachineActivity, "id" | "update" | "updating" | "waiting"> }) {
  const [asked, setAsked] = useState(false);
  if (!machine.update) return null;
  if (machine.updating && machine.waiting)
    return (
      <span className="flex shrink-0 items-center gap-1.5 text-[12px]" title={waitTitle(machine.waiting)}>
        <Hourglass className="size-3 text-muted" aria-label={waitTitle(machine.waiting)} />
        <UpdateNow id={machine.id} className="font-medium text-link hover:underline" />
      </span>
    );
  if (machine.updating || asked) return <span className="shrink-0 text-[12px] text-muted">{t("machines.updating")}</span>;
  const update = () => {
    setAsked(true);
    api.post(`/api/machines/${encodeURIComponent(machine.id)}/update`).catch((e: unknown) => {
      setAsked(false);
      toast(errorText(e), "error");
    });
  };
  return (
    <button type="button" onClick={update} title={t("machines.updateTo", { version: machine.update })} className="shrink-0 text-[12px] font-medium text-link hover:underline">
      {t("machines.update")}
    </button>
  );
}

const waitTitle = (w: UpdateWait) => t("machines.waitingTitle", { n: w.turns, time: formatTime(new Date(w.until).toISOString()) });

/** "Now": the update that waits for the agents' running turns goes ahead at once (they are cut off). */
function UpdateNow({ id, className }: { id: string; className: string }) {
  const [sent, setSent] = useState(false);
  const now = () => {
    setSent(true);
    api.post(`/api/machines/${encodeURIComponent(id)}/update`, { now: true }).catch((e: unknown) => {
      setSent(false);
      toast(errorText(e), "error");
    });
  };
  return (
    <button type="button" onClick={now} disabled={sent} title={t("machines.updateNowTitle")} className={cx("shrink-0 disabled:opacity-60", className)}>
      {t("machines.updateNow")}
    </button>
  );
}

/**
 * The hub's own computer has a newer Piomio (the desktop app's release, a server's): a plain line above the column's
 * bottom row, so the update is seen without opening the computers. "Updating…" until the hub runs the new version; while it waits
 * for the agents' running turns, until when, with "Now".
 */
export function AppUpdateButton() {
  const list = useStore(machineActivity);
  const [asked, setAsked] = useState("");
  useEffect(() => ensureMachineActivity(), []);
  const self = list?.find((m) => m.id === "local");
  if (!self?.update) return null;
  const busy = self.updating || asked === self.update;
  const waiting = self.updating ? self.waiting : undefined;
  const update = () => {
    setAsked(self.update!);
    api.post(`/api/machines/${encodeURIComponent(self.id)}/update`).catch((e: unknown) => {
      setAsked("");
      toast(errorText(e), "error");
    });
  };
  return (
    <div className="px-3 pb-1.5">
      <div className="flex w-full items-center gap-2.5 rounded-xl bg-accent-soft px-3 py-2 text-[13px] font-semibold text-accent-text">
        <button type="button" onClick={update} disabled={busy} className="press flex min-w-0 flex-1 items-center gap-2.5 text-left hover:brightness-[0.97] disabled:opacity-80">
          <ArrowUpCircle className={cx("size-[17px] shrink-0", busy && "animate-pulse")} />
          <span className="min-w-0 flex-1 truncate" title={waiting ? waitTitle(waiting) : undefined}>
            {waiting ? t("machines.waitingApp") : busy ? t("machines.updatingApp") : t("machines.updateApp", { version: self.update })}
          </span>
        </button>
        {waiting && <UpdateNow id={self.id} className="press rounded-lg px-1.5 py-0.5 text-[12px] hover:bg-accent-text/10" />}
      </div>
    </div>
  );
}

function MachineRow({ machine, byId, pathOf, onNavigate }: { machine: MachineActivity; byId: Map<string, AgentDef>; pathOf: (w: MachineWork) => string; onNavigate?: () => void }) {
  const busy = atWork(machine) > 0;
  return (
    <li>
      <div className="flex items-center gap-2.5 px-2.5 py-1" title={t(machine.online ? "machines.online" : "machines.offline")}>
        <span className={cx("size-1.5 shrink-0 rounded-full", !machine.online ? "ring-1 ring-muted/60" : busy ? "live-dot" : "bg-success")} />
        <span className={cx("min-w-0 flex-1 truncate text-[13px]", machine.online ? "text-fg" : "text-muted")}>{machine.name}</span>
        <UpdateButton key={`${machine.update}:${!!machine.updating}`} machine={machine} />
        <AwakeButton machine={machine} />
      </div>
      {machine.work.map((w) => (
        <WorkRow key={`${w.conversationId}:${w.agentId}`} work={w} agent={byId.get(w.agentId)} href={pathOf(w)} onNavigate={onNavigate} />
      ))}
    </li>
  );
}

/** The computers as one button of the bottom row: a dot and a name for each; a click opens the list above the row. */
export function MachinesToggle({ className }: { className?: string }) {
  const list = useStore(machineActivity);
  const open = useStore(machinesOpen);
  useEffect(() => ensureMachineActivity(), []);
  // No computer known yet: the version stands in the button's place.
  if (!list?.length)
    return (
      <span className={cx("flex items-center justify-center", className)}>
        <AppVersion />
      </span>
    );
  const update = list.some((m) => m.update && !m.updating);
  return (
    <button
      type="button"
      onClick={() => setMachinesOpen(!open)}
      aria-expanded={open}
      title={t("nav.machines")}
      className={cx("press flex h-8 min-w-0 items-center justify-center gap-1.5 rounded-lg px-2 text-[12px] font-medium hover:bg-row-hover hover:text-fg", open ? "bg-row-active text-fg" : "text-muted", className)}
    >
      <span className="sr-only">{t("nav.machines")}: </span>
      <span className="flex min-w-0 items-center gap-2 overflow-hidden">
        {list.map((m) => (
          <span key={m.id} className="flex shrink-0 items-center gap-1 last:shrink last:truncate">
            <span className={cx("size-1.5 shrink-0 rounded-full", !m.online ? "ring-1 ring-muted/60" : atWork(m) ? "live-dot" : "bg-success")} aria-hidden />
            <span className="truncate">{m.name}</span>
          </span>
        ))}
      </span>
      {update && <span className="size-1.5 shrink-0 rounded-full bg-info" title={t("machines.update")} />}
      <ChevronUp className={cx("size-3.5 shrink-0 transition-transform", open && "rotate-180")} />
    </button>
  );
}

/** The open computers, above the bottom row: each with its update and its cup, and who works there; the hub's version under them. */
export function MachinesList({ onNavigate }: { onNavigate?: () => void }) {
  const list = useStore(machineActivity);
  const agentList = useStore(agents);
  const open = useStore(machinesOpen);
  const pathOf = useWorkPath();
  const byId = useMemo(() => new Map((agentList ?? []).map((a) => [a.id, a])), [agentList]);
  if (!open || !list?.length) return null;
  return (
    <section aria-label={t("nav.machines")} className="animate-in mx-2 mb-1 max-h-[40%] shrink-0 overflow-y-auto rounded-xl bg-row-hover/60 py-1">
      <ul className="flex flex-col gap-0.5">
        {list.map((m) => (
          <MachineRow key={m.id} machine={m} byId={byId} pathOf={pathOf} onNavigate={onNavigate} />
        ))}
      </ul>
      <div className="px-2.5 pt-0.5">
        <AppVersion />
      </div>
    </section>
  );
}
