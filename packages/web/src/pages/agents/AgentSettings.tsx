// An agent's settings: its own page in the settings panel (Agents → the agent). Who it is on top, one way to the chat,
// five tabs; everything is saved as it is changed, so the page has no Save button.

import { useEffect, useRef, type ReactElement, type ReactNode } from "react";
import { ArchiveRestore, MessageCircle } from "lucide-react";
import type { AgentDef } from "@piomio/shared";
import { useStore } from "../../lib/store";
import { AGENT_TABS, agentTab, type AgentTab, type WhereMemory } from "../../lib/agent-settings";
import { agents, ensureAgents } from "../../state/app";
import { archiveAgent } from "../../state/agentActions";
import { useAsk } from "../../state/ask";
import { panel, panelBack, setPanelTab } from "../../state/panel";
import { t } from "../../i18n";
import { AgentAvatar } from "../../components/AgentAvatar";
import { Button, Loading, Segmented } from "../../components/ui";
import { run } from "../chat/AgentMenu";
import { AbilitiesTab } from "./AbilitiesTab";
import { AccessTab } from "./AccessTab";
import { CharacterTab } from "./CharacterTab";
import { ProfileTab } from "./ProfileTab";
import { ThinkingTab } from "./ThinkingTab";

/** The page without its stores: the head, the tabs, and the open tab's body as children. */
export function AgentSettingsView(p: { agent: AgentDef; tab: AgentTab; onTab: (t: AgentTab) => void; onAsk: () => void; onRestore?: () => void; children: ReactNode }): ReactElement {
  const { agent } = p;
  return (
    <div className="flex flex-col gap-4 px-4 py-4 sm:px-5">
      <div className="flex items-start gap-3">
        <AgentAvatar avatar={agent.avatar} id={agent.id} name={agent.name} size={40} />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-[15px] leading-tight font-semibold">{agent.name}</h3>
          {agent.description && <p className="mt-0.5 line-clamp-2 text-[13px] text-muted">{agent.description}</p>}
        </div>
        {/* An archived agent has no chat: bringing it back comes first. */}
        {!agent.archived && (
          <Button size="sm" icon={<MessageCircle className="size-3.5" />} onClick={p.onAsk}>
            {t("agentPage.askInChat")}
          </Button>
        )}
      </div>
      {agent.archived && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-surface-2 px-3 py-2 text-[13px] text-muted">
          {t("agentPage.archived")}
          {p.onRestore && (
            <Button size="sm" icon={<ArchiveRestore className="size-3.5" />} onClick={p.onRestore}>
              {t("agentMenu.restore")}
            </Button>
          )}
        </div>
      )}
      <Segmented value={p.tab} onChange={p.onTab} options={AGENT_TABS.map((x) => ({ value: x, label: t(`agentPage.tab.${x}`) }))} className="self-start" />
      <div role="tabpanel" className="flex flex-col gap-5">
        {p.children}
      </div>
    </div>
  );
}

function Body({ agent, tab, where }: { agent: AgentDef; tab: AgentTab; where: WhereMemory }) {
  switch (tab) {
    case "profile":
      return <ProfileTab agent={agent} />;
    case "character":
      return <CharacterTab agent={agent} />;
    case "thinking":
      return <ThinkingTab agent={agent} where={where} />;
    case "abilities":
      return <AbilitiesTab agent={agent} />;
    case "access":
      return <AccessTab agent={agent} />;
  }
}

function Shown({ agent, tab }: { agent: AgentDef; tab: AgentTab }) {
  const ask = useAsk();
  // Kept here, above the tabs: the Thinking tab is unmounted whenever another one is shown.
  const where = useRef<WhereMemory>({});
  return (
    <AgentSettingsView
      agent={agent}
      tab={tab}
      onTab={setPanelTab}
      onAsk={() => ask(t("agentPage.ask"), agent.id)}
      onRestore={() => void run(archiveAgent(agent.id, false), t("agentMenu.restored", { name: agent.name }))}
    >
      <Body agent={agent} tab={tab} where={where.current} />
    </AgentSettingsView>
  );
}

/** The page of `agentId`, on `tab` (Profile when none is named). An agent that is gone gives the list back. */
export function AgentSettings({ agentId, tab }: { agentId: string; tab?: string }): ReactElement | null {
  const list = useStore(agents);
  const p = useStore(panel);
  useEffect(() => ensureAgents(), []);
  const loaded = Array.isArray(list);
  const agent = loaded ? list.find((a) => a.id === agentId) : undefined;
  const gone = loaded && !agent;
  useEffect(() => {
    if (gone) panelBack();
  }, [gone]);
  if (!loaded) return <Loading />;
  if (!agent) return null;
  return <Shown agent={agent} tab={agentTab(p.tab ?? tab)} />;
}
