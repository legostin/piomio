// The Abilities tab of an agent's page: what it can do. The skills that are its own (the whole team's are one line),
// its tools, and code mode.

import { useEffect, useState } from "react";
import { Plus, Sparkles } from "lucide-react";
import type { AgentDef } from "@piomio/shared";
import { api, errorText } from "../../lib/api";
import { useStore } from "../../lib/store";
import { allTools, holdersWith, holdersWithout, leftOutByPatterns, skillGroups, toolsShown, type SkillInfo } from "../../lib/agent-settings";
import { agents, hubEvents } from "../../state/app";
import { saveAgent, type AgentPatch } from "../../state/agentSave";
import { openPanel } from "../../state/panel";
import { toast } from "../../state/toast";
import { t } from "../../i18n";
import { Button, cx, Field, Segmented, TagInput } from "../../components/ui";
import { CODE_KEEP_DEFAULT } from "./parts";

const quiet = "shrink-0 rounded px-1 py-0.5 text-xs text-muted transition-colors hover:text-fg";

/**
 * The agent's own skills, each with what can be done about it; the skills other agents hold, behind "Give a skill";
 * the whole team's as a count. `onHolders(skill, agents)` sets who holds a skill ([] = the whole team).
 */
export function SkillsBlock({
  agent,
  skills,
  names,
  onHolders,
  onOpenSkills,
}: {
  agent: Pick<AgentDef, "id" | "skills">;
  skills: SkillInfo[];
  /** Agents' names by id, for "also …". */
  names: Record<string, string>;
  onHolders: (skill: string, agents: string[]) => void;
  onOpenSkills: () => void;
}) {
  const [giving, setGiving] = useState(false);
  const { own, team, others } = skillGroups(skills, agent.id);
  return (
    <div className="flex flex-col gap-2">
      {own.length === 0 ? (
        <div className="text-sm text-muted">{t("agentPage.skillsEmpty")}</div>
      ) : (
        <ul className="flex flex-col divide-y divide-border rounded-xl border border-border">
          {own.map((s) => {
            const rest = holdersWithout(s, agent.id);
            const also = s.agents.filter((id) => id !== agent.id).map((id) => names[id] ?? id);
            return (
              <li key={s.name} className="flex items-start gap-2.5 px-3 py-2">
                <Sparkles className="mt-0.5 size-3.5 shrink-0 text-muted" />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-mono text-[13px]">{s.name}</div>
                  {s.description && <div className="line-clamp-2 text-xs text-muted">{s.description}</div>}
                  {also.length > 0 && <div className="text-xs text-muted">{t("agentPage.skillAlso", { agents: also.join(", ") })}</div>}
                  {leftOutByPatterns(s.name, agent.skills) && <div className="text-xs text-warning">{t("agentPage.skillLeftOut")}</div>}
                </div>
                {/* Taking the last holder away gives the skill to everyone: the action says so. */}
                <button type="button" className={quiet} onClick={() => onHolders(s.name, rest ?? [])}>
                  {t(rest ? "agentPage.takeAway" : "agentPage.giveToTeam")}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {others.length > 0 &&
        (giving ? (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("agentPage.giveSkill")}>
            {others.map((s) => (
              <button
                key={s.name}
                type="button"
                title={s.description}
                onClick={() => {
                  setGiving(false);
                  onHolders(s.name, holdersWith(s, agent.id));
                }}
                className="rounded-lg border border-dashed border-border px-2 py-0.5 font-mono text-xs text-muted hover:border-accent hover:text-accent-text"
              >
                + {s.name}
              </button>
            ))}
          </div>
        ) : (
          <Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => setGiving(true)} className="self-start">
            {t("agentPage.giveSkill")}
          </Button>
        ))}
      {team.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted">
          <span>{t("agentPage.teamSkills", { n: team.length })}</span>
          <button type="button" onClick={onOpenSkills} className="font-medium text-fg hover:underline">
            {t("agentPage.allSkills")}
          </button>
        </div>
      )}
    </div>
  );
}

/** The hub's skills with who holds each, kept current. */
function useSkills(): SkillInfo[] {
  const [list, setList] = useState<SkillInfo[]>([]);
  useEffect(() => {
    let live = true;
    const load = () =>
      api.get<SkillInfo[]>("/api/skills").then(
        (l) => live && Array.isArray(l) && setList(l),
        () => {},
      );
    void load();
    const off = hubEvents.on((e) => {
      if (e.type === "skills.updated" || e.type === "plugins.updated") void load();
      if (e.type === "replica.synced" && e.data.tables.includes("skill_agents")) void load();
    });
    return () => {
      live = false;
      off();
    };
  }, []);
  return list;
}

const MODES = ["off", "beside", "first"] as const;

export function AbilitiesTab({ agent }: { agent: AgentDef }) {
  const skills = useSkills();
  const team = useStore(agents);
  const names = Object.fromEntries((team ?? []).map((a) => [a.id, a.name]));
  const save = (patch: AgentPatch) => void saveAgent(agent.id, patch);
  const holders = (skill: string, ids: string[]) => void api.put(`/api/skills/${encodeURIComponent(skill)}/agents`, { agents: ids }).catch((e) => toast(errorText(e), "error"));
  // "Only chosen" with nothing chosen yet is not saved: the hub keeps "all" until the first pattern is added, and the
  // switch follows the agent's own list (a refused "All tools" shows the list again).
  const [asked, setAsked] = useState(false);
  const tools = toolsShown(agent.tools, asked);
  const patterned = agent.skills.length > 0 && !(agent.skills.length === 1 && agent.skills[0] === "*");
  const mode = agent.codeMode ?? "off";

  return (
    <>
      <Field group label={t("agents.ownSkills")}>
        <SkillsBlock agent={agent} skills={skills} names={names} onHolders={holders} onOpenSkills={() => openPanel("skills")} />
      </Field>
      {patterned && (
        <Field group label={t("agents.skills")} hint={t("agents.skillsHint")}>
          <TagInput value={agent.skills} onChange={(v) => save({ skills: v })} placeholder="*" />
        </Field>
      )}
      <Field group label={t("agents.tools")} hint={tools.only ? t("agents.toolsHint") : undefined}>
        <Segmented
          value={tools.only ? "chosen" : "all"}
          onChange={(v) => {
            setAsked(v === "chosen");
            if (v === "all" && !allTools(agent.tools)) save({ tools: ["*"] });
          }}
          options={[
            { value: "all", label: t("agentPage.toolsAll") },
            { value: "chosen", label: t("agentPage.toolsChosen") },
          ]}
          className="self-start"
        />
        {/* The last pattern stays until "All tools" is chosen: an empty list is not a choice the person made. */}
        {tools.only && <TagInput value={tools.chosen} onChange={(v) => v.length && save({ tools: v })} placeholder="browser_*" />}
        {tools.none && <div className="text-xs text-muted">{t("agentPage.toolsNone")}</div>}
      </Field>
      <Field group label={t("agents.codeMode")}>
        <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label={t("agents.codeMode")}>
          {MODES.map((m) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={mode === m}
              onClick={() => mode !== m && save({ codeMode: m })}
              className={cx("rounded-xl border p-3 text-left transition", mode === m ? "border-accent bg-accent-soft/60 ring-2 ring-accent/20" : "border-border hover:bg-surface-2")}
            >
              <div className="text-sm font-semibold">{t(`agents.codeMode.${m}`)}</div>
              <div className="mt-1 text-xs leading-relaxed text-muted">{t(`agents.codeModeHint.${m}`)}</div>
            </button>
          ))}
        </div>
      </Field>
      {mode === "first" && (
        <Field group label={t("agents.codeKeep")} hint={t("agents.codeKeepHint")}>
          <TagInput value={agent.codeKeep ?? CODE_KEEP_DEFAULT} onChange={(codeKeep) => save({ codeMode: "first", codeKeep })} placeholder="browser_*" />
        </Field>
      )}
    </>
  );
}
