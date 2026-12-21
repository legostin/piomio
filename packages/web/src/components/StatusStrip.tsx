// What goes on, as one line at the foot of the side column: how many things wait for the person and how many agents
// are at work. A click opens it upward: what waits (each row opens its chat or task, where it is answered; the rest
// are in the Inbox), then who works on what right now. Nothing waits and nobody works: no line.

import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { ChevronUp } from "lucide-react";
import { attentionCounts } from "@piomio/shared/types";
import { useStore } from "../lib/store";
import { agents, ensureMachineActivity, machineActivity } from "../state/app";
import { useAttention, useWaiting } from "../state/attention";
import { openPanel } from "../state/panel";
import { AgentAvatar } from "./AgentAvatar";
import { useWorkPath, WorkRow } from "./MachinesBlock";
import { cx } from "./ui";
import { t } from "../i18n";

/** How many waiting items the open strip lists; the rest are a line that opens the Inbox. */
const SHOWN = 4;

export function StatusStrip({ onNavigate }: { onNavigate?: () => void }) {
  const items = useAttention();
  const waiting = useWaiting();
  const machines = useStore(machineActivity);
  const agentList = useStore(agents);
  const pathOf = useWorkPath();
  const [open, setOpen] = useState(false);
  useEffect(() => ensureMachineActivity(), []);
  const byId = useMemo(() => new Map((agentList ?? []).map((a) => [a.id, a])), [agentList]);
  // A turn that waits for an approval is among what waits for the person; one that waits for its brains does no work.
  const work = useMemo(() => (machines ?? []).flatMap((m) => m.work.filter((w) => w.step !== "offline" && w.step !== "approval")), [machines]);
  const asks = useMemo(() => (items ?? []).filter(attentionCounts), [items]);
  const quiet = !waiting && !work.length;
  useEffect(() => {
    if (quiet) setOpen(false);
  }, [quiet]);
  if (quiet) return null;
  const inbox = () => {
    openPanel("notifications");
    onNavigate?.();
  };
  return (
    <section aria-label={t("side.status")} className="mx-2 mb-1 flex max-h-[45%] shrink-0 flex-col rounded-xl bg-row-hover/60">
      {open && (
        <div className="animate-in min-h-0 overflow-y-auto px-0.5 pt-1">
          {asks.slice(0, SHOWN).map((item) => {
            const agent = byId.get(item.agentId);
            return (
              <Link key={item.id} href={item.path} onClick={onNavigate} title={item.title} className="flex items-center gap-2 rounded-lg py-1 pr-2 pl-2 text-xs transition-colors hover:bg-row-active/70">
                <AgentAvatar avatar={agent?.avatar} id={item.agentId} name={agent?.name ?? item.agentId} size={18} />
                <span className="min-w-0 flex-1 truncate text-fg">{item.title}</span>
                <span className="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden />
              </Link>
            );
          })}
          {waiting > 0 && (
            <button type="button" onClick={inbox} className="press flex w-full items-center rounded-lg py-1 pr-2 pl-2 text-left text-xs text-link hover:underline">
              {asks.length > SHOWN ? t("side.moreWaiting", { n: asks.length - SHOWN }) : t("side.openInbox")}
            </button>
          )}
          {waiting > 0 && work.length > 0 && <div className="mx-2 my-1 h-px bg-border" aria-hidden />}
          {work.map((w) => (
            <WorkRow key={`${w.conversationId}:${w.agentId}`} work={w} agent={byId.get(w.agentId)} href={pathOf(w)} onNavigate={onNavigate} flat />
          ))}
        </div>
      )}
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="press flex h-8 w-full shrink-0 items-center gap-2 rounded-xl px-2.5 text-left text-[12px] font-medium hover:bg-row-active/70">
        {waiting > 0 && <span className="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden />}
        {waiting > 0 && <span className="shrink-0 text-warning">{t("attention.pill", { n: waiting })}</span>}
        <span className="min-w-0 flex-1 truncate text-right text-muted first:text-left">{work.length > 0 ? t("machines.working", { n: work.length }) : ""}</span>
        <ChevronUp className={cx("size-3.5 shrink-0 text-muted transition-transform", open && "rotate-180")} />
      </button>
    </section>
  );
}
