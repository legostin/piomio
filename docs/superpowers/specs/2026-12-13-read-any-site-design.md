# Read any site, per task — design

2026-12-13. Approved by the person in chat (approach A).

## Why

A research task asks about every site it opens. On 2026-12-12 "Досье для первого флагмана almost-anything" raised
25 cards in ten minutes: "connect to <host>:443?" from the egress proxy and "open <url>?" from tainted WebFetch.
Auto mode's reviewer blocked 17 of them, several plainly on topic (cryptocellar.org for a history of cryptography),
and each block came back to the person. The person: "this is not proactivity, it's micromanagement". They want to
tell a task once that it may read whatever sites it needs.

## Goals

- The person grants one task "read any site": from then on it opens public sites with no card and no reviewer.
- One tap on a network or link card, or the person's own words in the chat, grants it.
- The grant is visible on the task and can be turned off.

## Non-goals

- No global "any site for every task" switch (the brain allowlist and the unrestricted profile already exist).
- No HTTPS inspection to tell reading from sending.

## Anti-goals

- An agent granting itself the web, or a page talking it into one.
- The grant leaking to the person's own network, the vault, or actions (send, publish, buy).

## Constraint

A Claude Code session reaches the web through one proxy token for the whole CLI: WebFetch and the sandboxed shell's
`curl` alike. The proxy sees only host:port inside HTTPS. So the grant opens public hosts for the task's sessions,
shell included: a command there could send data to a site. The person accepted this (approach A).

## Approaches

- **A (picked): the grant opens public hosts for the task's sessions**, WebFetch and shell alike, and skips the tainted
  re-ask of listed hosts. The address check for fetch tools (policy/egress.ts) stays, so a URL carrying data still goes
  to the reviewer (and to the person only if the reviewer stops it). Removes the cards the person actually gets.
- B: only the hub's own read tools (web_fetch, browser) go free; WebFetch and curl keep asking. Strictly read-only,
  but the person's tasks run on Claude Code, so most cards would stay. Rejected.
- C: an MITM proxy that allows only GET. Heavy, breaks pinned clients. Rejected.

## Design

- **Stored on the task**: `tasks.read_web` (Task.readWeb). It survives restarts and ends with the task. Child tasks
  (parentTaskId) inherit it while the parent holds it *(my call: a research task's helpers are the same work)*.
  A session without a task (a plain chat) is out of scope.
- **Egress proxy** (egress.ts / network-approvals.ts): a connection from a session whose task holds the grant goes
  through to any public host without a card or reviewer, and is audited (`egress.decision`, outcome `read_web`).
  Private addresses still ask (privateAllow / card), as today.
- **Fetch tools** (native-permission WebFetch/WebSearch, Kimi FetchURL, hub web_fetch and browser reads): with the
  grant, an address that EgressGuard finds clean is free even on a host never named; one that carries data still
  goes to the reviewer, and to the person only when the reviewer hands it over or blocks.
- **Granting**:
  - a button "Read any site in this task" on network and link cards of a task (web, desktop; the iOS card in the
    iOS repo). It approves the card and sets the grant;
  - in chat: the person says it in their own words; the agent calls a hub tool (e.g. `task_read_web`) quoting them.
    The hub checks the quote against the person's recent messages (as policy/asked.ts does) and grants with no card;
    otherwise the tool shows a card with that one button. An agent cannot grant it without the person.
- **Visible and revocable**: the task line shows "reads any site · Turn off"; turning off works in chat too.
- **The agent knows**: the [You now] / task prompt says the task may read any public site, so it does not ask again.
- What still asks: the person's own network, vault secrets (vault_exec), actions, and addresses that carry data.
- i18n en + ru; docs pages on access/approvals updated in both languages.

## Left to the builder

Exact tool and setting names, where the button sits on each card, wording of the task-line badge, test layout.
