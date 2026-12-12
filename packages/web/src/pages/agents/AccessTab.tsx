// The Access tab of an agent's page: what it may touch. Its folders on the person's computers, whether it asks
// before every change (the "strict" policy profile) or nothing limits it at all (UNRESTRICTED_PROFILE).

import { useEffect, type ReactNode } from "react";
import type { AgentDef } from "@piomio/shared";
import { UNRESTRICTED_PROFILE } from "@piomio/shared/types";
import { saveAgent } from "../../state/agentSave";
import { useStore } from "../../lib/store";
import { ensureGoals, goalViews } from "../../state/goals";
import { AutonomyControls } from "../../components/AutonomyControls";
import { t } from "../../i18n";
import { AgentFolders } from "../../components/AgentFolders";
import { Field, Toggle } from "../../components/ui";

/** The policy profile a switch sets: its own when turned on, "default" when turned off. */
export const profileFor = (which: "strict" | typeof UNRESTRICTED_PROFILE, on: boolean): string => (on ? which : "default");

/** The tab without its stores; `folders` is the folder lists, `onProfile` saves the policy profile. */
export function AccessView({ agent, onProfile, folders }: { agent: AgentDef; onProfile: (profile: string) => void; folders: ReactNode }) {
  const profile = agent.policyProfile || "default";
  const free = profile === UNRESTRICTED_PROFILE;
  // A profile of another name came from the agent's file: named, and left alone until a switch is used.
  const other = profile !== "strict" && profile !== "default" && !free;
  return (
    <>
      <Field group label={t("agentFolders.title")} hint={t("agentFolders.formHint")}>
        {folders}
      </Field>
      <div className="flex flex-col gap-1.5 border-t border-border pt-4">
        <Toggle checked={profile === "strict"} onChange={(on) => onProfile(profileFor("strict", on))} label={<span className="text-[13px] font-medium">{t("agentPage.strict")}</span>} />
        <span className="text-xs leading-relaxed text-muted">{t("agentPage.strictHint")}</span>
        {other && <span className="font-mono text-xs text-muted">{t("agentPage.profileNamed", { name: profile })}</span>}
      </div>
      <div className="flex flex-col gap-1.5 border-t border-border pt-4">
        <Toggle checked={free} onChange={(on) => onProfile(profileFor(UNRESTRICTED_PROFILE, on))} label={<span className="text-[13px] font-medium">{t("agentPage.unrestricted")}</span>} />
        <span className={`text-xs leading-relaxed ${free ? "text-danger" : "text-muted"}`}>{t("agentPage.unrestrictedHint")}</span>
      </div>
    </>
  );
}

/** How freely it works on its own and what that may cost: the same controls as its Now pane, the limits open. */
function Autonomy({ agentId }: { agentId: string }) {
  const view = useStore(goalViews)[agentId];
  useEffect(() => ensureGoals(agentId), [agentId]);
  if (!view) return null;
  return (
    <Field group label={t("goals.autonomyTitle")} hint={t("goals.autonomyHint")} className="border-t border-border pt-4">
      <AutonomyControls view={view} limitsOpen card={false} />
    </Field>
  );
}

export function AccessTab({ agent }: { agent: AgentDef }) {
  return (
    <>
      <AccessView agent={agent} onProfile={(policyProfile) => void saveAgent(agent.id, { policyProfile })} folders={<AgentFolders agentId={agent.id} />} />
      {!agent.archived && <Autonomy agentId={agent.id} />}
    </>
  );
}
