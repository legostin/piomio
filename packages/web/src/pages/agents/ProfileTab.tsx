// The Profile tab of an agent's page: who it is. Its name, its look, what it is for, the buttons of its empty chat.

import type { AgentDef } from "@piomio/shared";
import { defaultAvatar } from "@piomio/shared/avatar";
import { pageActions, startersFrom } from "../../lib/agent-settings";
import { archiveAgent } from "../../state/agentActions";
import { saveAgent, type AgentPatch } from "../../state/agentSave";
import { t, type MessageKey } from "../../i18n";
import { Field } from "../../components/ui";
import { run, useAgentMenu } from "../chat/AgentMenu";
import { AvatarPicker } from "./parts";
import { SavedInput } from "./SavedText";

const SOURCE: Record<string, MessageKey> = { builtin: "agents.source.builtin", user: "agents.source.user" };
const STARTER_SLOTS = [0, 1, 2];
const quiet = "rounded px-1 py-0.5 transition-colors hover:text-fg";

export function ProfileTab({ agent }: { agent: AgentDef }) {
  const menu = useAgentMenu();
  const save = (patch: AgentPatch) => saveAgent(agent.id, patch);
  const starters = agent.starters ?? [];
  const actions = pageActions(agent);
  /** The three lines with one of them retyped, as a list: empty lines drop out and the rest move up. */
  const startersWith = (i: number, text: string) => startersFrom(STARTER_SLOTS.map((n) => (n === i ? text : (starters[n] ?? ""))));

  return (
    <>
      <SavedInput
        label={t("agents.name")}
        value={agent.name}
        placeholder={t("agents.namePlaceholder")}
        maxLength={60}
        check={(v) => (v ? undefined : "agents.errorName")}
        onSave={(name) => save({ name })}
      />
      <AvatarPicker preview={false} value={agent.avatar ?? defaultAvatar(agent.id)} name={agent.name} id={agent.id} onChange={(avatar) => void save({ avatar })} />
      <SavedInput label={t("agents.description")} hint={t("agents.descriptionHint")} value={agent.description} onSave={(description) => save({ description })} />
      <Field group label={t("agentPage.starters")} hint={t("agentPage.startersHint")}>
        <div className="flex flex-col gap-1.5">
          {STARTER_SLOTS.map((i) => (
            <SavedInput key={i} bare label={`${t("agentPage.starters")} ${i + 1}`} value={starters[i] ?? ""} maxLength={80} onSave={(text) => save({ starters: startersWith(i, text) })} />
          ))}
        </div>
      </Field>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border pt-3 text-xs text-muted">
        <span className="font-mono">{agent.id}</span>
        <span>{SOURCE[agent.source] ? t(SOURCE[agent.source]) : agent.source}</span>
        <span className="flex-1" />
        {actions.includes("restore") && (
          <button type="button" className={quiet} onClick={() => void run(archiveAgent(agent.id, false), t("agentMenu.restored", { name: agent.name }))}>
            {t("agentMenu.restore")}
          </button>
        )}
        {actions.includes("archive") && (
          <button type="button" className={quiet} onClick={() => menu.requestArchive(agent)}>
            {t("agentMenu.archive")}
          </button>
        )}
        {actions.includes("delete") && (
          <button type="button" className={`${quiet} hover:text-danger`} onClick={() => menu.requestDelete(agent)}>
            {t("agentMenu.delete")}
          </button>
        )}
      </div>
      {menu.element}
    </>
  );
}
