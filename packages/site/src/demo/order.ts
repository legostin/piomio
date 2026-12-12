// The order the page shows the demo's chapters in. The demo itself tells one day from morning to night (protocol.ts
// lists the chapters that way); the page leads with the work an engineer hands off and keeps the day's chores after
// it. order.test.ts checks that every chapter is here once.

import type { ChapterId } from "./protocol";

/** Handing work off: a project task through its workflow, what waits for you, your computers, what stops at a card. */
export const WORK: readonly ChapterId[] = ["project", "waiting", "machines", "security"];

/** The rest of the day, in the day's own order. */
export const CHORES: readonly ChapterId[] = ["morning", "mail", "send", "services", "team", "browser", "pages", "channels"];

export const SHOWN: readonly ChapterId[] = [...WORK, ...CHORES];
