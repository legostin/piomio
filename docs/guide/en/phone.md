---
title: The iPhone app
nav: The iPhone app
description: Piomio on your iPhone: the team, every chat with its cards, tasks, the Inbox and approvals, with Face ID if you want it. Pairing with a QR code, how the phone reaches the hub at home and away, notifications you can answer from, location, and disconnecting a phone.
---

The Piomio app for iPhone is your hub in your pocket: the team, every chat with all its cards, tasks, the Inbox and approvals. The phone runs no brains. It connects to your hub, wherever that runs: your Mac or PC, or a server.

> The app is in beta on TestFlight: open [the invitation](https://testflight.apple.com/join/g4hCfeXA) on the iPhone, install Apple's TestFlight app if it asks, and press **Install**. It needs an iPhone with iOS 26 or later.

## What's in the app

| Tab | What you find there |
|---|---|
| **Team** | your agents' chats, group chats and channels, the default agent at the top. Pin a group or a channel with a swipe to the right on its row, or a long press |
| **Tasks** | **Work** (what runs now and what ended recently), **Channels**, **Schedules**. Swipe a task's row to cancel one that runs, or to retry or delete one that is over |
| **Inbox** | what waits for your answer, then reports, digests and notes from your agents |
| **Hub** | the connection, **Memory**, **Schedules**, **Catalog**, **Computers**, **Brains**, **Vault**, location and this phone |

A chat on the phone is the same chat as on the computer, cards included: sign-in cards, forms, maps, pages, approvals. You can dictate instead of typing and change how an agent thinks from its header. Settings, new agents, brains and plugins you change by asking the assistant in the chat, or on the computer.

The app keeps the lists and the chats you opened, so it opens with them at once and refreshes them from the hub. It also keeps a chat page ready in the background, so a chat you tap shows at once instead of loading; a chat you left open behind another one, or in another tab, lets its page go after a minute and picks up where it was when you come back. **Clear cache** in the **Hub** tab removes that copy and the chats' pictures; the phone stays connected ([What your device keeps](chat.md#what-your-device-keeps)).

## Connect the phone

1. **Get a QR code on the computer.** Say "connect my phone" in the chat, or open **Settings** → **Devices** → **Connect a phone**. The card shows a QR code that works once, within an hour, and, when other devices can reach the hub, a link to send to the phone. On a server installed with `install.sh`, `piomio devices pair` (as the user `piomio`) prints the QR right in the terminal.
2. **Open it on the phone.** In the app press **Scan QR code**, or point the iPhone's camera at the code. You can also open the link on the phone (its page has **Open in Piomio**) or copy it and press **Paste link**.
3. **Confirm.** The app shows **Connect to (your hub)?** with the hub's **Addresses** and whether each answers, and the encryption check: **Key matches**. Give the phone a name under **Phone name** and press **Connect with Face ID**.

The phone appears in **Settings** → **Devices** under **Connected phones**, with its model and when it was last seen. The pencil renames it.

If **Connect a phone** is greyed out, phones can't reach the hub right now: the phones' port is closed and access from anywhere is off. See below.

## How the phone reaches the hub

The QR code gives the phone every address the hub can be reached at, and the phone tries them all at once: first the address that worked last time, so it is online at once, then the earliest one in the list that answers. Once connected, it asks the addresses the hub lists above the one it is on (the leading replica's own before a standby replica's, the home network before the link) and moves to one that answers. So it switches between home and away by itself, and at home it talks to the computer directly.

- **At home: the phones' own port.** The hub opens one HTTPS port for phones on your network, its port + 2: `41782` in the desktop app, `8082` on a server. Only this port opens to the network; the web UI and the security console stay where they were. If the phone can't connect at home, allow incoming connections to that port in the computer's firewall (`ufw allow 8082/tcp` on a server).
- **Over Tailscale.** If the computer itself runs Tailscale, its Tailscale address is in the list too: a phone with Tailscale on reaches it from anywhere.
- **Away: the access-from-anywhere link.** With [access from anywhere](anywhere.md) on, the hub's permanent link is in the list as well, and phones use it away from home. A phone paired before the link existed learns it the next time it connects.

The order in the QR is: addresses from `PIOMIO_DEVICE_URLS`, then the computer's Wi-Fi and Ethernet addresses, its other local ones, the link, its Tailscale address and last any public one.

### Encryption without a domain

The phones' port speaks HTTPS with the hub's own certificate, made on first use and kept in the hub's data folder (`devices`). The QR code carries its fingerprint, and the app trusts that certificate and nothing else: no domain, no certificate authority. Through the access-from-anywhere link the phone sees the same certificate, so the same check holds.

### Settings for the phones' port

| Variable | Default | |
|---|---|---|
| `PIOMIO_DEVICE_PORT` | the hub's port + 2 | the phones' HTTPS port |
| `PIOMIO_DEVICE_HOST` | `0.0.0.0` | where it listens |
| `PIOMIO_DEVICES` | on | `0` closes the port; phones then reach the hub only through the link |
| `PIOMIO_DEVICE_URLS` | detected | addresses for the QR, comma-separated, ahead of the detected ones |

Behind a port forward or a proxy the hub can't see the address phones should use, so list it yourself: `PIOMIO_DEVICE_URLS=https://home.example.com:8082`. More variables in [Settings and environment variables](settings.md).

## Notifications

After you connect the phone, the app asks once whether it may send notifications. Allowed, the phone gets every message your agents write to you, in their dialogs and in group chats, and what reaches you besides: notes and questions, scheduled reports, digests and approvals waiting for you. Task threads stay quiet; a task's result comes to the dialog. In quiet hours pushes come without a sound, and what goes into the digest doesn't buzz on its own ([Tasks and schedules](tasks.md)). While a chat is open on the phone, its messages don't pop up over it. A tap opens the chat or the task; the app's icon shows how many messages are unread.

### Answer from the notification

A notification about something that waits for you can be answered without opening the app. Press and hold it, or pull the banner down:

- **An approval** has **Allow** and **Deny**.
- **A question with options** has a button for each option, up to four, and **Reply** when the agent takes an answer in your own words.
- **Any other question** has **Reply**: type the answer and press **Send**.

The answer goes to the hub right away, in the background. If the phone can't reach the hub at that moment, the notification comes back with **Not sent. Try again.**, and what you typed is not kept. With **Ask Face ID for approvals** on (see below), **Allow** opens the app and asks for Face ID first; **Deny** stays one tap.

When you answer somewhere else (on the computer, in Telegram, in the app itself), the hub tells the phone and the notification goes away by itself. The phone may be asleep or off the network at that moment: then the notification goes away the next time the app opens or hears from the hub. A notification you never answered stays until you swipe it away.

An approval's buttons, and notifications that go away by themselves, need a recent hub. If an approval's notification comes without buttons and just opens the chat, update the hub.

Nothing personal goes through anyone else on the way:

- Apple delivers pushes to iPhones only through its own service, so the hub hands each push to Piomio's push relay, and the relay to Apple. The push says only that there is a new message, with a random id. No title, no text, no agent's name. The word that takes a notification down is as bare: only the ids of the earlier pushes.
- The app then asks your hub for that id over its usual encrypted connection and shows the words. If the phone can't reach the hub at that moment, the notification just says **New message**.
- The relay keeps nothing. It never sees the phone's push token in the clear either: the hub stores it sealed by the relay, so it can only wake this one phone.

To turn notifications off, use the iPhone's **Settings** → **Notifications** → **Piomio**. A hub can use another relay, or none, with `PIOMIO_PUSH_RELAY` ([Settings and environment variables](settings.md)).

## Waiting for you on the phone

The **Inbox** tab opens with **Waiting for you**: everything your agents wait for, the oldest first, the same list as on the computer ([Waiting for you](tasks.md#waiting-for-you)). Each item is a card you answer right there:

- **An approval**: **Approve** and **Deny**, and the action it asks about one tap away.
- **A question**: its options as buttons and a field for your own words.
- **A task** that stopped at a gate, at its budget or for a secret, and **a goal** an agent proposed: their own buttons.

**Done** on a question puts it away without an answer. **Earlier · N**, folded under the list, keeps what waited before and how it ended: allowed or denied, answered, put away, expired, and where the answer came from when the hub knows (the phone, Telegram). The number on the tab counts what waits and what is unread.

**Later** in a card's menu puts it off for an hour or until the morning: it leaves the list and the number on every device and comes back by itself; the **Put off: N** line under the list brings it back sooner. An action auto mode stopped comes as a card with its reason and **Allow**. A task that has waited over ten minutes for a brain or a computer shows as a quiet card and is not counted.

With a hub older than 0.4.14 the tab shows approvals and unread questions as before, without **Done** and **Earlier**; **Later** and the quiet cards come with a hub that has them.

## Approvals on the phone

When an agent wants to send, buy or change something outside, the approval card comes to the phone too: in the chat (**Allow**, **Deny**) and in the **Inbox** (**Approve**, **Deny**). Saying yes takes one tap, as on the computer.

**Ask Face ID for approvals** in the **Hub** tab changes that for this phone. With it on, every yes asks for Face ID first, in the chat and in the Inbox alike, **Always allow this** included. A no stays one tap. Turning the switch off asks for Face ID too.

- While pairing, the phone makes a key in its Secure Enclave and gives the hub only the public half. With the switch on, a yes signs a one-time challenge with that key, and the hub checks the signature.
- The switch is this phone's own rule, against someone holding it unlocked. The hub takes a plain yes from a connected phone as well, so disconnect a lost phone in **Settings** → **Devices**.
- The phone's token sits in the iPhone's Keychain; the hub keeps only its hash.
- In the chat the switch needs a hub of version 0.4.6 or later; with an older hub the app says so under the switch. An app from before the switch asks for Face ID in the Inbox and never in the chat: update it in TestFlight.
- Rules, the vault's items and the audit log stay in the security console on the computer. The app can create or unlock the vault when a card needs it.

How approvals and auto mode work on every device: [Approvals and auto mode](approvals.md).

## Share your location

In the **Hub** tab, turn on **Share my location with agents**. Agents then know where you are, for places nearby and directions.

- iOS asks for location access first, then may ask once whether to allow it always, so moves reach the hub in the background.
- The phone reports when you move noticeably, not a constant stream, and names the place itself. The hub keeps only the last place.
- Turning it off makes the hub forget the place, and so does disconnecting the phone.

## Disconnect a phone

In **Settings** → **Devices**, press **Disconnect** on the phone's card. It loses access right away, and the app on it signs out. On the phone itself: **Hub** → **Disconnect this phone**. To use it again, connect it anew with a new QR code.
