# An agent's settings: one page with tabs

The person, 2026-12-03: "давай переработаем настройки агентов. они должны быть четкими, понятными, структурированными,
разделенными на вкладки". Asked how far to go, they chose "one place for everything about the agent" over "only sort
the present form into tabs", and the agent's own page in the settings panel over a tabbed modal or a full-window screen,
with everything saved at once and no common Save button.

## What the code does today

- An agent's settings are one wide modal, `AgentEditor` in `packages/web/src/pages/Agents.tsx` (606 lines: the list, the
  editor and its parts). It opens from the Agents section of the settings panel (`editAgent(id)` in `state/panel.ts` →
  `openPanel("agents", { kind: "agent.edit", agentId })`), from the chat header, the chat menu and the agent's menu.
- The modal shows, one under another: name, look, description, prompt, initiative, "where it thinks", folders; then a
  folded "More" block: id, model, policy profile, tool globs, skill globs, background runs a day, code mode.
- Saving is mixed. Folders save at once (`POST /api/agents/:id/folders…`); everything else waits for the modal's Save
  (`PUT /api/agents/:id`, which takes a partial `AgentDef` and patches it: `AgentProfileCard` already sends one field).
- Parts of an agent's settings live elsewhere and nowhere in the form:
  - how it thinks per kind of work (chat, task, feed, schedule): the chat header's `ThinkingMenu` (chat only) and the
    `ThinkingCard` in the chat (`GET/PUT /api/agents/:id/thinking[/:kind]`, `ThinkingView`);
  - the skills it holds as its own (`skill_agents` table, `SkillHolders`): set only by the `hub_skill_assign` tool,
    shown as badges on the agent's card and on the Skills page; there is no REST route to change them;
  - its starters (the three buttons of its empty dialog): `PUT /api/agents/:id` takes `starters`, no form sends them.
- The `model` field is from before thinking presets ("used when no choice names one"); the form still shows it as a
  free text input.
- The panel already has "an item of a section on its own page": `PanelState.item`, `openPanelItem(section, item)`,
  `panelBack()` (item → section → home). The Plugins catalog uses it for a plugin's page.
- The phone app (iOS) has no agent form: agents are changed in the chat there.

## Intent

One clear place for everything about one agent, sorted so that a person finds a setting by what it is about, and where
a change is simply made: no "did I press Save", no "where was that".

## Goals

- An agent's settings are a page of the settings panel: Agents → the agent → its page, Back returns to the list. It
  stands beside the chat on wide windows and covers the screen on narrow ones, like every panel section.
- Five tabs, each about one thing, each short enough to read at a glance.
- Everything saves at once; there is no Save button and no modal.
- What was scattered comes onto the page: thinking per kind of work, the agent's own skills, its starters.
- The chat stays the first way: the page has a button that opens the agent's chat with a request, and nothing on the
  page is something the chat cannot do.

## Non-goals

- The agents list keeps its cards and badges; only what a card opens changes.
- The chat cards (`AgentProfileCard`, `ThinkingCard`) and the header's `ThinkingMenu` stay and keep working; they share
  parts with the page.
- The iOS app: no native screen is added.
- New settings. No field is added to `AgentDef`; `budget.tokensPerDay` stays out (nothing enforces it).
- Triggers stay in their own section; the page only links there.
- Chat parity for the old technical fields. `tools`, `skills` (the globs), `policyProfile` and
  `budget.backgroundRunsPerDay` can be changed only in the form today (`hub_agent_save` does not take them). The page
  keeps them and this change does not add them to the tool: widening an agent's tools or policy from the chat is a
  security decision of its own. Reported to the person as a found gap.

## Anti-goals

- A page that is a long form cut into five pieces: a tab that needs scrolling past things nobody changes has failed.
- A change lost or half-saved because the person left a field, switched a tab or went Back.
- A second source of truth: the page, the chat cards and the header menu must show the same state after any of them
  changes it.

## Constraints

