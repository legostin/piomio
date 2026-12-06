// The Character tab of an agent's page: how it behaves. Its prompt, how much it does on its own, and the way to
// what starts it (the Triggers section).

import { ChevronRight, Zap } from "lucide-react";
import type { AgentDef } from "@piomio/shared";
import { parseRuns } from "../../lib/agent-settings";
import { saveAgent, type AgentPatch } from "../../state/agentSave";
import { openPanel } from "../../state/panel";
import { t } from "../../i18n";
import { Field } from "../../components/ui";
import { InitiativeChoice } from "./parts";
import { SavedInput, SavedTextarea } from "./SavedText";

/** The tab without its stores. */
export function CharacterView({ agent, onSave, onTriggers }: { agent: AgentDef; onSave: (patch: AgentPatch) => Promise<boolean>; onTriggers: () => void }) {
  return (
    <>
      <SavedTextarea label={t("agents.prompt")} hint={t("agents.promptHint")} placeholder={t("agents.promptPlaceholder")} rows={12} value={agent.prompt} onSave={(prompt) => onSave({ prompt })} />
      <Field group label={t("agents.initiative")}>
        <InitiativeChoice value={agent.initiative} onChange={(initiative) => void onSave({ initiative })} />
      </Field>
      {/* An agent that only answers never runs by itself: no budget to set. */}
      {agent.initiative > 0 && (
        <SavedInput
          type="number"
          label={t("agents.runs")}
          hint={t("agents.runsHint")}
          value={String(agent.budget.backgroundRunsPerDay)}
          check={(v) => (parseRuns(v) === undefined ? "agents.errorRuns" : undefined)}
          onSave={(v) => onSave({ budget: { ...agent.budget, backgroundRunsPerDay: parseRuns(v) ?? 0 } })}
          className="sm:w-40"
        />
      )}
      <button type="button" onClick={onTriggers} title={t("agentPage.triggersHint")} className="group flex w-full items-center gap-2.5 rounded-lg border border-border px-3 py-2 text-left transition-colors hover:bg-surface-2">
        <Zap className="size-4 shrink-0 text-muted group-hover:text-fg" />
        <span className="min-w-0 flex-1">
          <span className="block text-[13.5px]">{t("agentPage.triggers")}</span>
          <span className="block text-xs text-muted">{t("agentPage.triggersHint")}</span>
        </span>
        <ChevronRight className="size-3.5 shrink-0 text-muted/50" />
      </button>
    </>
  );
}

export function CharacterTab({ agent }: { agent: AgentDef }) {
  return <CharacterView agent={agent} onSave={(patch) => saveAgent(agent.id, patch)} onTriggers={() => openPanel("triggers")} />;
}
