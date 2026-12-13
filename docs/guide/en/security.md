---
title: Security model
nav: Security model
description: How Piomio guards your secrets and your computers: the chat and the security console, the vault, signing in, the sandbox in each kind of install, the network filter, other computers and phones, the audit log, and what leaves your computers.
---

Piomio holds your conversations, your keys and your agents' work on your own computer or server. This page shows the walls between its parts, what each kind of install adds, and where the limits are. What agents may do without asking you is on [Approvals and auto mode](approvals.md).

## The chat and the security console

The hub serves two separate sites:

- **the chat**: the web UI, plugins' pages and the API the apps use;
- **the security console**: approvals, the vault, rules, the audit log, the password and passkeys.

The console has its own sign-in cookie and a strict Content Security Policy: only its own scripts run there, and `frame-ancestors 'none'` keeps any page from framing it. Once you're signed in, every request must come from the console's own address and carry its CSRF token. No plugin code ever runs in it, so a plugin's page in the chat can't read or press anything there. You sign in to it separately, and its session ends after 30 minutes without activity. Open it from **Settings** → **Security console**. The link for [access from anywhere](anywhere.md) doesn't serve it.

The ports:

| Install | Chat | Console | Phones | Egress proxy |
|---|---|---|---|---|
| Desktop app | 41780 | 41781 | 41782 | 41789 |
| Server install | 8080 | 8081 | 8082 | 8089 |

The chat and the console listen only on the computer itself (`127.0.0.1`), unless you change `PIOMIO_HOST`. The phones' port listens on every address, so a phone can come over Wi-Fi: it speaks HTTPS with the hub's own certificate, and its API needs a paired phone's token. `PIOMIO_DEVICES=0` closes it. The egress proxy listens on `127.0.0.1` only. See [Settings and environment variables](settings.md).

## Signing in

- One password for the chat and the console, at least 8 characters, kept as an Argon2id hash. The first one is set with a one-time setup code (see [First run](first-run.md)).
- A chat session lasts 30 days; a console session ends after 30 idle minutes.
- Passkeys: in the console, **Account** → **Passkeys** → **Add passkey**. One works for both sites. They need HTTPS or `localhost`, and a host name rather than an IP address. Through the link it is the password only.
- After 10 wrong passwords from one address within 15 minutes, that address has to wait. Through the link, 30 failures from all addresses within an hour pause sign-in through the link for an hour; the computer's own address keeps working. Every failure goes into the audit log.
- The desktop app signs its own window in with one-time tickets passed over a pipe only the app holds.
- **Change password** under **Account** → **Password** ends every session. So does the `reset-password` command, for when you've lost it.

## The vault

The vault keeps passwords, API keys, tokens and personal data.

- Each item's secret fields are encrypted with XChaCha20-Poly1305 under a random data key. The data key is itself encrypted with a key derived from your vault password by Argon2id. Names, types and scopes stay readable, so the list shows while the vault is sealed.
- Models only ever see `vault://id`. The hub puts the value where it's used: the browser types a login on its own site, a plugin gets its key, a command gets a token in its environment.
- Secret values of 6 characters or more, and their base64 and URL-encoded forms, are replaced with `[redacted: vault://id]` in tool results going to models, in messages to channels such as Telegram, in plugin logs and in the audit log. The one exception is an item where you turned on **Allow the model to read the value** (meant for harmless data such as a delivery address).
- The vault password can't be recovered. **Change vault password** re-encrypts only the data key, not the items.

### Secrets in the chat

- When an agent needs a key, it shows a card with a secure field and **Save to vault**. The value goes straight into the vault; the assistant only learns `vault://id`. A login card asks for a username and password for one site: the browser types them there, the assistant never sees them.
- A token pasted into a message is recognised and moved to the vault before the message is stored or reaches a model; the message keeps the reference. This covers the formats plugins declare and well-known ones (Anthropic, OpenAI, OpenRouter, xAI, Groq, GitHub, GitLab, Slack, Google API, Stripe live keys, Hugging Face, Notion). If the vault is locked, the token is removed and stored nowhere.
- Claude tokens from `claude setup-token` are removed and never stored: Claude Code signs in on each computer by itself (see [Brains and sign-in](brains.md)).
- From the chat you can create or unlock the vault. Reading items, sealing it and changing who gets what happen only in the console.
- Any agent can ask you for a secret its work needs on this card, not only the assistant. Pointing a plugin's setting at a secret stays with the assistant.

### Secrets for commands

A command that needs a token (`git push`, `gh pr create`, a deploy) gets it from the vault without the agent ever reading it. The agent names the item and the variable to put it in (`GH_TOKEN` from `vault://github_token`), and the hub starts the command with the value in its environment.