- Interface law (CLAUDE.md): chat first, a form only as a second way, full minimalism.
- i18n: every string in `packages/web/src/i18n/{en,ru}.ts`, English the source; parity is tested.
- The `panel-layout` check (`packages/web/e2e`): the panel's header controls must stay inside the safe areas on the
  Mac window and the phone. The agent's page lives under the same panel header.
- The demo (`packages/web/src/demo/hub/routes.ts`) refuses writes with a 409: the page must show that as an error and
  put the old value back, as the chat cards do.
- Docs: `docs/guide/{en,ru}/agents.md` describes the form ("**Изменить** открывает …"); it changes in the same commit.

## Approaches

1. **Tabs inside the present modal.** The least work. The modal covers the chat, and its common Save sits badly with
   what saves at once (folders, thinking, skills).
2. **The agent's page in the settings panel** (chosen). The panel already works this way for plugins; the chat stays
   in view on wide windows; "ask in the chat" sits right above the tabs.
3. **A full-window screen with tabs on the left.** The most room, but it hides the chat and is a kind of screen the app
   does not have.

The person chose 2, with saving at once.

## The page

```
←  Agents                                        ✕      the panel's own header
(●) Leo                          [Ask in the chat]
    Finds and checks facts
[Profile][Character][Thinking][Abilities][Access]
──────────────────────────────────────────────────
… the tab …
```

- Head: the face (40 px), the name, the description in one muted line (two at most), and one button, "Change in the
  chat": it opens this agent's dialog with a short request in the person's words (as `triggers.ask.change` does through
  `useAsk`). The request asks the agent to show its profile, so its profile card appears.
- Tabs: the existing `Segmented` (it scrolls sideways when the row does not fit). The tab is kept while the page is
  open and resets to Profile for another agent. `editAgent(id, tab?)` may name a tab to open.
- An archived agent's page says so at the top, with "Restore".
- An agent that is gone (deleted while the page is open): the page returns to the list.

### Profile: who it is

- Name.
- Look: the colour and shape pickers (`AvatarPicker`, without its big preview: the head shows the face).
- Description, with the present hint (teammates see it when they hand work over).
- Starters: up to three one-line requests (80 characters each) for the agent's empty dialog; an empty line is no
  starter. Saved together as a list; the server refuses a list that does not fit (`agent.badStarters`).
- A quiet last line: the id in mono, "built-in" or "yours", and the two actions the agent's menu has: "Archive"
  (or "Restore") and "Delete", through the same `useAgentMenu` flow (the default agent's successor first, then a
  confirmation).

### Character: how it behaves

- Prompt: the big text, with the present hint.
- Initiative: the three choices (`InitiativeChoice`).
- Background runs a day: shown only when initiative is above 0 (an agent that only answers never runs by itself).
- A link line, "Triggers", that opens the Triggers section.

### Thinking: where and how it thinks

- Where it thinks: `WhereItThinks` (anywhere with an ordered list of brains, or a computer and a brain on it), with
  the three rules below.
- How it thinks: one row per kind of work (chat, tasks, channels, schedule): what it thinks with now and the presets
  (auto, fast, balanced, deep); the kinds other than chat also have "as in the chat". This is the body of
  `ThinkingCard`, shared with it.
- Exact model and effort for the chat: what the header's `ThinkingMenu` offers, behind a "More exact" line that opens
  only when wanted.
- The old `model` field: no input. When an agent still has one, the tab shows it as a line ("Exact model for
  everything: opus") with "Remove".

"Where" and "how" stand side by side here, so they must agree (the writer's calls, not the person's words):

1. **The brain chosen in "where" is the brain the rows show.** A kind of work may carry a brain of its own
   (`thinking.<kind>.brain`, set by the header's menu and by an exact model or effort; `brainsFor` in
   `shared/src/thinking.ts` puts it ahead of the list). When a change in "where" gives the list another first brain, or
   binds the agent to a computer or to another brain there, the choices whose own brain is now a different one lose
   that brain and the exact model and effort that held only on it; their preset stays. It goes in the same save
   (`PUT /api/agents/:id` takes `brains`, `machines` and the whole `thinking` together). Moving the brains below the
   first one touches nothing. This is what the header's menu already means by choosing a brain (it moves it to the
   front); the page says the same from the other side.
