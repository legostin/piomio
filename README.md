<p align="center">
  <a href="https://piomio.io"><img src="packages/web/public/favicon.svg" width="88" height="88" alt="Piomio"></a>
</p>

<h1 align="center">Piomio</h1>

<p align="center">
  <b>Hand work to AI agents and leave. They ask only when it’s your call.</b><br>
  A free, open-source orchestrator for Claude Code, Codex and Kimi Code.<br>
  It runs on your own Mac, PC or server, on the plans you already pay for.
</p>

<p align="center">
  <a href="https://piomio.io"><b>▶&nbsp;Live demo</b></a> &nbsp;·&nbsp;
  <a href="#install">Install</a> &nbsp;·&nbsp;
  <a href="#what-the-hub-holds-for-you">Why Piomio</a> &nbsp;·&nbsp;
  <a href="#show-it-once">Show it once</a> &nbsp;·&nbsp;
  <a href="#the-rest-of-your-day">Everyday</a> &nbsp;·&nbsp;
  <a href="#how-it-works">How it works</a> &nbsp;·&nbsp;
  <a href="https://piomio.io/en/docs/">Docs</a> &nbsp;·&nbsp;
  <a href="README.ru.md">Русский</a> &nbsp;·&nbsp;
  <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="https://github.com/legostin/piomio/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/legostin/piomio?style=flat-square&color=18181b&label=release"></a>
  <img alt="macOS, Windows, Linux, iPhone" src="https://img.shields.io/badge/macOS%20%C2%B7%20Windows%20%C2%B7%20Linux%20%C2%B7%20iPhone-18181b?style=flat-square">
  <img alt="English and Russian" src="https://img.shields.io/badge/EN%20%C2%B7%20RU-18181b?style=flat-square">
  <a href="LICENSE"><img alt="Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-18181b?style=flat-square"></a>
</p>

<p align="center">
  <a href="https://piomio.io"><img src="docs/readme/overnight-en.gif" width="880" alt="Six tasks sent in one message go through the shop project's workflow overnight; in the morning the ones that need a decision wait in the Inbox"></a>
</p>
<p align="center"><sub><b>Six tasks left for the night.</b> One message sends six fixes through the shop’s workflow, at most $4 each. Two are coded at a time and three merge by themselves.<br>In the morning the rest waits under “Waiting for you”: a pick to confirm, a budget to raise, a review to answer.<br>That’s the real app on a demo hub. <a href="https://piomio.io">piomio.io</a> plays every chapter in your browser.</sub></p>

## What Piomio is

Piomio is a hub you run yourself, with a small team of AI agents in it. Each agent has a name, a face, a job and a memory, and thinks with the official **Claude Code**, **Codex** or **Kimi Code** CLI, signed in with your own plan. When one plan hits its limit, the agent carries on with the next. You talk to the agents in a chat: quick things they answer on the spot, anything with steps becomes a task on the side, and the answer comes back as a reply to what you asked.

Point them at a repository and they work like a small engineering team: each task on its own branch, through the stages you set, with the checks run by the hub. Hand them your day and they sort the mail, keep the reminders, make pages and learn chores from you. Either way the work goes on without you, and whatever is yours to decide waits for you in one list.

Your chats, memory and secrets stay on your computers. Nothing is sent, pushed or bought without your yes: a tap on its card, or a rule you set in advance.

## What the hub holds for you

A model can say it’s done, spend more than you meant, or guess where it should have asked. So these are not left to the model: the hub holds them, and shows you each one.

