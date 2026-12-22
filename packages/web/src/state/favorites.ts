// The person's favorites (/api/favorites, shared/src/favorites.ts): what the side column shows as tiles. One list on
// the hub for every device, kept current by "favorites.updated". A change shows at once; the hub's list follows.

import type { AvatarColor, Favorite, FavoriteKind } from "@piomio/shared";
import { favoriteId, withFavorite, withoutFavorite } from "@piomio/shared/favorites";
import { api, errorText } from "../lib/api";
import { createStore } from "../lib/store";
import { toast } from "./toast";

/** null: not read yet (the column goes by what is pinned meanwhile, lib/side-list.ts). */
export const favorites = createStore<Favorite[] | null>(null);

let loading: Promise<void> | undefined;

/** The hub's answer is the list. Anything else (not a hub with favorites behind the address) leaves them as they are. */
function take(answer: unknown): void {
  if (Array.isArray(answer)) favorites.set(answer as Favorite[]);
}

export function refreshFavorites(): Promise<void> {
  loading ??= (async () => {
    try {
      take(await api.get<unknown>("/api/favorites"));
    } catch {
      /* a hub from before favorites: the pinned chats stand in */
    } finally {
      loading = undefined;
    }
  })();
  return loading;
}

export function ensureFavorites(): void {
  if (!favorites.get() && !loading) void refreshFavorites();
}

export function clearFavorites(): void {
  favorites.set(null);
}

export interface FavoriteChange {
  kind: FavoriteKind;
  ref: string;
  icon?: string | null;
  color?: AvatarColor | null;
  at?: number;
}

/** Adds a favorite, or changes its picture or its place (`now`: the list on screen, which the change starts from). */
export async function setFavorite(change: FavoriteChange, now: readonly Favorite[]): Promise<void> {
  favorites.set(withFavorite(now, change, change.at));
  try {
    take(await api.post<unknown>("/api/favorites", change));
  } catch (e) {
    toast(errorText(e), "error");
    void refreshFavorites();
  }
}

export async function removeFavorite(f: { kind: FavoriteKind; ref: string }, now: readonly Favorite[]): Promise<void> {
  favorites.set(withoutFavorite(now, f));
  try {
    take(await api.post<unknown>("/api/favorites/remove", { kind: f.kind, ref: f.ref }));
  } catch (e) {
    toast(errorText(e), "error");
    void refreshFavorites();
  }
}

export function isFavorite(list: readonly Favorite[], f: { kind: string; ref: string }): boolean {
  const id = favoriteId(f);
  return list.some((x) => favoriteId(x) === id);
}

/**
 * Whether a chat is among the favorites. Until they are read (and on a hub from before them) `pinned` answers: the
 * chat is pinned, or is the default agent or the always-on companion.
 */
export function chatIsFavorite(list: readonly Favorite[] | null, f: { kind: FavoriteKind; ref: string }, pinned: boolean): boolean {
  return list ? isFavorite(list, f) : pinned;
}

/**
 * A chat's "Add to favorites" / "Remove from favorites". On a hub from before the favorites it is the chat's own pin
 * (`pin`).
 */
export function toggleChatFavorite(list: readonly Favorite[] | null, f: { kind: FavoriteKind; ref: string }, on: boolean, pin: () => void): void {
  if (!list) pin();
  else if (on) void setFavorite(f, list);
  else void removeFavorite(f, list);
}
