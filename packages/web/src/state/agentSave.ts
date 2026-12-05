// One way to save a change to an agent from its page and its chat card: the `agents` store shows it at once, the hub
// gets only what changed, and a refusal puts the old value back and says why.

import type { AgentDef } from "@piomio/shared";
import { api, errorText } from "../lib/api";
import { agents, refreshAgents } from "./app";
import { toast } from "./toast";

/** What a page may change. `model: null` takes the old exact model away; code mode "off" is none. */
export type AgentPatch = Partial<
  Pick<AgentDef, "name" | "description" | "avatar" | "starters" | "prompt" | "initiative" | "brains" | "machines" | "thinking" | "tools" | "skills" | "policyProfile" | "budget" | "codeKeep">
> & { model?: null; codeMode?: "off" | "beside" | "first" };

/** The agent as the hub will have it after the patch. */
function patched(a: AgentDef, patch: AgentPatch): AgentDef {
  const { model, codeMode, ...rest } = patch;
  const next: AgentDef = { ...a, ...rest };
  if (model === null) delete next.model;
  if (codeMode === "off") delete next.codeMode;
  else if (codeMode) next.codeMode = codeMode;
  if (rest.thinking && !Object.keys(rest.thinking).length) delete next.thinking;
  if (rest.starters && !rest.starters.length) delete next.starters;
  return next;
}

/** The agent with what the patch touched as it was in `before`; whatever else changed meanwhile stays. */
function restored(a: AgentDef, before: AgentDef, patch: AgentPatch): AgentDef {
  const next: Record<string, unknown> = { ...a };
  const was = before as unknown as Record<string, unknown>;
  for (const key of Object.keys(patch)) {
    if (key in was) next[key] = was[key];
    else delete next[key];
  }
  return next as unknown as AgentDef;
}

/**
 * Changes the agent in the `agents` store at once and sends the patch. On an error: a toast, the old values back (at
 * once, also when the hub cannot be asked), false. An agent the store does not have is not saved.
 */
export async function saveAgent(id: string, patch: AgentPatch): Promise<boolean> {
  // A PUT to an id the hub does not have makes an agent: one deleted while its page was open must stay deleted.
  const before = agents.get()?.find((a) => a.id === id);
  if (!before) return false;
  agents.set((list) => list?.map((a) => (a.id === id ? patched(a, patch) : a)) ?? list);
  try {
    await api.put(`/api/agents/${encodeURIComponent(id)}`, patch);
    return true;
  } catch (e) {
    toast(errorText(e), "error");
    agents.set((list) => list?.map((a) => (a.id === id ? restored(a, before, patch) : a)) ?? list);
    await Promise.resolve(refreshAgents()).catch(() => {});
    return false;
  }
}
