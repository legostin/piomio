// The Thinking tab of an agent's page: where it thinks (anywhere, or a computer and a brain there) and how (a preset
// per kind of work, the chat's exact model and effort). The two stand side by side, so a change in "where" that gives
// the agent another brain also takes away what a kind of work had pinned to the old one (lib/agent-settings.ts).

import { useState } from "react";
import { ChevronRight } from "lucide-react";
import type { AgentDef } from "@piomio/shared";
import { whereChange, type WhereMemory, type WhereValue } from "../../lib/agent-settings";
import { saveAgent } from "../../state/agentSave";
import { refreshThinking } from "../../state/thinking";
import { t } from "../../i18n";
import { cx, Field } from "../../components/ui";
import { Exact, useThinkingMenu } from "../chat/ThinkingMenu";
import { ThinkingRows } from "../chat/ThinkingRows";
import { WhereItThinks } from "./parts";

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** The model from before presets ("used when no choice names one"): no field for it any more, only a way to take it away. */
export function OldModel({ model, onRemove }: { model: string; onRemove: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-surface-2 px-3 py-2 text-[13px] text-muted">
      <span className="min-w-0 break-words">{t("agentPage.oldModel", { model })}</span>
      <button type="button" onClick={onRemove} className="rounded px-1 py-0.5 font-medium text-fg hover:underline">
        {t("common.remove")}
      </button>
    </div>
  );
}

/** The chat's exact model and effort, behind a line: open from the start only when one is set. */
function ExactForChat({ agent }: { agent: AgentDef }) {
  const m = useThinkingMenu(agent);
  const [open, setOpen] = useState<boolean>();
  const o = m.option;
  if (!o || !(o.models.length || o.efforts.length)) return null;
  const shown = open ?? m.isExact;
  return (
    <div>
      <button type="button" aria-expanded={shown} onClick={() => setOpen(!shown)} className="flex w-full items-center gap-2 rounded-lg py-1 text-left text-[13px] text-muted transition hover:text-fg">
        <ChevronRight className={cx("size-4 shrink-0 transition-transform", shown && "rotate-90")} />
        <span className="flex-1">{t("thinking.exact")}</span>
        {m.isExact && <span className="truncate text-xs text-fg">{m.how}</span>}
      </button>
      {shown && (
        <div className="space-y-2 pt-1 pl-6">
          <Exact m={m} what="model" />
          <Exact m={m} what="effort" />
        </div>
      )}
    </div>
  );
}

/** `where`: what the page remembers about "where" while it is open (this tab comes and goes with the tab row). */
export function ThinkingTab({ agent, where }: { agent: AgentDef; where?: WhereMemory }) {
  const machines = agent.machines ?? [];
  const change = (next: WhereValue) => {
    if (same(next.brains, agent.brains) && same(next.machines, machines)) return;
    const patch = whereChange(agent, next);
    if (patch) void saveAgent(agent.id, patch).then(() => refreshThinking(agent.id));
  };
  return (
    <>
      <Field group label={t("agents.where")} hint={t(machines.length ? "agents.whereBoundHint" : "agents.whereAnyHint")}>
        <WhereItThinks value={{ brains: agent.brains, machines }} onChange={change} memory={where} />
      </Field>
      <Field group label={t("agentPage.how")}>
        <div className="overflow-hidden rounded-xl border border-border">
          <ThinkingRows agentId={agent.id} />
        </div>
        <ExactForChat agent={agent} />
      </Field>
      {agent.model && <OldModel model={agent.model} onRemove={() => void saveAgent(agent.id, { model: null }).then(() => refreshThinking(agent.id))} />}
    </>
  );
}
