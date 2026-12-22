// The icons a favorite's tile can take without a search (components/IconPicker.tsx), and what its field offers.

import { favoriteLook } from "@piomio/shared/favorites";

/** The icons offered without a search: what people keep close (money, time, places, work, home). */
export const FAVORITE_ICONS = [
  "star", "heart", "house", "calendar", "clock", "bell", "mail", "inbox",
  "folder", "file-text", "book-open", "bookmark", "chart-bar", "chart-line", "chart-pie", "wallet",
  "credit-card", "shopping-cart", "briefcase", "building", "globe", "map", "map-pin", "plane",
  "car", "camera", "image", "headphones", "film", "gamepad-2", "code", "terminal",
  "database", "cpu", "bot", "brain", "sparkles", "lightbulb", "flask-conical", "hammer",
  "key", "lock", "shield", "eye", "search", "list-checks", "newspaper", "rss",
  "message-circle", "users", "graduation-cap", "dumbbell", "utensils", "coffee", "leaf", "sun",
  "moon", "zap", "flame", "rocket", "target", "flag", "gift", "layout-dashboard",
] as const;

/** What the search field holds, as icons to offer: the set filtered by it, and the typed name or emoji itself. */
export function iconChoices(query: string): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...FAVORITE_ICONS];
  const typed = favoriteLook({ icon: query.trim() }).icon;
  // Latin letters are an icon's name (looked up as typed, kebab-case); anything else is an emoji, drawn as it is.
  const name = /^[a-z0-9-]+$/.test(q) ? q : typed;
  const found = FAVORITE_ICONS.filter((n) => n.includes(q));
  return name && !found.includes(name as (typeof FAVORITE_ICONS)[number]) ? [...found, name] : found;
}