| | |
|---|---|
| **The stages you set** | A project’s workflow is a pipeline: code, review, checks, your decision, then the pull request and the merge. Say it in one sentence (“Opus writes, Codex reviews, then `npm test`, then I look”) or start from a template. A failed check or review sends the work back to the coder with the reason. Each task works on its own branch, in its own git worktree, and a stage can run on another of your computers. |
| **“Done” is a command** | Say what done means when you ask: “done when the three trays are listed with their prices”. For each line a command can prove, the hub runs that command in the task’s worktree. The exit code is the proof, not the coder’s report. |
| **A question doesn’t stop the work** | A coder that needs your choice names the options and its own pick, then goes on with the pick. The same answer later costs nothing. A different one sends back only what depended on it. Nothing ships on a choice you haven’t seen. |
| **A budget the agent can’t raise** | Cap what each task may spend. The hub counts its turns and reviews in dollars at API prices, even when the brain runs on a plan. At 80% the task’s chat gets a line; at the cap the task stops at a safe point and asks you. |
| **One list of what waits for you** | Approvals, questions with buttons, tasks at “You decide” or at their budget: all in the Inbox under “Waiting for you”, the same on every device. A Mac notification has Allow, Deny and Reply, the iPhone gets a push, Telegram gets the buttons. |

<p align="center">
  <img src="docs/readme/review-en.gif" width="880" alt="A workflow described in one sentence: Opus writes the code, Codex reviews it, npm test runs, and the task stops at You decide with a review page">
</p>
<p align="center"><sub><b>Opus writes, Codex reviews.</b> A workflow described in one sentence. The review sends the discount codes back once, the second round and the tests pass,<br>and the task stops at “You decide” with the change, the test log and both reviews on one page. One tap, and the hub opens the pull request.</sub></p>

<table>
  <tr>
    <td width="50%"><img src="docs/readme/decide-en.jpg" alt="A project task waiting at You decide: one choice left by the coder, what was done, and the checks already passed"></td>
    <td width="50%"><img src="docs/readme/waiting-en.jpg" alt="The Inbox under Waiting for you: Ada asks whether a meeting can move, with answer buttons"></td>
  </tr>
  <tr>
    <td><sub><b>You decide.</b> Leo left one choice, prices with VAT or without, and went on with his pick. The tests ran before anyone opened the task.</sub></td>
    <td><sub><b>Waiting for you.</b> Whatever needs you comes up in the corner of any chat and stays in the Inbox until you answer.</sub></td>
  </tr>
</table>

## Show it once

Some chores live on sites with no API. Do it once in the agents’ browser and talk as you go. The agent takes it from there.

<p align="center">
  <img src="docs/readme/teach-en.gif" width="880" alt="Alex adds a DMARC record in a registrar's panel while Bit watches; Bit saves the skill with one pre-approved click, does the other 13 domains and asks about the one that already had a record">
</p>
<p align="center"><sub><b>Shown once, done thirteen more times.</b> The registrar has no API and the bakery has 14 domains. Alex adds one DNS record and says out loud what matters.<br>Bit retells it, asks which button may be pressed without asking (Save, TXT records only), does the other 13 and stops at the one that already had a record of its own.</sub></p>

<p align="center">
  <img src="docs/readme/script-en.gif" width="880" alt="Bit writes the steps down as a script and runs it every Monday; after the panel's redesign the script stops at a renamed button, and Bit finishes by hand and fixes the script">
</p>
<p align="center"><sub><b>Then a script that fixes itself.</b> The steps were the same every time, so Bit writes them down as a script: one action per run instead of a model step per click.<br>On Monday the panel has been redesigned and the script stops at a renamed button. Bit finishes by hand, fixes the script and keeps the old version.</sub></p>

- **Understanding, not a replay.** A skill finds buttons by their names, checks what you pointed at and asks when a page looks different.
- **Your limits.** Only the clicks you allowed run without a card, and only within the amount you set.
- **Cheap to repeat.** Steps that never change become a script, so a run is faster and takes far less of your plan’s limits. When a site changes, the agent fixes the script and tells you in a line what changed.

## The rest of your day

The same agents run your errands, in the same chat.

