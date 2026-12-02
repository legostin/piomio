---
title: Computer use
nav: Computer use
description: Agents work in the apps of your Mac in the background: turning it on, the two macOS permissions, the card for each app, what is closed to agents, actions that ask first, the whole screen, the live view where you watch and take over, and showing a task once so it becomes a skill of that Mac.
---

Your agents can work in the apps of your Mac: write in Notes, fill a table in Numbers, sort files in Finder, draft a
letter in Mail. They do it in the background, in the app's own window, so your mouse, your keyboard and the app you
are in stay yours. You see what an agent does in a live view and can take the app over at any moment, from your phone
too.

It works on a Mac that runs the Piomio desktop app, the hub's own Mac or a [paired one](machines.md). Windows and
Linux computers cannot do this yet.

## Turn it on

Ask in the chat: "turn on computer use". Or open **Settings → Plugins**, find **Computer use** and press **Turn on**.

macOS asks for two permissions, once per Mac, for the Piomio app:

- **Screen Recording**, to see an app's window.
- **Accessibility**, to read an app's buttons and fields and to press and type.

The first time an agent needs them it tells you which one is off and opens the right place in System Settings; switch
Piomio on there. macOS may ask you to restart Piomio. Only you can grant them: an agent cannot press that switch.

## How an agent works in an app

Ask for the work in your own words: "in Numbers, add this month's expenses to the budget table", "make a note in
Notes with this list".

- **You allow each app.** Before an agent touches an app, a card asks: the app, the computer, and what the agent is
  going to do there. **Allow** lets it in this once; **Always allow this** remembers that app on that computer.
- **In the background.** The app opens behind what you are doing and stays there. The agent reads the window's
  buttons, fields and menus by their names and presses them through the app itself. Your pointer does not move.
- **One agent per app.** Two agents never work in the same app of the same Mac at once; different apps are fine.
- **When you use the same app yourself**, the agent stands back: its step waits a few seconds for you to finish and
  then tells you it is waiting. How long it waits is the **Agent wait while you are in the app** setting.
- **A locked Mac stays locked.** The agent says the Mac is locked and waits for you.

On the Mac itself, a small amber arrow with the agent's name shows where it last acted, when that window is in view.

## What agents cannot do

- **Closed apps.** Terminals (Terminal, iTerm, Warp and the like), other assistants' apps that run commands, Piomio
  itself, password managers and Keychain Access, and the system's own password and permission prompts. An agent cannot look into them or act in them.
- **Look only.** Your browsers (Safari, Chrome, Firefox, Edge, Arc and others), code editors (VS Code, Cursor, Zed,
  Xcode, JetBrains) and System Settings. An agent can read what such a window shows and nothing more. For websites
  agents have [a browser of their own](browser.md).
- **Passwords.** A password field is never read and never typed into: you sign in yourself.

These lists are in the desktop app, not in the agent's instructions, so nothing an agent reads on a screen changes
them.

## Actions that ask first

A button, a menu item or a key that sends, deletes, pays, publishes or logs out does not run by itself. The agent asks
on a card that names the app, the control and what it does: "Mail, “Send”: send the reply to Anna". The same goes for:

- **Return**, wherever it could send something. It is a plain key only in a search field, in an open or save panel,
  and in a dialog whose default button is harmless (**OK**, **Save**).
- **Shortcuts** that stand for such a menu item, like ⌘⇧D for **Send** in Mail.
- **Choosing a file** in an open or save panel: the card shows the path.

Typing never sends: a line break in the text is a line break in the field, not the Return key.

