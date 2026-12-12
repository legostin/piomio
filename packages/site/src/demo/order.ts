// The order the page shows the demo's chapters in. The demo itself tells one day from morning to night (protocol.ts
// lists the chapters that way); the page leads with the work an engineer hands off and keeps the day's chores after
// it. The chapters that play a worked example (the landing page's explorer, the flows page) come after the day in the
// demo's list: two of them stand among the work here, the others play only when their flow asks, so the row of chips
// stays short.
// order.test.ts checks that every chapter has one place.

import type { FlowId } from "../flows";
import type { MessageKey } from "../i18n";
import type { ChapterId } from "./protocol";

/**
 * Handing work off: a project task through its workflow, a night of six tasks, a webhook that starts one, what waits
 * for you, your computers, what stops at a card.
 */
export const WORK: readonly ChapterId[] = ["project", "overnight", "signal", "waiting", "machines", "security"];

/** The rest of the day, in the day's own order. */
export const CHORES: readonly ChapterId[] = ["morning", "mail", "send", "services", "team", "browser", "pages", "channels"];

export const SHOWN: readonly ChapterId[] = [...WORK, ...CHORES];

/**
 * The worked examples the demo plays, and what of a flow its chapter leaves out. A flow with no chapter is only read:
 * the demo has no honest way to play it (flows.ts says what each one is).
 */
export const FLOW_CHAPTERS: Partial<Record<FlowId, { chapter: ChapterId; note?: MessageKey }>> = {
  repos: { chapter: "repos" },
  overnight: { chapter: "overnight", note: "flows.play.overnight" },
  signal: { chapter: "signal", note: "flows.play.signal" },
  review: { chapter: "review" },
};

/** The flows' chapters in the flows page's order: its stories on a phone. */
export const FLOW_STORIES: readonly ChapterId[] = Object.values(FLOW_CHAPTERS).map((f) => f.chapter);