- The command runs where the agent works: on the hub's computer, in the agent's folder or one of its project folders, or on the paired computer its session runs on. That computer needs commands turned on and a current Piomio.
- It is an action like any other: the card names the command and its variables, never the value. Auto mode can answer it. **Always allow this** covers the same program with exactly the same variables (see ["Always allow" and rules](approvals.md#always-allow-and-rules)).
- The output comes back with the values removed, also for an item you let the model read. A command that changes a value before printing it (reverses it, say) could still show it, which is why every such command is reviewed.
- On the hub's computer the command gets the same proxy settings as the agent's session, so programs that follow them (git, gh, curl, npm) go through [the network filter](#the-network-filter): a host that is not on the list asks first.
- For git over HTTPS the agent names the token `GIT_PASSWORD` (and `GIT_USERNAME` when the server wants a real one). Git signs in with it for that one command; your keychain and other credential helpers are neither read nor updated. This works on macOS and Linux.
- A website's login is never given to a command, unless you add `vault_exec` to that item's **Tools**. To keep a secret away from commands, list only other tools there; to keep it to one agent, name the agent under **Agents**.

### Who gets an item

Each item has an **Access scope** in the console: **Domains** (where a login may be filled in; empty means the domain of its URL), **Apps** (the Mac apps a login may be typed into; empty means none, and you can only remove one here: adding one is a card in the chat), **Plugins** (for a login, empty means none), **Agents** and **Tools**. A plugin gets an item only when its permissions name it (you see them when you install it) or you granted it under **Account** → **Plugins and their permissions**, and the item's scope allows that plugin, agent and site. Lookups, allowed or refused, go into the audit log, and so does every time you reveal a value in the console.

### Sealed after a restart

The data key lives only in memory. After a restart the vault is sealed until you unlock it, in the chat or the console. To have it unlock by itself:

- tick **Unlock automatically after restarts (the passphrase is kept on this server)** when you create or unlock it in the chat: the password goes into `vault.passphrase` in the data folder, readable only by the hub's user;
- or set `PIOMIO_VAULT_PASSPHRASE_FILE` to a file holding it.

Either way, whoever can read that file can open the vault. **Seal** in the console wipes the key from memory at once. A replica of the hub on another computer (see [Your computers](machines.md)) gets the data key from an unlocked one only after you tap yes on a card, and never writes it to disk.

## The sandbox, by kind of install

### The desktop app

The hub, its plugins and the brains run as you, in your home folder, so each CLI uses the sign-in you already have. On macOS the CLI brains' own commands and files are kept in a sandbox: Seatbelt for Claude Code, Codex's own with a profile from the hub, and Kimi Code asks the hub before each command and change. Your credentials and the hub's data are closed to Claude Code and Codex, and refused in any brain's command. On Windows there is no sandbox around the brains yet: in a task their commands and file changes run as you without asking. Details on [Approvals and auto mode](approvals.md#the-brains-own-commands-and-files).

### A server install

Run as root, `install.sh` creates a user `piomio` without sudo and installs for it; run as an ordinary user, it installs for that user. Everything runs as that one user, and Linux has no sandbox around the brains, so their commands in tasks run without cards. Give that user nothing it shouldn't reach. See [On a Linux server](server.md).

In every install, a dialog's brain only looks: commands and file changes go to tasks.

## What an agent can reach

Every agent has one access map, built from what you already gave it: the computers it works on (this one and the paired ones, or only those it is bound to) with their project folders, the internet through the hub's proxy, and the services you connected (Notion, GitHub, Google…) with how each is right now. Nothing new to set up: the map follows your folders, computers, allowed hosts and sign-ins.

- **Reading is free** within it: files and folders, the web and commands that only read inside the sandbox on this computer; on another computer, which has no sandbox, commands that only look at it or its repositories.
- **Every change is checked** by auto mode's reviewer, which reads the agent's map: work on a computer or folder on it is expected; a service counts when you mentioned it or the request needs it, since services are shared by every agent; anything else is looked at more closely. See [Approvals and auto mode](approvals.md#auto-mode).
- **Always yours**: money, messages to people, publishing (a push to `main`, tags, releases, deploys) and deleting.

Ask any agent "what access do you have?" or "what can the Developer reach?": it answers from its map. When something it needs does not work, it checks the map live (`hub_access` with a check) before working around it or bothering you.

Access does not break quietly:

- a service that can't be reached (the hub started before the network, the Mac slept, the service restarted) reconnects by itself, its sign-in kept: in 5 s, 15 s, 1 min, 5 min, then every 10 min. A call made meanwhile waits a moment for it. You are asked to sign in again only when the service itself refuses the sign-in;
- the proxy tells "not allowed" from "cannot reach" (no internet, a host down), and only real refusals go into the audit log as refusals;
- a Codex that fails to start is started again and, failing again, says why; it no longer drops to a mode where its commands have no network;
- agents' Claude Code and Codex sessions see the hub's tools and nothing else of what the CLI has: your own MCP servers, plugins and account connectors (Gmail, Computer Use and the like) are off there, because they run outside the hub's checks. They stay as they are in your own CLI. You can turn one on for agents, per brain and computer, see [What you already connected in Claude Code or Codex](brains.md#what-you-already-connected-in-claude-code-or-codex): then its read-only tools run by themselves, anything else asks first, and what it returns counts as content from outside. A connection the CLI gets later stays off until you turn it on.

## The network filter

Brains and plugins reach the network through the hub's egress proxy, each with its own allowlist:

- Brains: their providers' and sign-in hosts (Anthropic, Claude, OpenAI, ChatGPT, Kimi), Google APIs, OpenRouter, npm, PyPI, GitHub and a few hosts the CLIs themselves report errors and usage to. Add more under **Settings** → **General** → **Brains** → **Extra allowed hosts** (`brainEgressAllow`).
- Plugins: the hosts their permissions list, which you see when you install one and under **Account** → **Plugins and their permissions** in the console. An MCP server you add yourself may reach any public host unless its config lists `network`.
- Hosts inside your own network (home and office ranges, a VPN, Tailscale's `100.64.0.0/10`) are closed to everyone until you allow them: on a network card in the chat, or under **Settings** → **General** → **Brains** → **Addresses in my network** (`egressPrivateAllow`). This computer itself (loopback and its own addresses), link-local and cloud metadata addresses are never offered on a card, and a name from public DNS is never followed to them, even a listed one; `localhost`, a one-label name or an address that you list yourself stays open.
- The proxy resolves a name once and connects to exactly that address, so a DNS answer can't change in between. Refusals go into the audit log as `egress.deny`, with the reason.
- A host that does not resolve or refuses the connection is not a refusal: the proxy answers "cannot reach … the network, not a permission" (`502`), and the audit log has `egress.unreachable`, once a minute per program and host.

An agent can propose a host, a public one or one inside your network, with `hub_network_request`; the same network card asks you to decide. It cannot edit the lists directly.

On the hub's Mac, Claude Code and Codex task sandboxes forward destinations to the authenticated hub proxy. The hub checks the live allowlist, including `brainEgressAllow`. An unknown public host goes to auto mode's reviewer, once per session; when auto mode is off or the reviewer leaves it to you, it opens a network permission card in the task chat and the dialog that started it. After the session has read outside content (a web page, a mail, a file from elsewhere), every host except the brains' own model APIs is checked the same way, once per session: what a command sends there leaves your computer. A live request gives you up to 10 minutes to decide; a program can close its connection sooner:

- **Allow once** permits this exact host and port for the current brain session.
- **Always allow** saves the exact host for all agents. A raw IP carries a warning because its owner can change. A host already on the list has no such button: the card is about this session.
- **Deny**, no answer or a closed connection stops the request. The proxy returns an explanation; denial and timeout also send the active agent a system note, since some TLS clients hide proxy response bodies.

### Read any site in a task

A research task can open dozens of sites. Instead of a card for each, let the task read any site: tap **Read any site in this task** on one of its network or link cards (on a card auto mode stopped too), or say it in the chat ("read whatever sites you need") and the agent passes it on; the hub checks your words in your own messages. From then on the task, and the tasks it starts, open any public site with no card and no review. The task's line says **Reads any site · Turn off**, and the agent turns it off when you ask; turning it off closes the sites it opened that way too. It ends with the task. It opens the web's ports (80, 443, 8080, 8443); any other port still gets a card. Your words count when you write them in the chat the task was started from, and only while that chat has not read outside content: otherwise the agent shows you a card.

What still asks: hosts inside your own network, secrets from the vault, actions (sending, publishing, buying), and an address the agent wrote your data into, which auto mode's reviewer still looks at. One limit to know: the proxy sees only which site a connection goes to, not what travels inside it, so a command in the task's shell could send something to a site as well as read from it. Give it to tasks whose work is reading.

A host inside your own network has a card of its own, **Address in your network**, with the address it resolves to. It appears when a command in a task, `web_fetch` or the agents' browser reaches for such a host, or when the agent asks with `hub_network_request`. Only you answer it: auto mode's reviewer never does. **Allow once** opens the host to that session and the tools working for it until the session ends. **Always allow** adds the exact host to **Addresses in my network**, for all agents, their tools and their commands; a mask such as `*.corp.example` is yours to type there. The hub's computer has to be on that network, or its VPN, itself.

Settings shows the built-in hosts and lets you add or remove extra entries, including `*.example.com`. Saved changes apply to new connections immediately. Loopback, link-local and metadata addresses are not offered on a card at all, even if a public name resolves to one; a host inside your network gets the card above, never an ordinary one. Approvals and changes are audited. Network permission creates no command/action rule and does not mark the destination as trusted content.

This flow is local to the hub. Paired computers still need an authenticated node-to-hub proxy tunnel, per-session grants and sandbox integration. Dialogs keep their existing read-only command policy: they can propose a host in chat and delegate shell work to a task.

Use HTTPS for Git in a task, for example `git fetch https://github.com/owner/repo.git main`. Ordinary SSH does not use `HTTPS_PROXY`, and the sandbox cannot read your SSH keys. Authenticated pushes may need an approved command outside the sandbox; allowing a hostname does not grant credentials or approve publication. Claude Code's networked shell commands go through command review, including commands inside the workspace. Codex's are not reviewed one by one, so for Codex the host check above is the review.

Git worktrees also write the source repository's shared `.git` directory. A worktree inside the task folder does not grant write access to a repository elsewhere. Creating one can require approval. The CLI also protects Git configuration and hooks. If Git cannot traverse the closed parent directories of the hub's workspace, use a task-specific temporary checkout/worktree; do not open the hub's whole data directory or disable its sandbox.

## Other computers

- A computer joins with a one-time invite, valid for an hour. It makes an Ed25519 key; the hub keeps the public half and challenges the computer with it on every connect.
- A command or a file write there is an external action, so your approvals and rules apply. So does that computer's own policy, `~/.piomio-node/policy.json`, which only its owner edits: which folders (by default `~/piomio-workspace`), whether commands may run at all (off by default) and which, and which brains. Both have to agree.
- **Computers** → **Disconnect** revokes its key. See [Your computers](machines.md).
- Working in a Mac's apps goes through that Mac's Piomio desktop app: you allow each app on a card, terminals and password managers are closed to agents, and what sends or deletes asks first. See [Computer use](computer.md).

## Phones

- The QR code or link carries a one-time code and the fingerprint of the hub's certificate; the app pins that certificate.
- The phone makes a key in its Secure Enclave. With the app's **Ask Face ID for approvals** switch on, every yes from that phone is signed with it after Face ID, and the hub checks the signature. With the switch off, as it is at first, a yes from the phone is one tap, as from any signed-in device.
- The hub gives the phone its token once and keeps only a hash of it.
- **Devices** → **Disconnect**: the phone loses access at once, and its open connections close. See [The iPhone app](phone.md).

## The audit log

It records every tool call (the input shortened, the start of the output), every policy decision, approvals and how they were answered, auto mode's verdicts, the brains' own requests, rule changes, vault lookups, sign-ins and failed attempts, settings changes and refused network requests. Secret values are redacted.

The entries form a hash chain: each one includes the hash of the one before, so a changed or deleted entry breaks the chain from that point on. To check it:

- in the console: **Audit** → **Verify integrity**;
- on a server install: `piomio audit-verify`, after `sudo -iu piomio`; from source: `node packages/core/src/cli.ts audit-verify`. It exits with code 2 if the chain is broken.

The log lives in the hub's own database. The chain shows tampering; it can't stop someone who controls the computer from replacing the whole log.

## What leaves your computers

- **The brains.** What an agent works on goes to its brain's provider through the official CLI, under your own plan: Anthropic for Claude Code, OpenAI for Codex, Moonshot for Kimi Code. Auto mode's reviews go there too. Each CLI signs in on its own computer; Piomio never takes or stores their tokens. The hub turns off Claude Code's own telemetry for the agents' runs. If you turn on `PIOMIO_API_KEYS`, the API providers you add keys for get it as well.
- **Composio.** Apps you connect through it carry a small badge with its name. Signing in and every request go through Composio's cloud, which keeps those apps' keys and sees what the agent reads and sends.
- **Tailscale.** The link from anywhere runs on the hub's own Tailscale node in your tailnet. Piomio doesn't send Tailscale the node's logs. See [Access from anywhere](anywhere.md).
- **What you connect.** Telegram, Google, the sites the agents' browser opens, a speech-to-text service if you set one up, GitHub when the hub looks for updates.

The hub sends no usage data of its own.

## Backups and the vault

The `backup` command copies the hub's database, the vault (still encrypted), agents, skills, commands, and plugins with their data: on a server install `piomio backup`, from source `node packages/core/src/cli.ts backup`. It doesn't copy the auto-unlock password file, so a backup's vault opens only with the vault password. Without that password nobody can open it, Piomio included: keep it in a password manager.
