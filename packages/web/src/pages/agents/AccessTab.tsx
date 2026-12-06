// The Access tab of an agent's page: what it may touch. Its folders on the person's computers, and whether it asks
// before every change (the "strict" policy profile).

import type { ReactNode } from "react";
import type { AgentDef } from "@piomio/shared";
import { saveAgent } from "../../state/agentSave";
import { t } from "../../i18n";
import { AgentFolders } from "../../components/AgentFolders";
import { Field, Toggle } from "../../components/ui";

/** The tab without its stores; `folders` is the folder lists. */
export function AccessView({ agent, onStrict, folders }: { agent: AgentDef; onStrict: (on: boolean) => void; folders: ReactNode }) {
  const profile = agent.policyProfile || "default";
  // A profile that is neither "strict" nor "default" came from the agent's file: named, and left alone until the switch is used.
  const other = profile !== "strict" && profile !== "default";
  return (
    <>
      <Field group label={t("agentFolders.title")} hint={t("agentFolders.formHint")}>
        {folders}
      </Field>
      <div className="flex flex-col gap-1.5 border-t border-border pt-4">
        <Toggle checked={profile === "strict"} onChange={onStrict} label={<span className="text-[13px] font-medium">{t("agentPage.strict")}</span>} />
        <span className="text-xs leading-relaxed text-muted">{t("agentPage.strictHint")}</span>
        {other && <span className="font-mono text-xs text-muted">{t("agentPage.profileNamed", { name: profile })}</span>}
      </div>
    </>
  );
}

export function AccessTab({ agent }: { agent: AgentDef }) {
  return <AccessView agent={agent} onStrict={(on) => void saveAgent(agent.id, { policyProfile: on ? "strict" : "default" })} folders={<AgentFolders agentId={agent.id} />} />;
}