| | |
|---|---|
| ☀️&nbsp;**The morning brief comes on its own** | Today’s meetings, the emails worth opening, the weather and the dentist you keep forgetting. Then it offers to remind you to leave for lunch. |
| 📬&nbsp;**47 emails, sorted while you watch** | “Go through my mail.” Three turn out to matter: a reply gets drafted, the invoice becomes a task, the newsletters go to the archive. |
| ✉️&nbsp;**It asks before anything goes out** | Emails, bookings, pushes and payments wait for one tap on a card. “Always allow this” adds a rule for that one address and nothing else. |
| 🛡️&nbsp;**The email that asked too much** | A phishing email tells the agent to forward your invoices. After an agent has read outside mail, a send to a new address stops at a warning card. Keys go into a vault the model never sees. |
| 🔌&nbsp;**A service in one sentence** | “Connect my Notion.” A card shows up in the chat and you sign in once. Notion, Linear and anything with an MCP server connect directly; Gmail, Google Calendar, Slack, GitHub and many more come through Composio, an outside service whose cloud sees that data. |
| 👥&nbsp;**Three requests, one message** | The assistant splits them up: a teammate compares laptops while the reminder gets set and the trains are found. Each answer comes back as a reply to its request. |
| 🎯&nbsp;**Goals it works on by itself** | “A shortlist of three flats under $900 near the office.” The agent decides what to do next and comes back when it said it would, within the autonomy and the daily budget you give it. |
| ⚡&nbsp;**Triggers that don’t wake a model for nothing** | Webhooks, schedules and watched pages go through a short script first: a green CI run is dropped, a red one on main starts a fix through the project’s workflow. |
| 🖥️&nbsp;**Your Mac’s own apps** | Agents can work in Notes, Numbers, Finder or Mail in the background, in the app’s own window, while your mouse and keyboard stay yours. |
| 🗺️&nbsp;**A page instead of a wall of text** | “Make a page for Saturday’s walk.” You get an interactive page in the chat with the route, places with prices, the weather and photos. |
| 📰&nbsp;**Your own news channel** | “Every morning, collect news about AI and electric cars.” An agent edits the channel and posts the gist, the numbers and a picture. |

<p align="center">
  <img src="docs/readme/inbox-en.gif" width="880" alt="Ada goes through 47 emails, drafts a reply to Anna and sends it after one tap on Always allow this">
</p>
<p align="center"><sub><b>Mail, then one tap.</b> Ada reads 47 emails, and a line under her reply shows which one she’s on. She drafts the reply to Anna and waits:<br>“Always allow this” sends it and adds a rule for that one address. Email to anyone else still needs a yes.</sub></p>

<table>
  <tr>
    <td width="50%"><img src="docs/readme/limits-en.jpg" alt="Bit pushes a fix after an approval and carries on with Codex when the Claude Code plan hits its limit"></td>
    <td width="50%"><img src="docs/readme/trigger-en.jpg" alt="A GitHub webhook trigger set up in the chat: the secret goes to the vault and a script decides what wakes the agent"></td>
  </tr>
  <tr>
    <td><sub><b>Out of Claude Code, on to Codex.</b> Bit fixes a failing test on the MacBook. When the Claude plan hits its limit, he carries on with Codex on the same laptop.</sub></td>
    <td><sub><b>A webhook whose script decides.</b> GitHub’s signing secret goes straight to the vault. Green runs are dropped with no model; a red run on main starts a fix.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/readme/page-en.jpg" alt="An interactive page an agent made for a Saturday walk in Lisbon: route, budget, weather and photos"></td>
    <td><img src="docs/readme/channel-en.jpg" alt="The AI and electric cars channel: short posts with the gist, the numbers and a picture"></td>
  </tr>
  <tr>
    <td><sub><b>A page for Saturday’s walk.</b> The route stop by stop, places with prices, the forecast and photos, opened right from the chat.</sub></td>
    <td><sub><b>Your own news channel.</b> Leo edits it: every morning a few short posts with the gist, the numbers and a picture.</sub></td>
  </tr>
</table>

## Wherever you are

The same chats, cards and approvals are in the desktop app for macOS and Windows, in any browser, in Telegram and in the iPhone app. One private link reaches your hub from anywhere, and there are no ports to open.

