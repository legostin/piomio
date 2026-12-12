// The plain banners the hub said lately ("banner.show"), for a desktop app's page whose connection was away when
// they were said: events are not repeated, so the page asks for these when it is back (GET /api/banners/recent) and
// hands over the ones it has not shown. Only what is still news: a banner taken down since (its chat was read, it
// was withdrawn) is not here, nor one older than a quarter of an hour, nor more than fifty.
//
// Kept in memory, by the hub that leads: a hub that takes the lead starts with none, so what the old leader said in
// its last minutes is not caught up on (the messages stand unread in their chats all the same).

import type { DeskBanner } from "@piomio/shared";

/** How many banners are remembered, and for how long. */
export const RECENT_BANNERS_MAX = 50;
export const RECENT_BANNERS_MS = 15 * 60_000;

export class RecentBanners {
  /** The oldest first. */
  private kept: Array<{ banner: DeskBanner; at: number }> = [];
  private max: number;
  private ms: number;
  private now: () => number;

  constructor(o: { max?: number; ms?: number; now?: () => number } = {}) {
    this.max = o.max ?? RECENT_BANNERS_MAX;
    this.ms = o.ms ?? RECENT_BANNERS_MS;
    this.now = o.now ?? Date.now;
  }

  /** The hub said this banner. Said again (the same id), it is the newest, once. */
  add(banner: DeskBanner): void {
    this.forget([banner.id]);
    this.kept.push({ banner, at: this.now() });
    this.drop();
  }

  /** These banners were taken down. */
  forget(ids: readonly string[]): void {
    if (!this.kept.length || !ids.length) return;
    const gone = new Set(ids);
    this.kept = this.kept.filter((k) => !gone.has(k.banner.id));
  }

  /** What is still news, the oldest first. */
  list(): DeskBanner[] {
    this.drop();
    return this.kept.map((k) => k.banner);
  }

  private drop(): void {
    const since = this.now() - this.ms;
    const fresh = this.kept.filter((k) => k.at > since);
    this.kept = fresh.length > this.max ? fresh.slice(-this.max) : fresh;
  }
}
