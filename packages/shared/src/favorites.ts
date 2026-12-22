// Favorites: what the person keeps at the top of the side column, one list for everything they open often. A chat (an
// agent, a group, a channel), a page an agent made, a project, a panel of the app, a plugin's own page or live view.
// The hub keeps the list (core/src/favorites.ts); the web UI draws it as tiles (web/src/lib/favorites.ts).
//
// A chat in the list is also "pinned" the way it always was (TeamMember.pinned, GroupChat.pinned, Feed.pinned): the two
// say the same thing, so the phone app and the pin tools keep working.

import { AVATAR_COLORS, type AvatarColor } from "./avatar.ts";

export const FAVORITE_KINDS = ["agent", "group", "channel", "page", "project", "panel", "plugin", "live"] as const;
export type FavoriteKind = (typeof FAVORITE_KINDS)[number];

/** The kinds that are chats: each has its own pinned list, which the favorites follow. */
export const FAVORITE_CHAT_KINDS = ["agent", "group", "channel"] as const;
export type FavoriteChatKind = (typeof FAVORITE_CHAT_KINDS)[number];

/** The app's own panels a favorite can open (the web UI's sections, components/nav.ts). */
export const FAVORITE_PANELS = ["tasks", "notifications", "streams", "skills", "triggers", "spend", "plugins", "agents", "brains", "machines", "devices", "mcp", "settings"] as const;
export type FavoritePanel = (typeof FAVORITE_PANELS)[number];

export function isFavoritePanel(v: unknown): v is FavoritePanel {
  return (FAVORITE_PANELS as readonly unknown[]).includes(v);
}

export interface Favorite {
  kind: FavoriteKind;
  /**
   * What it is, by kind: an agent's id, a group chat's conversation id, a channel's id, a page's id, a project's id,
   * a panel's name (FAVORITE_PANELS), `<plugin id>:<path>` for a plugin's page, `<plugin id>:<view id>` for a live view.
   */
  ref: string;
  /** The person's own picture for the tile: an icon's name (lucide, kebab-case) or an emoji. Unset: the thing's own. */
  icon?: string;
  /** The colour of that icon. */
  color?: AvatarColor;
}

export type FavoritePins = Record<FavoriteChatKind, readonly string[]>;

export function favoriteId(f: { kind: string; ref: string }): string {
  return `${f.kind}:${f.ref}`;
}

export function isFavoriteKind(v: unknown): v is FavoriteKind {
  return (FAVORITE_KINDS as readonly unknown[]).includes(v);
}

export function isChatKind(kind: FavoriteKind): kind is FavoriteChatKind {
  return (FAVORITE_CHAT_KINDS as readonly string[]).includes(kind);
}

/** What was stored or sent, as favorites: anything malformed is left out, a thing named twice stays once. */
export function readFavorites(v: unknown): Favorite[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: Favorite[] = [];
  for (const x of v as { kind?: unknown; ref?: unknown; icon?: unknown; color?: unknown }[]) {
    if (!x || !isFavoriteKind(x.kind) || typeof x.ref !== "string" || !x.ref || x.ref.length > 300) continue;
    const id = favoriteId({ kind: x.kind, ref: x.ref });
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ kind: x.kind, ref: x.ref, ...favoriteLook(x) });
  }
  return out;
}

/** An icon and its colour, as given: an icon is a short name or an emoji, a colour one of the avatars' colours. */
export function favoriteLook(v: { icon?: unknown; color?: unknown }): { icon?: string; color?: AvatarColor } {
  const icon = typeof v.icon === "string" ? v.icon.trim() : "";
  // No markup and no control characters: the name goes to the icon set, an emoji is drawn as text.
  const ok = icon.length > 0 && icon.length <= 48 && !/[\u0000-\u001f<>"'&\s]/.test(icon);
  const color = (AVATAR_COLORS as readonly unknown[]).includes(v.color) ? (v.color as AvatarColor) : undefined;
  return { ...(ok ? { icon } : {}), ...(ok && color ? { color } : {}) };
}

/** The chats of one kind among the favorites, in their order: what that kind's pinned list has to be. */
export function pinsAmong(items: readonly Favorite[], kind: FavoriteChatKind): string[] {
  return items.filter((f) => f.kind === kind).map((f) => f.ref);
}

/**
 * The kept list made to agree with the pinned lists, which the phone app and the pin tools still write: a chat that is
 * no longer pinned leaves, one pinned elsewhere comes in at the end (agents, then groups, then channels). Anything that
 * no longer exists (`exists`) leaves too.
 */
export function reconcileFavorites(items: readonly Favorite[], pins: FavoritePins, exists: (f: Favorite) => boolean = () => true): Favorite[] {
  const pinned = (f: Favorite) => !isChatKind(f.kind) || pins[f.kind].includes(f.ref);
  const kept = items.filter((f) => pinned(f) && exists(f));
  const have = new Set(kept.map(favoriteId));
  const came: Favorite[] = [];
  for (const kind of FAVORITE_CHAT_KINDS) {
    for (const ref of pins[kind]) {
      const f: Favorite = { kind, ref };
      if (!have.has(favoriteId(f)) && exists(f)) came.push(f);
    }
  }
  return [...kept, ...came];
}

/**
 * The list before the person touched it: what was pinned, behind the faces that always led the column (the default
 * agent, then the always-on companion). Nothing pinned and no companion: no favorites, the default agent is a row.
 */
export function seedFavorites(pins: FavoritePins, lead: readonly string[], exists: (f: Favorite) => boolean = () => true): Favorite[] {
  const pinned = reconcileFavorites([], pins, exists);
  if (pinned.length === 0 && lead.length < 2) return [];
  return readFavorites([...lead.map((ref) => ({ kind: "agent", ref })), ...pinned]).filter(exists);
}

/**
 * The list with `f` in it: a new one at `at` (the end by default), one already there keeps its place unless `at` moves
 * it, and takes the look given (`icon: null` gives back its own picture).
 */
export function withFavorite(items: readonly Favorite[], f: { kind: FavoriteKind; ref: string; icon?: string | null; color?: AvatarColor | null }, at?: number): Favorite[] {
  const id = favoriteId(f);
  const was = items.find((x) => favoriteId(x) === id);
  const look = f.icon === null ? {} : f.icon !== undefined ? favoriteLook({ icon: f.icon, color: f.color ?? undefined }) : f.color !== undefined && was?.icon ? favoriteLook({ icon: was.icon, color: f.color ?? undefined }) : { ...(was?.icon ? { icon: was.icon } : {}), ...(was?.color ? { color: was.color } : {}) };
  const next: Favorite = { kind: f.kind, ref: f.ref, ...look };
  if (at === undefined || !Number.isFinite(at)) return was ? items.map((x) => (x === was ? next : x)) : [...items, next];
  const rest = items.filter((x) => x !== was);
  const place = Math.max(0, Math.min(rest.length, Math.trunc(at)));
  return [...rest.slice(0, place), next, ...rest.slice(place)];
}

export function withoutFavorite(items: readonly Favorite[], f: { kind: string; ref: string }): Favorite[] {
  const id = favoriteId(f);
  return items.filter((x) => favoriteId(x) !== id);
}

/** How many favorites the side column shows before "N more". */
export const FAVORITES_SHOWN = 6;
