// The hub's short record of the plain banners it said, for a desktop app's page that was away: bounded by count and
// by age, and without what was taken down since.
import { describe, expect, it } from "vitest";
import type { DeskBanner } from "@piomio/shared";
import { RECENT_BANNERS_MAX, RECENT_BANNERS_MS, RecentBanners } from "../src/desk-banners.ts";

const banner = (id: string): DeskBanner => ({ id, title: "Coder", body: `About ${id}`, path: "/agent/coder", silent: false });
const ids = (r: RecentBanners) => r.list().map((b) => b.id);

describe("the plain banners a page may catch up on", () => {
  it("keeps what was said, the oldest first, as it was said", () => {
    const r = new RecentBanners();
    expect(r.list()).toEqual([]);
    r.add(banner("m_1"));
    r.add({ ...banner("n_1"), agent: "Coder", silent: true });
    expect(r.list()).toEqual([banner("m_1"), { ...banner("n_1"), agent: "Coder", silent: true }]);
  });

  it("drops what was taken down", () => {
    const r = new RecentBanners();
    for (const id of ["m_1", "m_2", "m_3"]) r.add(banner(id));
    r.forget(["m_2", "never-said"]);
    expect(ids(r)).toEqual(["m_1", "m_3"]);
    r.forget([]);
    r.forget(["m_1", "m_3"]);
    expect(ids(r)).toEqual([]);
  });

  it("drops what is older than a quarter of an hour", () => {
    let now = 1_000_000;
    const r = new RecentBanners({ now: () => now });
    r.add(banner("m_1"));
    now += RECENT_BANNERS_MS - 1000;
    r.add(banner("m_2"));
    expect(ids(r)).toEqual(["m_1", "m_2"]);
    now += 1000;
    expect(ids(r)).toEqual(["m_2"]);
    now += RECENT_BANNERS_MS;
    expect(ids(r)).toEqual([]);
    expect(RECENT_BANNERS_MS).toBe(15 * 60_000);
  });

  it("keeps the newest fifty", () => {
    const r = new RecentBanners();
    for (let i = 0; i < RECENT_BANNERS_MAX + 5; i++) r.add(banner(`m_${i}`));
    expect(ids(r)).toHaveLength(50);
    expect(ids(r)[0]).toBe("m_5");
    expect(ids(r).at(-1)).toBe("m_54");
  });

  it("holds a banner said twice once, as the newest", () => {
    let now = 0;
    const r = new RecentBanners({ max: 3, now: () => now });
    for (const id of ["m_1", "m_2"]) r.add(banner(id));
    now = RECENT_BANNERS_MS - 1;
    r.add({ ...banner("m_1"), body: "Said again" });
    expect(r.list()).toEqual([banner("m_2"), { ...banner("m_1"), body: "Said again" }]);
    // Its time counts from the last saying.
    now = RECENT_BANNERS_MS + 1;
    expect(ids(r)).toEqual(["m_1"]);
  });
});
