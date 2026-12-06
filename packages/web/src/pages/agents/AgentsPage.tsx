// Agents: the list. A card opens the agent's own page (AgentSettings.tsx) here in the panel. New agents are made in
// the chat with the default agent ("Add agent"). Deleting asks as the agent's menu in the team list does
// (chat/AgentMenu.tsx): the default agent's successor first, then a confirmation.

import { useEffect, useState } from "react";
import { ArchiveRestore, Monitor, Pencil, Plus, Sparkles, Trash2 } from "lucide-react";
import { useStore } from "../../lib/store";
import { api, errorText } from "../../lib/api";
import { agents, hubEvents, refreshAgents } from "../../state/app";
import { activeBrain, brainReady, brains, ensureBrains, findBrain } from "../../state/brains";
import { addAgent, editAgent, panel } from "../../state/panel";
import { toast } from "../../state/toast";
import { t, type MessageKey } from "../../i18n";
import { archiveAgent } from "../../state/agentActions";
import { useAgentMenu } from "../chat/AgentMenu";
import { AgentAvatar } from "../../components/AgentAvatar";
import { Badge, Button, EmptyState, ErrorNote, IconButton, Loading, Page } from "../../components/ui";
import { AgentSettings } from "./AgentSettings";
import { computerNames, useComputers, withoutHost } from "./parts";

const SOURCE: Record<string, MessageKey> = { builtin: "agents.source.builtin", user: "agents.source.user" };

/** The Agents section: the list, or the page of the agent the panel has open. */
export function AgentsPage() {
  const p = useStore(panel);
  return p.item ? <AgentSettings key={p.item} agentId={p.item} tab={p.tab} /> : <AgentsList />;
}

function AgentsList() {
  const list = useStore(agents);
  const brainList = useStore(brains);
  useEffect(() => ensureBrains(), []);
  const computers = useComputers();
  const [error, setError] = useState<string>();
  const menu = useAgentMenu();
  // Each agent's own skills: the ones given to it, not the whole team's.
  const [own, setOwn] = useState<Record<string, string[]>>({});

  const load = () => {
    setError(undefined);
    refreshAgents().catch((e) => setError(errorText(e)));
  };
  useEffect(load, []);

  useEffect(() => {
    const loadSkills = () =>
      api.get<Array<{ name: string; agents: string[] }>>("/api/skills").then(
        (list) => {
          const by: Record<string, string[]> = {};
          for (const s of list) for (const id of s.agents) (by[id] ??= []).push(s.name);
          setOwn(by);
        },
        () => {},
      );
    void loadSkills();
    return hubEvents.on((e) => {
      if (e.type === "skills.updated" || e.type === "plugins.updated") void loadSkills();
      if (e.type === "replica.synced" && e.data.tables.includes("skill_agents")) void loadSkills();
    });
  }, []);

  return (
    <Page
      title={t("nav.agents")}
      subtitle={t("agents.subtitle")}
      actions={
        <Button variant="primary" icon={<Plus className="size-4" />} onClick={addAgent}>
          {t("agents.new")}
        </Button>
      }
    >
      {error && <ErrorNote onRetry={load}>{error}</ErrorNote>}
      {!list && !error && <Loading />}
      {list && list.length === 0 && <EmptyState icon="bot" title={t("agents.empty")} />}
      <div className="grid gap-3 sm:grid-cols-2">
        {list?.map((a) => (
          <div key={a.id} className="flex flex-col rounded-2xl border border-border bg-surface p-4 shadow-card">
            <button type="button" onClick={() => editAgent(a.id)} className="flex items-start gap-3 text-left">
              <AgentAvatar avatar={a.avatar} id={a.id} name={a.name} size={40} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">{a.name}</span>
                  <span className="font-mono text-xs text-muted">{a.id}</span>
                </div>
                <div className="mt-0.5 line-clamp-2 text-sm text-muted">{a.description || t("agents.noDescription")}</div>
              </div>
            </button>
            <div className="mt-3 flex flex-wrap gap-1.5">
              <Badge tone="info">{t("agents.initiativeBadge", { level: a.initiative })}</Badge>
              <Badge>{SOURCE[a.source] ? t(SOURCE[a.source]) : a.source}</Badge>
              {a.archived && <Badge tone="warning">{t("agents.archived")}</Badge>}
              {a.model && <Badge>{a.model}</Badge>}
              {(() => {
                // Bound: the computer and its brain, one plate; else the brain that would answer now.
                if (a.machines?.length) {
                  const row = a.brains.map((r) => findBrain(brainList, r)).find(Boolean);
                  const brain = row ? withoutHost(row.label) : (a.brains[0] ?? t("brainPicker.none"));
                  const names = computerNames(a.machines, computers);
                  return (
                    <Badge tone={brainReady(row) ? "success" : "warning"} className="max-w-full min-w-0">
                      <Monitor className="size-3 shrink-0" />
                      <span className="truncate" title={`${names} → ${brain}`}>
                        {t("agents.boundTo", { computer: names, brain })}
                      </span>
                    </Badge>
                  );
                }
                const on = activeBrain(a.brains, brainList);
                return <Badge tone={on ? "success" : "warning"}>{on ? on.label : t("brainPicker.none")}</Badge>;
              })()}
            </div>
            {own[a.id]?.length ? (
              <div className="mt-2 flex flex-wrap gap-1.5" aria-label={t("agents.ownSkills")}>
                {own[a.id].map((name) => (
                  <Badge key={name} tone="info">
                    <Sparkles className="size-3" />
                    {name}
                  </Badge>
                ))}
              </div>
            ) : null}
            {/* Icons, not words: three worded buttons do not fit a card of the panel's two columns. */}
            <div className="mt-auto flex justify-end gap-1 pt-3">
              <IconButton label={t("common.delete")} onClick={() => menu.requestDelete(a)}>
                <Trash2 className="size-4" />
              </IconButton>
              {a.archived && (
                <IconButton
                  label={t("agentMenu.restore")}
                  onClick={() =>
                    archiveAgent(a.id, false).then(
                      () => toast(t("agentMenu.restored", { name: a.name }), "success"),
                      (e) => toast(errorText(e), "error"),
                    )
                  }
                >
                  <ArchiveRestore className="size-4" />
                </IconButton>
              )}
              <IconButton label={t("common.edit")} onClick={() => editAgent(a.id)}>
                <Pencil className="size-4" />
              </IconButton>
            </div>
          </div>
        ))}
      </div>

      {menu.element}
    </Page>
  );
}
