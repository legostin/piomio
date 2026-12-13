// Waiting for you: while the person talks to Leo, Pio (in its own dialog) needs a yes to pay for the train ticket. The
// card comes up in the corner of Leo's chat and is answered there. Then Ada holds her turn on a question with quick
// replies. In the Inbox, under "Waiting for you", the person first puts it off with "Later" (it leaves the list and the
// count; the demo has no clock, so "Bring back" on the "Put off" line returns it), then answers it there. The person
// never leaves the chat they are in.

import { t as ui } from "../../i18n";
import type { Chapter } from "./types";

export const waiting: Chapter = {
  id: "waiting",
  agent: "leo",
  // Earlier, in Pio's dialog: the ticket was asked for.
  setup({ h, c }) {
    const t = c.chapters.waiting;
    h.seed("pio", [{ type: "text", text: t.ticketAsk }], { role: "user", minutesAgo: 6 });
    h.seed("pio", [{ type: "text", text: t.ticketOn }], { minutesAgo: 5.9 });
  },
  async play({ d, h, c, clock }) {
    const t = c.chapters.waiting;
    await d.open("leo");
    await d.wait(500);
    await d.say(t.ask);

    const leo = async () => {
      const r = h.reply("leo");
      await r.think(600);
      for (const q of t.searching) await r.tool("web_search", { query: q }, "…", 1500, "web", q);
      await r.write(t.answer);
      r.done();
    };
    // Meanwhile, in Pio's own dialog: the booking is filled in, and paying takes the person's yes.
    const pio = async () => {
      await d.wait(1400);
      const r = h.reply("pio");
      await r.tool("browser_open", { site: t.ticketSite }, "ok", 900, "web", t.ticketSite);
      const ap = await r.approval({ tool: "browser_submit", input: { site: t.ticketSite }, summary: t.paySummary });
      await d.waitingCard();
      await d.decide(ap.id, "approve", 2200);
      await r.tool("browser_submit", { site: t.ticketSite }, "ok", 800, "web", t.ticketSite);
      await r.write(t.paid);
      r.done();
    };
    await Promise.all([leo(), pio()]);
    await d.wait(1500);

    // Ada reads a new letter and holds her turn on a question: it joins the list of what waits.
    const q = h.reply("ada");
    await q.tool("gmail_read", { from: t.letter }, "…", 900, "reading", t.letter);
    await q.write(t.question);
    q.push({ type: "choices", options: [...t.choices] });
    q.done();
    h.hub.holdQuestion(q.id);
    await d.wait(2400);
    // The count in the top bar opens the Inbox, and the question stands under "Waiting for you".
    await d.press(() => document.querySelector(`button[title="${ui("status.waiting.title")}"]`), "the count of what waits");
    await d.wait(1800);
    // Not now: "Later", then "In an hour". The question leaves the list and the count, and one line says it was put off.
    await d.pressText(ui("attention.later"));
    await d.wait(700);
    await d.pressText(ui("attention.later.hour"));
    await d.wait(2200);
    // "Bring back" returns it, and it is answered right there.
    await d.pressText(ui("inbox.later.back"));
    await d.wait(1400);
    await d.choose(t.choices[0]);
    await d.wait(900);
    await d.pressIfThere(() => document.querySelector(`button[aria-label="${ui("layout.closePanel")}"]`), "the Inbox's close button");
    // Ada goes on in her own chat: her line in the team list says so.
    await h.say("ada", t.answered, { think: 500 });
    await d.wait(2200);
  },
};
