import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AgentDef } from "@piomio/shared";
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
  renderToStaticMarkup(createElement(AgentSettingsView, { agent: leo, tab: "profile", onTab() {}, onAsk() {}, ...over }, "BODY"));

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
