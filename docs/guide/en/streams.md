---
title: Data streams
nav: Data streams
description: Where agents, their scripts and triggers put what changes over time: number series and sets of records, who writes them, limits, how long they are kept, and where to see them.
---

A data stream is where your agents put what changes over time: a server's response time, a price, the number of open orders, today's events. A stream is written once and then read by whatever follows it. Today that is you, in **Settings → Data streams**, and the agents themselves; dashboards and triggers that start work when a stream crosses a line are built on the same streams.

## Ask in the chat

Say what you want to keep an eye on:

- "Every five minutes check how long example.com takes to answer and keep the numbers."
- "Keep today's meetings in a list I can look at."
- "What did the response time look like last night?"

The agent picks a name for the stream, writes to it, and reads it back when you ask. You do not create a stream first: the first write makes it.

## Series and sets

There are two kinds of stream.

| Kind | What it holds | Example |
|---|---|---|
| Series | One number over time | `site/api/ms`: 412, 380, 1 380… |
| Set of items | Records by key; writing a key again replaces it | `cal/today`: today's events |

A series holds one number per point. Several lines on a chart are several streams: the response time and the error rate are two series.

An item of a set is a small record with a key. A list reads its `title` and, when they are there, `text`, `url`, `at`, `state` (open or done) and `tag`. A whole set can be replaced in one go, which is how a snapshot such as "today's events" is kept current: what is no longer among them goes.

A stream's name is a path of lower-case words, like `site/api/ms`. Its title and unit are what you see, and you can change them.

## Who writes

- **An agent**, in a conversation or a task, whenever you ask it to keep track of something.
- **A saved script.** An agent that works with [code mode](agents.md#code-mode) or runs a script it saved writes to a stream from the script. A schedule that runs such a script with no model is a measuring loop that spends nothing of your brain's limit.
- **A trigger's script.** The script that looks at what came in before an agent is woken can write a number or a record to a stream. That is the only thing such a script changes in the hub. Its writes are kept with the run's outcome: a run that fails writes nothing.

Writing to a stream never asks you: nothing leaves the hub. Deleting one does: the agent shows a card, and what the stream held does not come back.

## Limits and keeping

| | |
|---|---|
| Streams on a hub | 500 |
| Points written as they happen | 60 a minute per stream |
| Dated points in one go | 500 a call, 5 000 a minute |
| A set | 1 000 items, 1 MB in all, 16 KB each |
| A series is kept | 30 days; 1 to 365 if you say so |

A stream is for measurements, not for a log of every request: once every few seconds is fine. Past a limit the write is refused and the agent is told why.

New points of a series are written to disk every half a minute. A hub that is cut off loses at most that much.

If your [hub runs on several computers](machines.md#the-hub-on-several-computers), the one that takes over has the streams too.

## Text from outside

Numbers carry nothing. A title, a unit or a record's text can come from a web page or a letter an agent read, and Piomio treats it as it treats everything from outside:

- A stream whose title came from outside content keeps that title for you, but agents see only its name and its numbers.
- A record written after reading outside content is marked. An agent that reads such records is treated as having read outside content: from then on it asks before it acts. See [Security model](security.md).
- Give the stream a title yourself and the mark on the title goes: the text is yours now.

## The Data streams section

**Settings → Data streams** (in the **Assistant** group) lists every stream: its title and name, who made it, the last value and when, or how many items it holds. A stream opens to its chart, for **1 hour**, **6 hours**, **24 hours**, **7 days** or **30 days**, or to its items. There you can change its **Title** and **Unit**, how long it is **kept**, and **Delete** it.