The **iPhone app** is in beta on [TestFlight](https://testflight.apple.com/join/g4hCfeXA): the team, every chat with its cards, tasks, the Inbox and approvals, and a push for each new approval or question. It pairs with your hub through a QR code; Face ID for approvals is a switch, if you want it.

## Install

**On your Mac or Windows PC.** About two minutes, nothing else to install.

1. Download Piomio from the [latest release](https://github.com/legostin/piomio/releases/latest): `piomio-<version>.dmg` for macOS 13.5 or later on Apple silicon, `piomio-setup-<version>-x64.exe` for Windows 10 and 11.
2. Open it, choose **A new Piomio on this computer** and pick a password.
3. In the chat, press **Sign in** on Claude Code, Codex or Kimi Code (your subscription).

From there the assistant walks you through the rest in the chat, one thing at a time: Telegram, a backup brain, other computers, and getting to know you.

**On a server.** One command on Linux (x64 or arm64), as root:

```bash
curl -fsSL https://piomio.io/install.sh | sh
```

It makes a user `piomio` for the hub and its agents and prints the setup code, then Tailscale’s sign-in page and, once you have signed in with a free account, the hub’s permanent link, which opens on any phone or computer (an `ssh -L` tunnel works too). Sign in to Claude Code, Codex or Kimi Code as that user, and the agents use it as it is: nothing to copy. The server can also be a computer of the hub on your Mac instead: the card that connects a computer shows its command. Step by step: [the server guide](https://piomio.io/en/server/), and [On a Linux server](https://piomio.io/en/docs/server/) in the docs.

**With your AI.** Already use Claude Code, Codex or Kimi Code? Paste this into it on the computer or server where Piomio should run:

```text
Install Piomio on this computer and set it up for me. Follow https://piomio.io/setup.md step by step. You will need the internet: if a download fails, ask me for permission instead of stopping. Ask me whenever a decision is mine, and never ask me for passwords or keys. At the end, tell me how to open the chat.
```

It works out what the computer is, installs Piomio and asks you only what is yours to decide ([what it will do](https://piomio.io/setup.md)). On a Mac or PC, Piomio then works with that same Claude Code, Codex or Kimi Code: no second sign-in. Codex says it can’t ask before downloading? Choose “Ask for approval” in its `/permissions`.

**On your iPhone.** The app is in beta on [TestFlight](https://testflight.apple.com/join/g4hCfeXA) (iOS 26 or later). It pairs with your hub through a QR code.

**On more computers.** Each one joins with a one-time code. The agents can then use its files, its own Claude Code or Codex (signed in there with your own account), and its commands if you allow them. A computer can also hold a copy of the hub, so it keeps working while the other one sleeps. See [Your computers](https://piomio.io/en/docs/machines/).

## How to work with it

- **Just talk.** Write to an agent the way you’d write to a person. Several things at once is fine, even while it’s busy. Quick things get answered right away; anything with steps becomes a task on the side.
- **Hand off a project.** Add a repository, say how its tasks should go, and send work: one task or six. Each gets its own branch and goes through the workflow by itself; you come back to what waits for you.
- **Tap instead of typing.** Agents often ask with buttons under their messages. Cards in the chat connect services, take keys and show what an agent is about to do.
- **Say yes once.** Anything an agent sends out (an email, a booking, a push, a payment) waits for your tap. “Always allow this” makes a narrow rule for one recipient or one site, up to an amount.
- **Let it run by itself.** Reminders, schedules, webhooks, watched pages, goals and news channels work in the background. Each one decides whether to stay quiet, add to the digest, notify you or ask.
- **Teach it.** Show it a browser task once. It keeps that as a skill, writes a script for the steps that never change, and does it when asked or on a schedule.

## How it works

```mermaid
flowchart LR
  you(["You"]) --- apps["Desktop app · Web · iPhone · Telegram"]
  apps --- hub["Piomio hub<br/>on your computer or server"]
  hub --- brains["Brains<br/>Claude Code · Codex · Kimi Code"]
  hub --- team["Your agents<br/>a name, a face, a job"]
  hub --- projects["Projects and workflows<br/>branches · checks · reviews · PRs"]
  hub --- tools["Plugins and MCP<br/>browser · mail · calendar · pages · channels"]
  hub --- machines["Your other computers"]
  hub --- guard["Vault · approvals · budgets<br/>sandbox · egress filter · audit"]
```

- **The hub** is one Node.js process (the desktop app brings its own Node). It holds the chats, agents, memory, tasks, projects, plugins, the vault and the security console.
- **Brains** are what agents think with: the official Claude Code, Codex and Kimi Code CLIs, signed in with your own plan, and plain API keys on a hub that allows them. Piomio hands the CLI its one-time sign-in code and never takes or stores its tokens.
- **Agents** are markdown files with a name, a face, a prompt, and the brains and tools they may use. You make new ones in the chat.
- **Projects** are your git repositories, on this computer or another Mac or Linux one. A workflow is the pipeline of stages (code, review, scripts, your decision, ship) the hub takes every task through.
- **Everything else is a plugin,** the interface included: the browser, memory, Telegram, integrations. See [docs/plugins.md](docs/plugins.md).

## Security, in short

- **Secrets stay in a vault.** Models only ever see `vault://` references, and secret values are stripped from anything headed to a model, a channel or a log.
- **Actions that reach outside need your yes.** A separate console holds the approvals, the vault and the audit log. After an agent has read outside content (mail, the web, a webhook), a new recipient needs your yes again.
- **Sandbox.** Brains and plugins reach the web through an egress filter with allowlists. On a Mac, the CLI brains’ own commands stay inside the agent’s folder (a macOS sandbox) and ask you for the rest; on a server, everything runs as a user without sudo.
- **Audit.** Every tool call, decision and vault access goes into a hash-chained log you can verify.

## Docs

Everything in detail, for the version you run, is on the site: **[piomio.io/en/docs](https://piomio.io/en/docs/)**. The pages are Markdown in [docs/guide](docs/guide), next to the code they describe, and change with it. Worked examples, step by step, are on [piomio.io/en/flows](https://piomio.io/en/flows/).

<a id="reference"></a><a id="on-a-server"></a><a id="server-hub"></a><a id="server-computer"></a><a id="server-address"></a><a id="languages"></a><a id="other-computers"></a><a id="phone"></a><a id="access-from-anywhere"></a><a id="your-own-proxy"></a><a id="environment-variables"></a><a id="meet-the-team"></a><a id="a-day-with-the-team"></a>

| | |
|---|---|
| **Getting started** | [Overview](https://piomio.io/en/docs/) · [Install on a Mac or PC](https://piomio.io/en/docs/install/) · [On a Linux server](https://piomio.io/en/docs/server/) · [First run](https://piomio.io/en/docs/first-run/) |
| **Handing off work** | [Projects](https://piomio.io/en/docs/projects/) · [Workflows](https://piomio.io/en/docs/workflows/) · [Goals](https://piomio.io/en/docs/goals/) · [What each task spends](https://piomio.io/en/docs/spend/) · [Kanban](https://piomio.io/en/docs/kanban/) |
| **Working with the team** | [The chat](https://piomio.io/en/docs/chat/) · [Agents and the team](https://piomio.io/en/docs/agents/) · [Tasks, schedules, Inbox](https://piomio.io/en/docs/tasks/) · [Channels](https://piomio.io/en/docs/channels/) · [Pages](https://piomio.io/en/docs/pages/) · [Data streams](https://piomio.io/en/docs/streams/) · [Browser and teach mode](https://piomio.io/en/docs/browser/) · [Computer use](https://piomio.io/en/docs/computer/) |
| **Brains and computers** | [Brains and sign-in](https://piomio.io/en/docs/brains/) · [Your computers](https://piomio.io/en/docs/machines/) · [The iPhone app](https://piomio.io/en/docs/phone/) · [Telegram](https://piomio.io/en/docs/telegram/) · [Your Telegram account](https://piomio.io/en/docs/telegram-account/) · [Access from anywhere](https://piomio.io/en/docs/anywhere/) · [Updates](https://piomio.io/en/docs/updates/) |
| **Safety** | [Approvals and auto mode](https://piomio.io/en/docs/approvals/) · [Security model](https://piomio.io/en/docs/security/) |
| **Reference** | [Plugins and integrations](https://piomio.io/en/docs/plugins/) · [Settings](https://piomio.io/en/docs/settings/) · [Troubleshooting](https://piomio.io/en/docs/troubleshooting/) |

<a id="desktop-app"></a>
<details>
<summary><b>Development and building the desktop app</b></summary>

```bash
npm install
npm run build        # web UI, console, UI plugins, node daemon bundle
npm run build:tailnet  # the hub's Tailscale node (Go; --all for every platform)
npm run dev          # hub on :8080 / :8081, egress proxy on :8089 (data in .data/)
npm test             # unit and integration tests
npm run typecheck
```

You need Node.js 24.5+ (TypeScript runs without a build step). Without Google Chrome the browser plugin downloads Playwright's Chromium by itself the first time it starts without one (a one-time download into Playwright's cache, or `PLAYWRIGHT_BROWSERS_PATH`); browser calls made meanwhile wait for it. Set `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` to turn that off and install it yourself with `npx playwright install chromium`. The project layout and conventions are described in [CLAUDE.md](CLAUDE.md), the design in [docs/superpowers/specs](docs/superpowers/specs/2026-10-26-piomio-design.md) (in Russian). Core messages live in `packages/core/src/locales/{en,ru}.ts`, plugin messages in `.piomio-plugin/locales/{en,ru}.json`; `npm test` checks that every translation matches English.

#### Desktop app

```bash
npm run package:desktop   # on Windows: dist/desktop/piomio-setup-<version>-x64.exe
                          # on macOS:   dist/desktop/piomio-<version>.dmg and .pkg
```

The app lives in `packages/desktop` (Tauri 2: Rust in `src-tauri`, its setup screens in `ui`). The build compiles the UIs, stages the hub with its production `node_modules` and the official Node 24 build, checked against the release's SHA-256 (`packaging/desktop/stage.mjs`; `NODE_VERSION` picks another release), and bundles it into the app. It needs Rust from [rustup](https://rustup.rs); on macOS also the Intel target for the universal build (`rustup target add x86_64-apple-darwin`) and Xcode's command line tools. App and installer texts live in `packaging/desktop/locales/{en,ru}.json`.

Silent installs: `piomio-setup-<version>-x64.exe /S` (add `/NOSTART` to leave it stopped) on Windows; `sudo installer -pkg piomio-<version>.pkg -target /` on macOS (over SSH or MDM), and `sudo /Applications/Piomio.app/Contents/Resources/uninstall.sh <uid> <home> [--delete-data]` removes it again. `Piomio --mode hub --background` makes the first-run choice without a window, `Piomio --quit` stops the running app. `.github/workflows/desktop.yml` builds both on clean runners and checks that they install, start the hub, quit and uninstall.

To try a build next to an installed Piomio, add `-- --test`: it makes **Piomio Test** (`piomio-test-<version>.dmg`, `piomio-test-setup-<version>-x64.exe`) with its own data, pairing with a hub, start-at-login entry and ports right after the app's (41790, console 41791, egress proxy 41799). Its window titles, tray menu and setup screens say it is a test build.

To run the app from source without touching an installed Piomio: stage once (`node packaging/desktop/stage.mjs --skip-build`), then `PIOMIO_APP_ROOT=$PWD/dist/desktop/stage-darwin/app PIOMIO_DATA_DIR=/tmp/owl-data npm run tauri -w @piomio/desktop -- dev` with `{"port":18080}` in `/tmp/owl-data/desktop.json`. With `PIOMIO_DATA_DIR` set the app writes no start-at-login entries.

</details>

## License

[Apache-2.0](LICENSE)

Piomio is an independent open-source project, not affiliated with or endorsed by Anthropic, OpenAI or Moonshot AI. Claude and Claude Code are trademarks of Anthropic; ChatGPT and Codex are trademarks of OpenAI; Kimi is a trademark of Moonshot AI. Piomio runs their official CLIs, which you sign in to with your own account, and each use stays under that provider's terms.
