// Amounts for an agent's own budget: what the person types, and what "+$N today" adds.

import { MAX_DAILY_USD } from "@piomio/shared/goals";

/** A typed amount in dollars ("12", "7.5", "7,5", "$40"); undefined when it is not one the hub takes. */
export function parseUsd(text: string, max = MAX_DAILY_USD): number | undefined {
  const s = text.trim().replace(/^\$/, "").replace(",", ".").trim();
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return undefined;
  const n = Number(s);
  return n >= 0 && n <= max ? n : undefined;
}

/** What "+$N today" adds: half the daily budget, at least a dollar. */
export const todayStep = (dailyUsd: number): number => Math.max(1, Math.round(dailyUsd / 2));
