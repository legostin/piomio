// The person's favorites: one ordered list of what they keep at the top of the side column (shared/src/favorites.ts),
// in the settings table (key "favorites"), which every replica of a cluster shares.
//
// The chats in it are also pinned the way they were before there were favorites (agents-state.ts, groups-state.ts,
// feeds.ts): the phone app and the pin tools read and write those lists. So a read never trusts the kept list alone:
// it is made to agree with the pinned lists each time (and writes nothing: a standby replica reads too), and a change
// here writes the pinned lists back in the favorites' order.

import {
  FAVORITE_CHAT_KINDS,
  favoriteId,
  pinsAmong,
  readFavorites,
  reconcileFavorites,
  seedFavorites,
  withFavorite,
  withoutFavorite,
  type AvatarColor,
  type Favorite,
  type FavoriteChatKind,
  type FavoriteKind,
  type FavoritePins,
} from "@piomio/shared";

const KEY = "favorites";

export interface FavoritesDeps {
  settings: { getKey<T>(key: string, fallback: T): T; setKey(key: string, value: unknown): void };
  /** A kind's pinned chats, in their order. */
  pins(kind: FavoriteChatKind): string[];
  /** Makes a kind's pinned list this one; whoever shows those chats hears of it. */
  setPins(kind: FavoriteChatKind, ids: string[]): void;
  /** Whether the thing is still there (an agent, a page, a project…). */
  exists(f: Favorite): boolean;
  /** The faces that led the column before the person had favorites: the default agent, then the companion if any. */
  lead(): string[];
}

export interface FavoriteInput {
  kind: FavoriteKind;
  ref: string;
  /** null: back to the thing's own picture. */
  icon?: string | null;
  color?: AvatarColor | null;
  /** Its place in the list, 0 first; unset keeps a favorite where it is and puts a new one at the end. */
  at?: number;
}

export class Favorites {
  private d: FavoritesDeps;

  constructor(d: FavoritesDeps) {
    this.d = d;
  }

  private pins(): FavoritePins {
    return { agent: this.d.pins("agent"), group: this.d.pins("group"), channel: this.d.pins("channel") };
  }

  /** The favorites now, in their order. Writes nothing. */
  list(): Favorite[] {
    const kept = this.d.settings.getKey<{ items?: unknown } | null>(KEY, null);
    const exists = (f: Favorite) => this.d.exists(f);
    if (!kept) return seedFavorites(this.pins(), this.d.lead(), exists);
    return reconcileFavorites(readFavorites(kept.items), this.pins(), exists);
  }

  /**
   * A chat was pinned or unpinned by its own menu or tool: the kept list takes it now, so that one unpinned and pinned
   * again comes in at the end, not at the place it once had. Nothing is kept before the person's first change here.
   */
  settle(): void {
    const kept = this.d.settings.getKey<{ items?: unknown } | null>(KEY, null);
    if (!kept) return;
    const now = this.list();
    if (JSON.stringify(now) !== JSON.stringify(readFavorites(kept.items))) this.d.settings.setKey(KEY, { items: now });
  }

  /**
   * Before a chat's first pin on a hub with no favorites: the list is kept from here, so that the pinned chat alone
   * is the first favorite, as one added in the column is. (What was pinned before the favorites came stands behind
   * the default agent, as the column showed it then: `list`.)
   */
  begin(): void {
    if (!this.d.settings.getKey<object | null>(KEY, null) && !this.list().length) this.d.settings.setKey(KEY, { items: [] });
  }

  has(f: { kind: string; ref: string }): boolean {
    const id = favoriteId(f);
    return this.list().some((x) => favoriteId(x) === id);
  }

  /** Adds the favorite, or changes its look or its place. */
  set(input: FavoriteInput): Favorite[] {
    return this.save(withFavorite(this.list(), input, input.at));
  }

  remove(f: { kind: string; ref: string }): Favorite[] {
    return this.save(withoutFavorite(this.list(), f));
  }

  private save(items: Favorite[]): Favorite[] {
    this.d.settings.setKey(KEY, { items });
    for (const kind of FAVORITE_CHAT_KINDS) {
      const want = pinsAmong(items, kind);
      if (want.join("\n") !== this.d.pins(kind).join("\n")) this.d.setPins(kind, want);
    }
    return items;
  }
}