What an app shows is content from outside, as a web page is. After reading it, the [network
filter](security.md#the-network-filter) watches what the agent sends out, as it does after the browser.

> One thing a card cannot see: a click on a spot where the app names no control, such as a canvas or a game, is a plain
> click. You allowed the app, and the agent sees only what its window shows.

## The whole screen

Some things do not yield in the background: dragging a file, drawing on a canvas. Then the agent asks for the whole
screen and says why. The question appears **on the Mac itself**, as a system dialog. If you allow it:

- a red frame goes around the screen, with the agent's name;
- the agent uses the real pointer and keyboard, so leave the Mac alone meanwhile;
- **Esc** takes control back at once; it also ends by itself after 10 minutes;
- closed and look-only apps stay so.

## Watch and take over

When an agent works in an app, the live view opens in a corner of the window with the app's window in it, the agent's
cursor and what it is doing now. **Computer** in the sidebar opens it at any time; **Expand** makes it large.

- **Pause** holds the agent's next step; **Resume** lets it go on.
- **Stop** tells the agent to stop and wait for you. Nothing runs in that app until you press **Resume** or 10 minutes
  pass.
- **Take control** hands the app to you: click, drag, scroll and type on the picture, and it happens in the app on
  the Mac, still in the background. It works from the phone and from another computer. **Return control to the
  agent** gives it back.
- With several agents at work, a list picks whose app to show.

## Show a task once

Some work is easier to show than to explain: how you file an invoice in Numbers, which export settings you use in
Pixelmator. Show it once in the app, and the agent turns it into a skill it follows from then on.

### Show it

Say "let me show you how I file an invoice in Numbers", or pick **Teach the agent** in the live view's menu while an
agent works in the app. A small bar appears at the top of the Mac's screen: who asks, what you are going to show and
in which app, with **Start** and **Cancel**. Nothing is recorded until you press **Start** on the Mac itself.

- **Do it the way you always do**, in that app. Clicks, menu commands, shortcuts, typing and drags are recorded in
  words, by the names of the buttons and fields. Only that app: what you do in any other app is not recorded.
- **Passwords never are.** What you type into a password field, or while macOS holds the keyboard for a password,
  leaves only "a secret was typed".
- **Talk.** With the microphone on the bar switched on, your words are written into the recording. That needs speech
  to text set up (see [The chat](chat.md)); without it you show without voice, and the agent asks about the why
  afterwards.
- **Highlight** what matters: press it on the bar and draw a frame around the total, the right row, the status line.
  The agent gets the words and the controls in the frame and a picture of it.
- Press **Done**. The recording goes to the agent's chat. **Cancel** throws it away.

The bar is never in the pictures an agent sees. A demonstration nobody finishes ends by itself: after 2 minutes
without **Start**, or when the hub cannot be reached for 2 minutes.

### From the recording to a skill

The agent retells what it saw in a few lines and asks only what is unclear, with buttons for short answers: what
changes each time and what stays. For each step with consequences it asks whether it may do it without asking next
time: "Send the report without me?"

Then it shows a card: **Save the skill «monthly-report»**, with where it works ("works in Mail on MacBook") and every
action it may take without asking ("«Send» in Mail on MacBook"). Tap **Allow**: nothing is saved without your tap.

A skill is instructions the agent follows with understanding, not a replay of your clicks: it finds buttons by their
names, checks what you pointed at, and asks when something looks different.

### A skill belongs to its Mac

A skill shown in an app is tied to the Mac it was shown on: its apps, their versions, their language and your files
are that Mac's.

- An agent following the skill works only on that Mac. On another computer it stops and says where the skill works.
- **On a schedule** ("do it every Friday at 10") the run happens on that Mac and waits while the Mac is off or
  asleep. See [Tasks, schedules and the Inbox](tasks.md).
- What you allowed without asking holds for that app on that Mac only. Anything else shows a card as usual.
- "Forget the report skill" deletes it with everything it was allowed.

### When you step in

When you use the app an agent is working in, on the Mac or from the live view, the agent stands back. When it goes
on, it is told in words what you did there (which buttons, what you typed, never a password), so it continues from
where you left the app. This is not kept anywhere.

## Limits

- Macs only, with the Piomio desktop app running and signed in to macOS.
- In the background an agent reads everything, presses buttons, fills fields and chooses most commands. A click on
  a spot with no control, a drag, and the commands an app switches off while it is behind others (save as, export,
  print, close) need the whole screen: the agent asks for it.
- Apps of other assistants that run commands (Claude, ChatGPT) are closed to agents, as terminals are.
- macOS now and then asks again whether Piomio may record the screen: that is the system's own question, for you.
- A minimized window gives no picture; the agent can still read and press its controls.
- Games and apps drawn entirely as one picture give an agent little to read.
