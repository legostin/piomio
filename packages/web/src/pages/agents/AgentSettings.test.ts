import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AgentDef } from "@piomio/shared";
import { SkillsBlock } from "./AbilitiesTab";
import { AccessView, profileFor } from "./AccessTab";
import { AgentSettings, AgentSettingsView } from "./AgentSettings";
import { CharacterView } from "./CharacterTab";
import { OldModel } from "./ThinkingTab";

vi.mock("../../state/app", async () => {
  const { createStore, Emitter } = await import("../../lib/store");
  return { session: createStore(null), agents: createStore([]), team: createStore(null), hubEvents: new Emitter(), ensureAgents() {}, refreshAgents: async () => [] };
});
vi.mock("../../state/panel", async () => {
  const { createStore } = await import("../../lib/store");
  return { panel: createStore({ open: true, section: "agents" }), panelBack() {}, openPanel() {}, editAgent() {}, addAgent() {} };
});
vi.mock("../../state/ask", () => ({ useAsk: () => () => {} }));
vi.mock("../../lib/api", () => ({ api: {}, errorText: String }));
vi.mock("../../state/toast", () => ({ toast: () => {} }));

const leo = {
  id: "leo",
  name: "Leo",
  description: "Finds and checks facts",
  brains: [],
  initiative: 1,
  tools: ["*"],
  skills: [],
  policyProfile: "default",
  budget: { backgroundRunsPerDay: 30 },
  prompt: "",
  source: "user",
} as unknown as AgentDef;
const view = (over: Partial<Parameters<typeof AgentSettingsView>[0]> = {}) =>
  renderToStaticMarkup(createElement(AgentSettingsView, { agent: leo, tab: "profile", onTab() {}, onAsk() {}, children: "BODY", ...over }));

describe("an agent's page", () => {
  it("shows who it is, one way to the chat, and the five tabs in order with the open one marked", () => {
    const html = view();
    expect(html).toContain("Leo");
    expect(html).toContain("Finds and checks facts");
    expect(html.match(/Change in the chat/g)).toHaveLength(1);
    const at = ["Profile", "Character", "Thinking", "Abilities", "Access"].map((x) => html.indexOf(`>${x}<`));
    expect(at.every((i) => i > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(html).toMatch(/aria-selected="true"[^>]*><span[^>]*>Profile</);
    expect(html).toContain("BODY");
    expect(html).not.toContain("Save");
  });

  it("an archived agent's page says so and offers to bring it back", () => {
    const html = view({ agent: { ...leo, archived: true }, onRestore() {} });
    expect(html).toContain("This agent is in the archive");
    expect(html).toContain("Restore");
    expect(view()).not.toContain("This agent is in the archive");
  });

  it("an archived agent has no chat to change it in", () => {
    expect(view({ agent: { ...leo, archived: true } })).not.toContain("Change in the chat");
  });

  it("an agent that is gone renders nothing and does not throw", () => {
    expect(renderToStaticMarkup(createElement(AgentSettings, { agentId: "ghost" }))).toBe("");
  });
});

const character = (over: Partial<AgentDef>) => renderToStaticMarkup(createElement(CharacterView, { agent: { ...leo, ...over }, onSave: async () => true, onTriggers() {} }));

describe("the Character tab", () => {
  it("an agent that only answers has no runs a day; one that works by itself has", () => {
    expect(character({ initiative: 0 })).not.toContain("Background runs per day");
    expect(character({ initiative: 1 })).toContain("Background runs per day");
  });

  it("has the prompt, the three initiative choices and a way to the triggers", () => {
    const html = character({ initiative: 2, prompt: "You are careful." });
    expect(html).toContain("You are careful.");
    expect(html.match(/role="radio"/g)).toHaveLength(3);
    expect(html).toContain("Triggers");
    expect(html).toContain('value="30"');
  });
});

describe("the Thinking tab", () => {
  it("names the model from before presets, with a way to take it away", () => {
    const html = renderToStaticMarkup(createElement(OldModel, { model: "opus", onRemove() {} }));
    expect(html).toContain("Exact model for everything: opus");
    expect(html).toContain("Remove");
  });
});

const skills = [
  { name: "post", agents: ["smm"] },
  { name: "digest", agents: ["smm", "leo"] },
  { name: "pdf", agents: [] },
  { name: "audit", agents: ["leo"] },
];
const block = (agent = { id: "smm", skills: ["*"] }) => renderToStaticMarkup(createElement(SkillsBlock, { agent, skills, names: { leo: "Leo", smm: "SMM" }, onHolders() {}, onOpenSkills() {} }));
const access = (over: Partial<AgentDef>) => renderToStaticMarkup(createElement(AccessView, { agent: { ...leo, ...over }, onProfile() {}, folders: "FOLDERS" }));

describe("the Abilities tab", () => {
  it("lists its own skills: one it shares can be taken away, one only it has goes to the team instead", () => {
    const html = block();
    expect(html).toContain("digest");
    expect(html).toContain("also Leo");
    expect(html.match(/Take away/g)).toHaveLength(1);
    expect(html.match(/Give to the whole team/g)).toHaveLength(1);
    expect(html).toContain("1 skill of the whole team");
    expect(html).toContain("Give a skill");
    expect(html).not.toContain("pdf");
    expect(html).not.toContain("left out by its skill patterns");
  });

  it("says when its own patterns leave a skill it holds out", () => {
    expect(block({ id: "smm", skills: ["post*"] })).toContain("left out by its skill patterns");
  });

  it("an agent with no skill of its own says so in a line", () => {
    expect(block({ id: "nobody", skills: [] })).toContain("No skills of its own yet");
  });
});

describe("the Access tab", () => {
  it("strict mode is a switch; another profile is named and left alone", () => {
    expect(access({ policyProfile: "strict" })).toMatch(/aria-checked="true"/);
    expect(access({ policyProfile: "default" })).toMatch(/aria-checked="false"/);
    expect(access({ policyProfile: "default" })).not.toContain("Policy profile");
    expect(access({ policyProfile: "kiosk" })).toContain("Policy profile: kiosk");
    expect(access({ policyProfile: "kiosk" })).toMatch(/aria-checked="false"/);
    expect(access({})).toContain("FOLDERS");
  });

  it("no limits is a switch of its own, said in red while it is on", () => {
    const on = access({ policyProfile: "unrestricted" });
    expect(on.match(/aria-checked="true"/g)).toHaveLength(1);
    expect(on).toContain("No limits");
    expect(on).toContain("text-danger");
    expect(on).not.toContain("Policy profile");
    expect(access({ policyProfile: "default" })).not.toContain("text-danger");
    expect(profileFor("unrestricted", true)).toBe("unrestricted");
    expect(profileFor("unrestricted", false)).toBe("default");
    expect(profileFor("strict", true)).toBe("strict");
  });
});
