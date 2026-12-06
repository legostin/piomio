// Skills, commands and tools. Who has a skill is changed in the chat: its line opens the assistant's dialog.

import { useEffect, useMemo, useState } from "react";
import { useLocation } from "wouter";
import { ChevronRight, Search } from "lucide-react";
import { api, errorText } from "../lib/api";
import { useStore } from "../lib/store";
import { agents, hubEvents, refreshAgents } from "../state/app";
import { askInChat } from "../state/ask";
import { closePanel } from "../state/panel";
import { formatDate, locale, t, type MessageKey } from "../i18n";
import { relativeTime } from "../lib/format";
import { AgentAvatar } from "../components/AgentAvatar";
import { Badge, EmptyState, ErrorNote, Input, Loading, Page, Segmented } from "../components/ui";

interface Skill {
  name: string;
  description: string;
  source: string;
  /** Who has it; empty: the whole team. */
  agents: string[];
  /** How often it was used through the hub and when last; absent from a hub that does not count yet. */
  uses?: number;
  lastUsedAt?: string;
  lastRunFailed?: boolean;
  /** Not used for 30 days. */
  unused?: boolean;
  /** When it was made from the person's repeated requests. */
  fromRequests?: string;
}

/** Where a skill came from and how it is used: the muted line under its description. */
function SkillFacts({ skill }: { skill: Skill }) {
  if (skill.uses === undefined) return null;
  const parts = [
    ...(skill.fromRequests ? [t("skills.fromRequests", { date: formatDate(skill.fromRequests, { day: "numeric", month: "short" }) })] : []),
    skill.uses > 0 && skill.lastUsedAt ? t("skills.used", { count: skill.uses, date: relativeTime(skill.lastUsedAt) }) : t("skills.neverUsed"),
  ];
  return (
    <div className="mt-1 text-xs text-muted">
      {parts.join(" · ")}
      {skill.lastRunFailed && (
        <>
          {" · "}
          <span className="text-warning">{t("skills.lastRunStopped")}</span>
        </>
      )}
    </div>
  );
}
interface Command {
  name: string;
  description: string;
  source: string;
}
interface Tool {
  name: string;
  description: string;
  effect: "read" | "local-write" | "external";
  owner: string;
  source: boolean;
}

type Tab = "skills" | "commands" | "tools";

const EFFECT: Record<Tool["effect"], { label: MessageKey; tone: "success" | "info" | "warning" }> = {
  read: { label: "skills.effect.read", tone: "success" },
  "local-write": { label: "skills.effect.localWrite", tone: "info" },
  external: { label: "skills.effect.external", tone: "warning" },
};

const TAB_LABELS: Record<Tab, MessageKey> = { skills: "skills.tab.skills", commands: "skills.tab.commands", tools: "skills.tab.tools" };
const EMPTY: Record<Tab, MessageKey> = { skills: "skills.empty.skills", commands: "skills.empty.commands", tools: "skills.empty.tools" };

export function SkillsPage() {
  const [tab, setTab] = useState<Tab>("skills");
  const [skills, setSkills] = useState<Skill[] | null>(null);
  const [commands, setCommands] = useState<Command[] | null>(null);
  const [tools, setTools] = useState<Tool[] | null>(null);
  const [error, setError] = useState<string>();
  const [q, setQ] = useState("");
  const team = useStore(agents);
  const [, navigate] = useLocation();

  useEffect(() => {
    if (!agents.get()) refreshAgents().catch(() => {});
  }, []);

  useEffect(() => {
    const load = () => {
      setError(undefined);
      Promise.all([api.get<Skill[]>("/api/skills"), api.get<Command[]>("/api/commands"), api.get<Tool[]>("/api/tools")]).then(
        ([s, c, tl]) => {
          setSkills(s);
          setCommands(c);
          setTools(tl);
        },
        (e) => setError(errorText(e)),
      );
    };
    load();
    return hubEvents.on((e) => {
      if (e.type === "plugins.updated" || e.type === "skills.updated" || e.type === "agents.updated") load();
      if (e.type === "replica.synced" && e.data.tables.includes("skill_agents")) load();
    });
  }, []);

  const query = q.trim().toLowerCase();
  const match = (x: { name: string; description: string }) => !query || x.name.toLowerCase().includes(query) || x.description.toLowerCase().includes(query);
  const items = useMemo(() => {
    const list = tab === "skills" ? skills : tab === "commands" ? commands : tools;
    return (list ?? []).filter(match).sort((a, b) => a.name.localeCompare(b.name, locale));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, skills, commands, tools, query]);

  return (
    <Page title={t("nav.skills")} subtitle={t("skills.subtitle")}>
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Segmented<Tab>
          value={tab}
          onChange={setTab}
          options={(Object.keys(TAB_LABELS) as Tab[]).map((value) => ({
            value,
            label: `${t(TAB_LABELS[value])} ${(value === "skills" ? skills : value === "commands" ? commands : tools)?.length ?? ""}`,
          }))}
        />
        <div className="relative sm:w-64">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("common.search")} className="pl-9" aria-label={t("common.search")} />
        </div>
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
      {!skills && !error && <Loading />}
      {skills && items.length === 0 && (
        <EmptyState
          icon="sparkles"
          title={query ? t("common.nothingFound") : t(EMPTY[tab])}
          hint={!query && tab !== "tools" ? t("skills.emptyHint") : undefined}
        />
      )}
      {items.length > 0 && (
        <div className="overflow-hidden rounded-2xl border border-border bg-surface shadow-card">
          {items.map((x, i) => (
            <div key={`${x.name}-${i}`} className={`px-4 py-3 ${i ? "border-t border-border" : ""}`}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-sm font-medium">{tab === "commands" ? `/${x.name.replace(/^\//, "")}` : x.name}</span>
                {"effect" in x ? (
                  <>
                    <Badge tone={EFFECT[(x as Tool).effect]?.tone ?? "info"}>{EFFECT[(x as Tool).effect] ? t(EFFECT[(x as Tool).effect].label) : (x as Tool).effect}</Badge>
                    <Badge>{(x as Tool).owner}</Badge>
                    {(x as Tool).source && <Badge tone="warning">{t("skills.externalContent")}</Badge>}
                  </>
                ) : (
                  <>
                    <Badge>{(x as Skill).source}</Badge>
                    {(x as Skill).unused && <Badge tone="warning">{t("skills.unused")}</Badge>}
                  </>
                )}
              </div>
              {x.description && <div className="mt-1 text-sm text-muted">{x.description}</div>}
              {"agents" in x && <SkillFacts skill={x as Skill} />}
              {"agents" in x && (
                <button
                  type="button"
                  onClick={() => {
                    closePanel();
                    void askInChat(undefined, t("skills.askHolders", { name: x.name }), navigate);
                  }}
                  title={t("skills.holdersHint")}
                  className="group mt-2 flex max-w-full flex-wrap items-center gap-x-3 gap-y-1 text-left text-xs text-muted hover:text-fg"
                >
                  {(x as Skill).agents.length === 0 ? (
                    <span>{t("skills.wholeTeam")}</span>
                  ) : (
                    (x as Skill).agents.map((id) => {
                      const a = team?.find((m) => m.id === id);
                      return (
                        <span key={id} className="inline-flex items-center gap-1.5">
                          <AgentAvatar avatar={a?.avatar} id={id} name={a?.name ?? id} size={18} />
                          {a?.name ?? id}
                        </span>
                      );
                    })
                  )}
                  <ChevronRight className="size-3.5 opacity-0 transition group-hover:opacity-100" />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </Page>
  );
}