2. **No binding to a computer with no brain there.** A tap on such a computer saves nothing: the tab says there is no
   brain there yet and keeps what was. `hub_agent_save` refuses the same thing, and the page must not do what the chat
   cannot.
3. **"Anywhere" gets its list back.** Binding to a computer replaces the ordered list with one brain. The page
   remembers the list it had while it is open, and going back to "Anywhere" restores it.

The hint under "Anywhere" must say what happens: check it against `brainsFor` (at the "auto" preset the order is by
the brains' speed, not the list's) and word it truly.

### Abilities: what it can do

- Its own skills: the skills only it (or it and named teammates) holds, each with "Take away"; then "Give a skill",
  which lists the skills other agents hold and it does not. Skills of the whole team are a single quiet line with their
  count and a link to the Skills section. A skill it is the only holder of has "Give to the whole team" instead of
  "Take away" (taking the last holder away would give it to everyone anyway: the action is named for what it does).
- Tools: "All tools" or "Only chosen": the second shows the glob list (`TagInput`) with its hint.
- Skill patterns (the `skills` globs): shown only when they are not `*` or empty, as a glob list; otherwise nothing.
- Code mode: the three choices with a line each (off, beside, first); at "first", the kept tools (`codeKeep`).

### Access: what it may touch

- Folders: `AgentFolders` as it is (two lists: reads; reads and writes).
- Strict mode: a switch for `policyProfile` "strict" ↔ "default" with one line on what strict does (every change it
  makes on the computer asks first). A profile that is neither is shown as its name, unchanged, with the switch off.

## Saving

- One helper saves a patch: it changes the agent in the `agents` store at once, sends `PUT /api/agents/:id` with only
  the changed fields, and on an error shows it (a toast) and reloads the agents so the old value comes back.
- A choice (initiative, look, where it thinks, a switch, code mode, a glob list) saves when it is made.
- A text (name, description, prompt, starters, runs a day) saves when the field is left, if it changed. While it is
  focused: Escape puts back what was there. After a save the field shows a small "Saved" mark for a moment.
- A text that cannot be saved (an empty name, runs that are not a whole number ≥ 0) is not sent: the field shows why
  and keeps the person's text until they fix it or press Escape.
- Leaving the page (Back, close, another tab, another agent) with a changed text field saves it first, the same way.
- The page follows the store: a change made elsewhere (the chat card, an agent, another device: `agents.updated`)
  shows at once, except in a field the person is typing in.
- Folders, thinking and skills keep their own routes and their own at-once saving.

## The hub

- One new route: `PUT /api/skills/:name/agents` with `{ agents: string[] }`, the person's own way to do what
  `hub_skill_assign` does: the same checks (the skill and every agent exist), the same effect (`holders.set`, the
  `skills.updated` event), the audit line as the user. Errors through `HttpError` keys in core's catalogs.
- Nothing else changes in the hub; `packages/shared` contracts stay as they are.
- The demo's router gets the new route as a refusal, like its other writes.

## What is left to the builder

- How the 606-line `Agents.tsx` is split (a folder for the agents section: the list, the page, one file per tab, the
  shared parts `AvatarPicker`, `InitiativeChoice`, `WhereItThinks`), and how `ThinkingCard` and the page share the
  thinking rows.
- The panel wiring: `editAgent` through `PanelState.item` instead of the one-off `intent`, and the panel's title while
  an agent's page is open.
- The exact wording of the new strings in English and Russian, in the tone of the catalogs.
- The look of the "Saved" mark and of the quiet last line of Profile.
- Tests: the saving helper, the three "where it thinks" rules and the skill-holder arithmetic as plain logic tests beside the code (the web package tests
  logic, not components); the new route in core's tests; an agent's page added to the `panel-layout` fixtures.
- A check in a real browser against a throwaway hub before the PR: each tab, a save of each kind, the narrow window.
