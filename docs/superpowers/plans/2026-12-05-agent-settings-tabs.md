# An Agent's Settings as One Page with Tabs: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the agent editor modal with the agent's own page in the settings panel: five tabs, everything saved at once, thinking per kind of work, own skills and starters brought onto it.

**Architecture:** The page is an item of the panel's Agents section (`PanelState.item`, like a plugin's page). Decisions that can go wrong live in one pure module (`lib/agent-settings.ts`) with tests; one saving helper changes the `agents` store at once and sends a partial `PUT /api/agents/:id`. The hub gets one new route (who holds a skill) and two small normalisations of the agent `PUT`.

**Tech Stack:** React 19 + Tailwind in `packages/web` (stores from `lib/store`, `Segmented`/`Field`/`TagInput`/`Toggle` from `components/ui.tsx`), vitest (logic and `renderToStaticMarkup`, no DOM), Fastify routes in `packages/core/src/server/api.ts`, Playwright panel checks in `packages/web/e2e`.

**Spec:** `docs/superpowers/specs/2026-12-05-agent-settings-tabs-design.md`. Read it first: the tabs' contents, the saving rules and the three "where it thinks" rules are there and are not repeated here.

## Global Constraints

- A fresh worktree has no `node_modules`: run `npm ci` at the repo root first, or `@piomio/*` resolves to another checkout and `tsc` shows bogus errors.
- Every user-facing string goes through a catalog: web `packages/web/src/i18n/{en,ru}.ts`, core `packages/core/src/locales/{en,ru}.ts`. English is the source, both catalogs keep the same keys (each package's `i18n.test.ts` checks). New web keys and their wording are in the table at the end; delete keys nothing uses any more.
- Code and comments are English. Local imports carry the `.ts`/`.tsx` extension as the neighbours do; `import type` for types.
- No Save button and no modal anywhere on the page. No new field on `AgentDef`; `packages/shared` contracts do not change.
- Interface law: full minimalism. A block that has nothing to show (no own skills, no old model, patterns that are `*`) is absent or one quiet line, never an empty frame.
- Tests write temp files only under `tmpdir()`.
- Commit after each task. Do not push or open a PR until the person says so (Task 8).

## Review Focus

- **A kind of work pinned to a brain by its kind only** (`thinking.chat.brain: "codex"`, no `@`): it agrees with a first brain `codex@mach_1` and must not lose its exact model when the list is reordered. (Task 1)
- **A skill the agent holds but its own patterns leave out** (`skills: ["post-*"]`, holder of `digest`): the row is there and says the patterns leave it out, so "it has it and cannot use it" is visible. (Tasks 1, 6)
- **A save refused by the hub** (the demo's 409, a network error, three starters of which one is 81 characters): the old value comes back and the person sees why; the page does not show a value the hub does not have. (Task 3)
- **The page's agent disappears or is archived while open** (deleted from the chat, from another device): the page goes back to the list, or shows the archive note; no crash on `undefined`. (Task 3)
- **An API answer that is not what was asked for** (the panel fixture answers every `/api/**` call with `{ items: [], more: false }`): the page opens on Profile and renders. (Tasks 3, 7)

## File Structure

```
packages/web/src/lib/agent-settings.ts        pure rules: tabs, "where" change, skills arithmetic, text checks
packages/web/src/lib/agent-settings.test.ts
packages/web/src/state/agentSave.ts           saveAgent(id, patch): store at once, PUT, back on error
packages/web/src/pages/agents/AgentsPage.tsx  the list (from pages/Agents.tsx); shows the page when the panel has an item
packages/web/src/pages/agents/AgentSettings.tsx   head, tabs, which tab
packages/web/src/pages/agents/AgentSettings.test.ts
packages/web/src/pages/agents/SavedText.tsx   text fields that save when left
packages/web/src/pages/agents/parts.tsx       AvatarPicker, InitiativeChoice, WhereItThinks, BrainsEditor, useComputers (moved)
packages/web/src/pages/agents/ProfileTab.tsx  CharacterTab.tsx  ThinkingTab.tsx  AbilitiesTab.tsx  AccessTab.tsx
packages/web/src/pages/chat/ThinkingRows.tsx  the per-kind rows, shared by ThinkingCard and ThinkingTab
packages/core/test/agent-settings-api.test.ts
```

`packages/web/src/pages/Agents.tsx` is deleted at the end of Task 3; its importers (`components/SettingsPanel.tsx`, `pages/chat/AgentProfileCard.tsx`, any other `from "../Agents"`) point at the new files.

---

### Task 1: The rules, as pure functions

**Files:**
- Create: `packages/web/src/lib/agent-settings.ts`
- Test: `packages/web/src/lib/agent-settings.test.ts`

**Interfaces:**
- Produces:

```ts
export type AgentTab = "profile" | "character" | "thinking" | "abilities" | "access";
export const AGENT_TABS: readonly AgentTab[]; // in this order
/** The tab a request names, or "profile". */
export function agentTab(v: string | undefined): AgentTab;

export interface WhereValue { brains: string[]; machines: string[] }
/** What a change in "where it thinks" saves: undefined = save nothing (spec rule 2). `thinking` is present only when a pin was dropped (rule 1). */
export function whereChange(agent: Pick<AgentDef, "brains" | "machines" | "thinking">, next: WhereValue): (WhereValue & { thinking?: AgentThinking }) | undefined;
/** The list "Anywhere" comes back to (rule 3): the remembered one when it has brains, else the bound one. */
export function anywhereList(remembered: string[] | undefined, bound: string[]): string[];

export interface SkillInfo { name: string; description?: string; agents: string[] }
/** own: the agent is a holder; team: nobody is; others: held, not by it. Each sorted by name. */
export function skillGroups(skills: SkillInfo[], agentId: string): { own: SkillInfo[]; team: SkillInfo[]; others: SkillInfo[] };
/** The holders without the agent; undefined when it is the only one (then the action is "give to the whole team" = []). */
export function holdersWithout(skill: SkillInfo, agentId: string): string[] | undefined;
export function holdersWith(skill: SkillInfo, agentId: string): string[];
/** The agent's own patterns leave the skill out (lib/glob.ts matchesAny; no patterns = all). */
export function leftOutByPatterns(skill: string, patterns: string[]): boolean;

/** A whole number ≥ 0 from the field's text, or undefined. */
export function parseRuns(text: string): number | undefined;
/** Up to three lines, trimmed, empty ones dropped. */
export function startersFrom(lines: string[]): string[];
/** "All tools": no globs, or just "*". */
export function allTools(tools: string[]): boolean;
```

- [ ] **Step 1: Write the failing tests** in `agent-settings.test.ts`:

```ts
const agent = (over = {}) => ({ brains: ["claude-code@local", "codex@local"], machines: [], thinking: undefined, ...over });

describe("where it thinks", () => {
  it("saves a reorder below the first brain as it is, pins untouched", () => {
    const a = agent({ brains: ["a@local", "b@local", "c@local"], thinking: { chat: { brain: "a@local", model: "opus", effort: "high" } } });
    expect(whereChange(a, { brains: ["a@local", "c@local", "b@local"], machines: [] })).toEqual({ brains: ["a@local", "c@local", "b@local"], machines: [] });
  });
  it("a new first brain takes the pin and its exact model and effort off the choices that named another; the preset stays", () => {
    const a = agent({ thinking: { chat: { brain: "claude-code@local", model: "opus", effort: "high", preset: "deep" }, task: { preset: "fast" } } });
    expect(whereChange(a, { brains: ["codex@local", "claude-code@local"], machines: [] })).toEqual({
      brains: ["codex@local", "claude-code@local"], machines: [], thinking: { chat: { preset: "deep" }, task: { preset: "fast" } },
    });
  });
  it("a choice left with nothing goes away", () => {
    const a = agent({ thinking: { chat: { brain: "claude-code@local", model: "opus" } } });
    expect(whereChange(a, { brains: ["codex@local"], machines: [] })!.thinking).toEqual({});
  });
  it("a pin by the brain's kind agrees with that kind on any machine", () => {
    const a = agent({ brains: ["claude-code@local", "codex@mach_1"], thinking: { chat: { brain: "codex", model: "gpt-5" } } });
    expect(whereChange(a, { brains: ["codex@mach_1", "claude-code@local"], machines: [] })!.thinking).toBeUndefined();
  });
  it("binding to a computer drops a pin to a brain that is not the one chosen there, even with the same first brain", () => {
    const a = agent({ brains: ["a@local", "b@local"], thinking: { task: { brain: "b@local", effort: "low" } } });
    expect(whereChange(a, { brains: ["a@local"], machines: ["mac"] })).toEqual({ brains: ["a@local"], machines: ["mac"], thinking: {} });
  });
  it("a computer with no brain there saves nothing", () => {
    expect(whereChange(agent(), { brains: [], machines: ["mach_1"] })).toBeUndefined();
  });
  it("Anywhere gets its list back", () => {
    expect(anywhereList(["a@local", "b@local"], ["c@mach_1"])).toEqual(["a@local", "b@local"]);
    expect(anywhereList(undefined, ["c@mach_1"])).toEqual(["c@mach_1"]);
    expect(anywhereList([], ["c@mach_1"])).toEqual(["c@mach_1"]);
  });
});

describe("an agent's skills", () => {
  const skills = [{ name: "post", agents: ["smm"] }, { name: "digest", agents: ["smm", "leo"] }, { name: "pdf", agents: [] }, { name: "audit", agents: ["leo"] }];
  it("are its own, the team's, or others'", () => {
    const g = skillGroups(skills, "smm");
    expect(g.own.map((s) => s.name)).toEqual(["digest", "post"]);
    expect(g.team.map((s) => s.name)).toEqual(["pdf"]);
    expect(g.others.map((s) => s.name)).toEqual(["audit"]);
  });
  it("taking away keeps the others; the only holder cannot be taken away, only give to the team", () => {
    expect(holdersWithout(skills[1], "smm")).toEqual(["leo"]);
    expect(holdersWithout(skills[0], "smm")).toBeUndefined();
    expect(holdersWith(skills[3], "smm")).toEqual(["leo", "smm"]);
    expect(holdersWith(skills[0], "smm")).toEqual(["smm"]);
  });
  it("knows when the agent's own patterns leave a skill out", () => {
    expect(leftOutByPatterns("digest", ["post-*"])).toBe(true);
    expect(leftOutByPatterns("digest", ["*"])).toBe(false);
    expect(leftOutByPatterns("digest", [])).toBe(false);
  });
});

describe("the fields' texts", () => {
  it("runs a day: a whole number from 0", () => {
    expect(parseRuns(" 30 ")).toBe(30);
    expect(parseRuns("0")).toBe(0);
    for (const bad of ["", "-1", "1.5", "many", "1e2"]) expect(parseRuns(bad)).toBeUndefined();
  });
  it("starters: trimmed, no empty lines, three at most", () => {
    expect(startersFrom(["  Find news ", "", "Check the site", "c", "d"])).toEqual(["Find news", "Check the site", "c"]);
  });
  it("all tools: no globs or a lone star", () => {
    expect(allTools([])).toBe(true);
    expect(allTools(["*"])).toBe(true);
    expect(allTools(["browser_*"])).toBe(false);
  });
  it("a tab from a request", () => {
    expect(agentTab("thinking")).toBe("thinking");
    expect(agentTab("nope")).toBe("profile");
    expect(agentTab(undefined)).toBe("profile");
  });
});
```

- [ ] **Step 2: Run them, see them fail.** `npx vitest run packages/web/src/lib/agent-settings.test.ts` → FAIL (module not found).
- [ ] **Step 3: Implement the module.** `whereChange`: the rule fires when the first brain changed (`sameBrain` from `@piomio/shared`) or `machines` differ; then every choice whose `brain` does not agree with `next.brains[0]` loses `brain`, `model` and `effort` and keeps its other keys; a choice left with no keys is removed; `thinking` is returned only if something was dropped. A pin agrees when `sameBrain(pin, first)`, or when the pin has no `@` and equals the first brain's kind (the part before `@`, and that part before `:`), as `brainsFor` in `packages/shared/src/thinking.ts` reads it.
- [ ] **Step 4: Run them, see them pass.** Same command → PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat: the rules of an agent's settings page"`

---

### Task 2: The hub: who holds a skill, by the person; an agent PUT that can clear the old model

**Files:**
- Modify: `packages/core/src/app.ts` (a method beside `saveAgent`), `packages/core/src/tools/hub-tools.ts` (`skill_assign` uses it), `packages/core/src/server/api.ts` (the route; the agent `PUT`), `packages/core/src/locales/{en,ru}.ts`, `packages/web/src/demo/hub/routes.ts`
- Test: `packages/core/test/agent-settings-api.test.ts`

**Interfaces:**
- Produces: `Hub.assignSkill(name: string, agents: string[], actor: string): void` (sets the holders, writes the `skill.assign` audit line as `actor`, emits `skills.updated`; the caller has checked the names).
- Produces: `PUT /api/skills/:name/agents`, body `{ agents: string[] }` → `{ name: string, agents: string[] }`. Unknown skill: `HttpError(404, "skills.notFound")`. `agents` not a list of strings: `HttpError(400, "skills.badAgents")`. An id that is no agent: `HttpError(400, "agent.notFound")`. Ids are trimmed, lower-cased and de-duplicated, as the tool does. `[]` gives the skill back to the whole team.
- Changes: `PUT /api/agents/:id`: a `model` that is `null` or blank clears the agent's model (`"model" in b` → trimmed string or `undefined`); a `thinking` in the body goes through `parseThinking` (`@piomio/shared`), so a malformed one saves as none.

- [ ] **Step 1: Write the failing tests.** Start a hub over HTTP the way `packages/core/test/agent-folders.test.ts` does (its `freePort`/setup/cookie/`x-csrf` block around lines 234–306; a `put` helper beside its `post`). With two agents `smm` and `leo` and one skill `post` on disk:

```ts
it("the person gives a skill to an agent and back to the team", async () => {
  expect(await (await put("/api/skills/post/agents", { agents: ["SMM ", "smm"] })).json()).toEqual({ name: "post", agents: ["smm"] });
  expect((await get("/api/skills")).find((s) => s.name === "post").agents).toEqual(["smm"]);
  expect((await (await put("/api/skills/post/agents", { agents: [] })).json()).agents).toEqual([]);
});
it("refuses a skill or an agent that is not there, and a list that is not one", async () => {
  expect((await put("/api/skills/nope/agents", { agents: [] })).status).toBe(404);
  expect((await put("/api/skills/post/agents", { agents: ["ghost"] })).status).toBe(400);
  expect((await put("/api/skills/post/agents", { agents: "smm" })).status).toBe(400);
  expect((await get("/api/skills")).find((s) => s.name === "post").agents).toEqual([]);
});
it("the agent PUT clears the old model and keeps only a well-formed thinking", async () => {
  await put("/api/agents/leo", { model: "opus" });
  expect((await (await put("/api/agents/leo", { model: null })).json()).model).toBeUndefined();
  const saved = await (await put("/api/agents/leo", { thinking: { chat: { preset: "deep", junk: 1 }, nope: { preset: "fast" } } })).json();
  expect(saved.thinking).toEqual({ chat: { preset: "deep" } });
});
```

- [ ] **Step 2: Run, see them fail.** `npx vitest run packages/core/test/agent-settings-api.test.ts` → FAIL (404 on the new route; `model` still "opus").
- [ ] **Step 3: Implement** `Hub.assignSkill`, call it from `skill_assign` (its texts and checks stay), add the route next to `GET /api/skills` with actor `"user"`, the two `PUT` normalisations, and the catalog keys `skills.notFound` ("No such skill" / «Нет такого скилла») and `skills.badAgents` ("Agents must be a list of agent ids" / «Агенты — это список id агентов»).
- [ ] **Step 4: The demo refuses it.** In `packages/web/src/demo/hub/routes.ts` add `r.route("PUT", "/api/skills/:name/agents", refuse)`, and `r.route("PUT", "/api/agents/:id", refuse)` if no such route is there.
- [ ] **Step 5: Run.** The new file, `packages/core/test/skill-holders.test.ts`, `packages/core/test/i18n.test.ts` and `packages/web/src/demo/hub/router.test.ts` → PASS.
- [ ] **Step 6: Commit.** `git commit -m "feat: the person sets who holds a skill; the agent PUT clears the old model"`

---

### Task 3: The page in the panel, the saving helper, Profile

**Files:**
- Create: `packages/web/src/state/agentSave.ts`, `packages/web/src/pages/agents/{AgentsPage,AgentSettings,SavedText,parts,ProfileTab}.tsx`
- Modify: `packages/web/src/state/panel.ts`, `packages/web/src/components/SettingsPanel.tsx`, `packages/web/src/pages/chat/AgentProfileCard.tsx`, `packages/web/src/i18n/{en,ru}.ts`
- Delete: `packages/web/src/pages/Agents.tsx`
- Test: `packages/web/src/pages/agents/AgentSettings.test.ts`, `packages/web/src/state/agentSave.test.ts`

**Interfaces:**
- Consumes: Task 1's `AgentTab`, `AGENT_TABS`, `agentTab`, `startersFrom`.
- Produces:

```ts
// state/agentSave.ts
export type AgentPatch = Partial<Pick<AgentDef, "name" | "description" | "avatar" | "starters" | "prompt" | "initiative" | "brains" | "machines" | "thinking" | "tools" | "skills" | "policyProfile" | "budget" | "codeKeep">> & { model?: null; codeMode?: "off" | "beside" | "first" };
/** Changes the agent in the `agents` store at once and sends the patch. On an error: a toast, the agents reloaded (the old value is back), false. */
export function saveAgent(id: string, patch: AgentPatch): Promise<boolean>;

// state/panel.ts
export interface PanelState { open: boolean; section: PanelSection | "home"; item?: string; /** The tab of an item that has tabs (an agent's page). */ tab?: string }
export function editAgent(agentId: string, tab?: AgentTab): void; // { open: true, section: "agents", item: agentId, tab }

// pages/agents/SavedText.tsx
/** A field that keeps the person's text while it is focused, saves it when left (if changed and `check` passes), puts the saved text back on Escape, and shows t("agentPage.saved") for 1.5 s after a save. Unmounting with a changed, valid text saves it. */
export function SavedInput(p: { value: string; onSave: (v: string) => Promise<boolean>; check?: (v: string) => MessageKey | undefined; label: string; hint?: string; placeholder?: string; maxLength?: number; mono?: boolean; type?: "text" | "number" }): ReactElement;
export function SavedTextarea(p: /* the same, plus */ { rows?: number }): ReactElement;

// pages/agents/AgentSettings.tsx
export function AgentSettings({ agentId, tab }: { agentId: string; tab?: string }): ReactElement;
/** The page without its stores, for tests: head, tabs, the tab's body as children. */
export function AgentSettingsView(p: { agent: AgentDef; tab: AgentTab; onTab: (t: AgentTab) => void; onAsk: () => void; onRestore?: () => void; children: ReactNode }): ReactElement;
```

- `PanelIntent`, `PanelState.intent`, `clearPanelIntent` and `openPanel`'s second parameter go away (the editor was their only user).
- `parts.tsx` exports what `Agents.tsx` exported and held privately: `AvatarPicker`, `InitiativeChoice`, `WhereItThinks`, `BrainsEditor`, `useComputers`, `computerOf`, `computerNames`, `withoutHost`, moved as they are.

- [ ] **Step 1: Write the failing test** `AgentSettings.test.ts` (style of `components/AgentFolders.test.ts`: `renderToStaticMarkup`, the stores mocked):

```ts
const leo = { id: "leo", name: "Leo", description: "Finds and checks facts", brains: [], initiative: 1, tools: ["*"], skills: [], policyProfile: "default", budget: { backgroundRunsPerDay: 30 }, prompt: "", source: "user" } as AgentDef;
const view = (over = {}) => renderToStaticMarkup(createElement(AgentSettingsView, { agent: leo, tab: "profile", onTab() {}, onAsk() {}, ...over }, "BODY"));

it("shows who it is, one way to the chat, and the five tabs in order with the open one marked", () => {
  const html = view();
  expect(html).toContain("Leo");
  expect(html).toContain("Finds and checks facts");
  expect(html.match(/Change in the chat/g)).toHaveLength(1);
  const at = ["Profile", "Character", "Thinking", "Abilities", "Access"].map((x) => html.indexOf(`>${x}<`));
  expect(at.every((i) => i > 0)).toBe(true);
  expect([...at].sort((a, b) => a - b)).toEqual(at);
  expect(html).toMatch(/aria-selected="true"[^>]*>Profile</);
  expect(html).toContain("BODY");
  expect(html).not.toContain("Save");
});
it("an archived agent's page says so and offers to bring it back", () => {
  const html = view({ agent: { ...leo, archived: true }, onRestore() {} });
  expect(html).toContain("This agent is in the archive");
  expect(html).toContain("Restore");
});
```

  (If `Segmented` marks the chosen option another way than `aria-selected`, assert on what it renders.)

  And `packages/web/src/state/agentSave.test.ts`, with `../lib/api`, `./toast` and `./app` mocked (`agents` a real store from `lib/store` holding `leo`, `refreshAgents` a spy that puts `leo` back):

```ts
it("shows the change at once and keeps it when the hub takes it", async () => {
  put.mockResolvedValue({});
  const done = saveAgent("leo", { initiative: 2 });
  expect(agents.get()![0].initiative).toBe(2);
  expect(await done).toBe(true);
  expect(put).toHaveBeenCalledWith("/api/agents/leo", { initiative: 2 });
});
it("a save the hub refuses puts the old value back, says why, and answers false", async () => {
  put.mockRejectedValue(new Error("Not in the demo"));
  expect(await saveAgent("leo", { name: "Leon" })).toBe(false);
  expect(refreshAgents).toHaveBeenCalled();
  expect(agents.get()![0].name).toBe("Leo");
  expect(toast).toHaveBeenCalledWith("Not in the demo", "error");
});
```

  And in `AgentSettings.test.ts`, with the `agents` store mocked to a loaded list without the agent: `renderToStaticMarkup(createElement(AgentSettings, { agentId: "ghost" }))` is `""` and does not throw.

- [ ] **Step 2: Run, see it fail.** `npx vitest run packages/web/src/pages/agents` → FAIL (module not found).
- [ ] **Step 3: Move the list and the parts.** `Agents.tsx` → `agents/AgentsPage.tsx` (the list, `useAgentMenu`, the skills badges) and `agents/parts.tsx`. `AgentsPage` reads the panel store and returns `<AgentSettings key={p.item} agentId={p.item} tab={p.tab} />` when `p.item` is set, as `pages/Plugins.tsx` does for a plugin; a card's "Edit" button and a click on the card call `editAgent(a.id)`. `AgentEditor` and its `Modal` are not carried over.
- [ ] **Step 4: `saveAgent`, `editAgent`, `SavedText`.** `saveAgent` is `AgentProfileCard`'s `save` made general; the card uses it now.
- [ ] **Step 5: `AgentSettings` and `ProfileTab`.** The shell: the head (the face 40 px, name, description, the "Change in the chat" button = `useAsk()(t("agentPage.ask"), agent.id)`), `Segmented` over `AGENT_TABS`, the tab kept in state (starting from `agentTab(tab)`); an agent missing from a loaded list calls `panelBack()`; the tabs of Tasks 4–6 are placeholders that render nothing until their tasks. `ProfileTab` per the spec's "Profile": name (`SavedInput`, `check` refuses an empty one with `agents.errorName`), `AvatarPicker preview={false}`, description, three starter inputs (`maxLength` 80) saved together through `startersFrom`, and the last quiet line (id in mono, `agents.source.*`, "Archive"/"Restore" and "Delete" through `useAgentMenu`).
- [ ] **Step 6: The panel.** `SettingsPanel` needs no new case (the Agents section renders `AgentsPage`); check Back goes page → list → home and that the body scrolls to the top on `p.item` change (it does, by its effect).
- [ ] **Step 7: Run.** `npx vitest run packages/web` and `npm run typecheck` → PASS; `grep -rn "pages/Agents\"\|from \"../Agents\"\|from \"./Agents\"" packages/web` → nothing.
- [ ] **Step 8: Commit.** `git commit -m "feat: an agent's settings are its page in the panel: Profile, saved at once"`

---

### Task 4: Character

**Files:**
- Create: `packages/web/src/pages/agents/CharacterTab.tsx`
- Modify: `packages/web/src/pages/agents/AgentSettings.tsx`, `packages/web/src/i18n/{en,ru}.ts`
- Test: `packages/web/src/pages/agents/AgentSettings.test.ts`

**Interfaces:**
- Consumes: `saveAgent`, `SavedTextarea`, `SavedInput`, `InitiativeChoice`, `parseRuns`, `openPanel("triggers")`.
- Produces: `CharacterTab({ agent }: { agent: AgentDef })`; `CharacterView(p: { agent: AgentDef; onSave: (patch: AgentPatch) => Promise<boolean>; onTriggers: () => void })` for the test.

- [ ] **Step 1: Failing tests** (render `CharacterView`):

```ts
it("an agent that only answers has no runs a day; one that works by itself has", () => {
  expect(character({ initiative: 0 })).not.toContain("Background runs per day");
  expect(character({ initiative: 1 })).toContain("Background runs per day");
});
it("has the prompt, the three initiative choices and a way to the triggers", () => {
  const html = character({ initiative: 2, prompt: "You are careful." });
  expect(html).toContain("You are careful.");
  expect(html.match(/role="radio"/g)).toHaveLength(3);
  expect(html).toContain("Triggers");
});
```

  (Use the English catalog's own text for `agents.runs`.)

- [ ] **Step 2: Run, fail.** → FAIL.
- [ ] **Step 3: Implement.** Prompt: `SavedTextarea rows={12}`. Runs: `SavedInput type="number"`, `check` returns `agents.errorRuns` when `parseRuns` is undefined, saves `{ budget: { ...agent.budget, backgroundRunsPerDay } }`. The triggers line is a row button with a chevron, as the panel's home rows look.
- [ ] **Step 4: Run, pass.** `npx vitest run packages/web/src/pages/agents` → PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat: the agent page's Character tab"`

---

### Task 5: Thinking

**Files:**
- Create: `packages/web/src/pages/chat/ThinkingRows.tsx`, `packages/web/src/pages/agents/ThinkingTab.tsx`
- Modify: `packages/web/src/pages/chat/ThinkingCard.tsx` (uses the rows), `packages/web/src/pages/agents/parts.tsx` (`WhereItThinks`), `packages/web/src/pages/agents/AgentSettings.tsx`, `packages/web/src/i18n/{en,ru}.ts`

**Interfaces:**
- Consumes: Task 1's `whereChange`, `anywhereList`; `saveAgent`; `useThinkingMenu` (`pages/chat/ThinkingMenu.tsx`: `option`, `chooseModel`, `chooseEffort`, `busy`); `refreshThinking` (`state/thinking.ts`).
- Produces: `ThinkingRows({ agentId }: { agentId: string })`: the per-kind rows of `ThinkingCard` (icon, name, what it comes to, "as in the chat" and the presets) with no frame or title of their own; `ThinkingCard` is its frame and title around them and looks as before. `ThinkingTab({ agent })`.

- [ ] **Step 1: Extract `ThinkingRows`** from `ThinkingCard` with no change in what the card renders. `npx vitest run packages/web` → PASS.
- [ ] **Step 2: `WhereItThinks` follows the three rules.** Its `onChange` stays `(v: WhereValue) => void`; inside: a ref remembers the "Anywhere" list (set from the agent's brains while `machines` is empty); "Anywhere" restores `anywhereList(remembered, value.brains)`; a computer with no brain there is not sent on: the chip shows as chosen for this visit only, with `agents.noBrainsThere` under it, until another choice.
- [ ] **Step 3: `ThinkingTab`.** "Where it thinks" (`Field group`, the hint by `machines`): on change `const patch = whereChange(agent, v)`; `patch && saveAgent(agent.id, patch).then(() => refreshThinking(agent.id))`. "How it thinks": `ThinkingRows`. "More exact": a line that opens two `Select`s for the chat (the model from `option.models`, the effort from that model's efforts), driven by `useThinkingMenu(agent)`; open from the start when the chat has an exact model or effort. The old model: when `agent.model` is set, the line `agentPage.oldModel` with a "Remove" button → `saveAgent(agent.id, { model: null })`.
- [ ] **Step 4: Make the "Anywhere" hint true.** Read `brainsFor` (`packages/shared/src/thinking.ts`): with the chat's "auto" preset the brains are tried quickest first, otherwise in the list's order. Reword `agents.whereAnyHint` in both catalogs to say that in one sentence each.
- [ ] **Step 5: Run.** `npx vitest run packages/web` and `npm run typecheck` → PASS.
- [ ] **Step 6: Commit.** `git commit -m "feat: the agent page's Thinking tab: where and how agree"`

---

### Task 6: Abilities and Access

**Files:**
- Create: `packages/web/src/pages/agents/AbilitiesTab.tsx`, `packages/web/src/pages/agents/AccessTab.tsx`
- Modify: `packages/web/src/pages/agents/AgentSettings.tsx`, `packages/web/src/i18n/{en,ru}.ts`
- Test: `packages/web/src/pages/agents/AgentSettings.test.ts`

**Interfaces:**
- Consumes: Task 1's `skillGroups`, `holdersWith`, `holdersWithout`, `leftOutByPatterns`, `allTools`; Task 2's `PUT /api/skills/:name/agents`; `saveAgent`; `AgentFolders` (`components/AgentFolders.tsx`); `agents` store for teammates' names.
- Produces: `AbilitiesTab({ agent })`, `AccessTab({ agent })`; for tests `SkillsBlock(p: { agent: Pick<AgentDef, "id" | "skills">; skills: SkillInfo[]; names: Record<string, string>; onHolders: (skill: string, agents: string[]) => void; onOpenSkills: () => void })` and `AccessView(p: { agent: AgentDef; onStrict: (on: boolean) => void; folders: ReactNode })`.

- [ ] **Step 1: Failing tests:**

```ts
const skills = [{ name: "post", agents: ["smm"] }, { name: "digest", agents: ["smm", "leo"] }, { name: "pdf", agents: [] }, { name: "audit", agents: ["leo"] }];
const block = (agent = { id: "smm", skills: ["*"] }) => renderToStaticMarkup(createElement(SkillsBlock, { agent, skills, names: { leo: "Leo", smm: "SMM" }, onHolders() {}, onOpenSkills() {} }));

it("lists its own skills: one it shares can be taken away, one only it has goes to the team instead", () => {
  const html = block();
  expect(html).toContain("digest");
  expect(html).toContain("also Leo");
  expect(html.match(/Take away/g)).toHaveLength(1);
  expect(html.match(/Give to the whole team/g)).toHaveLength(1);
  expect(html).toContain("1 skill of the whole team");
  expect(html).toContain("Give a skill");
  expect(html).not.toContain("pdf");
});
it("says when its own patterns leave a skill it holds out", () => {
  expect(block({ id: "smm", skills: ["post*"] })).toContain("left out by its skill patterns");
});
it("an agent with no skill of its own says so in a line", () => {
  expect(block({ id: "nobody", skills: [] })).toContain("No skills of its own yet");
});
it("strict mode is a switch; another profile is named and left alone", () => {
  expect(access({ policyProfile: "strict" })).toMatch(/aria-checked="true"/);
  expect(access({ policyProfile: "default" })).toMatch(/aria-checked="false"/);
  expect(access({ policyProfile: "kiosk" })).toContain("Policy profile: kiosk");
});
```

  (If `Toggle` marks its state another way than `aria-checked`, assert on what it renders.)

- [ ] **Step 2: Run, fail.** → FAIL.
- [ ] **Step 3: `AbilitiesTab`.** Skills: `GET /api/skills` (reloaded on the hub events `AgentsPage` already listens to: `skills.updated`, `plugins.updated`, `replica.synced` with `skill_agents`), `SkillsBlock`, `onHolders` → `api.put(`/api/skills/${encodeURIComponent(name)}/agents`, { agents })`, a toast on an error. "Give a skill" opens the `others` group as a list of buttons in place (no modal), each → `holdersWith`. Tools: `Segmented` "All tools" / "Only chosen"; "All" saves `{ tools: ["*"] }`; "Only chosen" shows `TagInput` and saves on each change (an empty list is not saved: the switch stays on "Only chosen" for this visit until a glob is added). Skill patterns: `TagInput` shown only when `agent.skills` is neither empty nor `["*"]`. Code mode: three choices in the look of `InitiativeChoice` (title `agents.codeMode.*`, text `agents.codeModeHint.*`), saving `{ codeMode }`, and at "first" the `codeKeep` `TagInput` (default `["browser_*", "memory_*"]`, saved as `{ codeMode: "first", codeKeep }`).
- [ ] **Step 4: `AccessTab`.** `AgentFolders agentId` under its present title and hint (`agentFolders.titleHint`; `agentFolders.formHint` is deleted), then the strict switch: on → `{ policyProfile: "strict" }`, off → `{ policyProfile: "default" }`.
- [ ] **Step 5: Run.** `npx vitest run packages/web` and `npm run typecheck` → PASS.
- [ ] **Step 6: Commit.** `git commit -m "feat: the agent page's Abilities and Access tabs"`

---

### Task 7: The panel-layout check, the guide

**Files:**
- Modify: `packages/web/e2e/panels.tsx`, `packages/web/e2e/all-panels.spec.ts`, `packages/web/e2e/README.md`, `docs/guide/en/agents.md`, `docs/guide/ru/agents.md`

- [ ] **Step 1: The fixture.** `?panel=agent`: `agents.set([fixtureAgent])` (id `"assistant"`, a name, a description) then `editAgent("assistant")`, rendered by the same `<SettingsPanel />` line as `settings`.
- [ ] **Step 2: The spec.** Add `"agent"` to `panels`; it is checked like `"settings"` in each of that file's lists (the surface is `aside`, the controls `:scope > .glass button`, closed by "Close panel"). Add after the controls loop, for this panel only: the five tab buttons are each inside the viewport horizontally or the tab row scrolls (`scrollWidth > clientWidth`), on both platforms.
- [ ] **Step 3: Run.** `npx playwright install chromium webkit && npx playwright test --config packages/web/e2e/playwright.config.ts` → all pass; look at `output/playwright/*-agent-mac.png` and `*-agent-phone.png`. Update the README's coverage line (56 checks, "an agent's page" in the list). Delete `output/playwright/` afterwards.
- [ ] **Step 4: The guide**, both languages, same commit. In `agents.md`: the sentence that lists what "Edit" opens (ru line 92: «**Изменить** открывает **Имя**, …; в **Дополнительно** — …») becomes the page: where it opens, the five tabs with what each holds, that everything saves at once, and "Change in the chat". The "where it thinks" paragraph (ru line 134) names the tab (**Интеллект** / **Thinking**) and adds the two things that are new for a reader: a computer with no brain there cannot be chosen, and choosing another brain there also changes what the chat thinks with. The skills bullet (ru line 183) adds the agent's **Умения** / **Abilities** tab as the second way. Follow `docs/guide/README.md`.
- [ ] **Step 5: Commit.** `git commit -m "test: an agent's page in the panel-layout check; docs: the agent's page"`

---

### Task 8: The whole thing in a real browser, then the PR

- [ ] **Step 1: The checks.** `npm run typecheck && npm test && npm run build` → all green.
- [ ] **Step 2: A throwaway hub.** Start the built hub with its data dir in a fresh folder under `tmpdir()` and free ports (never the installed hub's data), go through the first run, make a second agent in the chat.
- [ ] **Step 3: Walk the page** at 1440 px and at 390 px wide, in English and Russian:
  - open it from the Agents list, the chat header and the agent's menu; Back returns to the list;
  - Profile: rename and blur (the list and the chat header follow), Escape puts the text back, an empty name is refused in place, three starters appear in the agent's empty chat;
  - Character: initiative 0 hides runs a day; type a prompt, switch the tab without blurring, come back: it is saved;
  - Thinking: reorder brains (the rows follow); with an exact chat model set, put another brain first: the model is gone, the preset stays;
  - Abilities: give a skill and take it away (the Skills section and the agent's card badge follow); code mode "first" shows the kept tools;
  - Access: add and remove a folder; the strict switch survives a reload;
  - "Change in the chat" opens the agent's dialog with the request;
  - delete the agent from the chat while its page is open: the page goes back to the list.
- [ ] **Step 4: Clean up.** Stop the hub, delete its data dir and any build output made for the check.
- [ ] **Step 5: Tell the person what was checked and what was not, and ask before pushing.** The PR goes to protected `main` with green `typecheck`, `test`, `site` and `panel-layout`; merging it releases a patch by itself.

---

## New web strings

| Key | English | Russian |
|---|---|---|
| `agentPage.tab.profile` | Profile | Профиль |
| `agentPage.tab.character` | Character | Характер |
| `agentPage.tab.thinking` | Thinking | Интеллект |
| `agentPage.tab.abilities` | Abilities | Умения |
| `agentPage.tab.access` | Access | Доступ |
| `agentPage.askInChat` | Change in the chat | Изменить в чате |
| `agentPage.ask` | Show me your profile | Покажи свой профиль |
| `agentPage.saved` | Saved | Сохранено |
| `agentPage.archived` | This agent is in the archive | Этот агент в архиве |
| `agentPage.starters` | Starters | Кнопки-подсказки |
| `agentPage.startersHint` | Up to three short requests, shown as buttons in the agent's empty chat | До трёх коротких просьб — кнопками в пустом чате агента |
| `agentPage.triggers` | Triggers | Триггеры |
| `agentPage.triggersHint` | When the agent acts on its own | Когда агент действует сам |
| `agentPage.how` | How it thinks | Как думает |
| `agentPage.exact` | More exact | Точнее |
| `agentPage.oldModel` | Exact model for everything: {model} | Точная модель для всего: {model} |
| `agentPage.skillsEmpty` | No skills of its own yet | Своих скиллов пока нет |
| `agentPage.skillAlso` | also {agents} | ещё у: {agents} |
| `agentPage.skillLeftOut` | left out by its skill patterns | не проходит по маскам скиллов агента |
| `agentPage.takeAway` | Take away | Забрать |
| `agentPage.giveSkill` | Give a skill | Дать скилл |
| `agentPage.giveToTeam` | Give to the whole team | Отдать всей команде |
| `agentPage.teamSkills` | {count, plural, one {# skill} other {# skills}} of the whole team | {count, plural, one {# скилл} few {# скилла} many {# скиллов} other {# скилла}} всей команды |
| `agentPage.allSkills` | All skills | Все скиллы |
| `agentPage.toolsAll` | All tools | Все инструменты |
| `agentPage.toolsChosen` | Only chosen | Только выбранные |
| `agentPage.strict` | Strict mode | Строгий режим |
| `agentPage.strictHint` | Every change it makes on the computer asks you first | Перед каждым изменением на компьютере спрашивает вас |
| `agentPage.profileNamed` | Policy profile: {name} | Профиль политики: {name} |

Existing keys are reused where the thing is the same (`agents.name`, `agents.description`, `agents.prompt`, `agents.initiative*`, `agents.where*`, `agents.runs*`, `agents.tools*`, `agents.skills*`, `agents.codeMode*`, `agents.codeKeep*`, `agents.ownSkills`, `agentFolders.*`, `agentMenu.*`, `thinking.*`). Write the plural in the form the catalogs already use for plurals.
