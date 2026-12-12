import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/** A browser's storage, as much of it as drafts use. */
function storage(): Storage {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), clear: () => m.clear() } as unknown as Storage;
}

const page = new EventTarget();
vi.stubGlobal("window", page);
vi.stubGlobal("localStorage", storage());
vi.stubGlobal("sessionStorage", storage());
afterAll(() => vi.unstubAllGlobals());

async function fresh() {
  vi.resetModules();
  return import("./drafts");
}

describe("drafts", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it("are there after the app starts again", async () => {
    const a = await fresh();
    a.keepDraft("c_1", "half a thought");
    expect(JSON.parse(localStorage.getItem("ob.drafts")!)).toEqual({ c_1: "half a thought" });
    const b = await fresh();
    expect(b.draftOf("c_1")).toBe("half a thought");
    b.keepDraft("c_1", "");
    expect(localStorage.getItem("ob.drafts")).toBeNull();
  });

  it("take over one kept for the tab only by an older version", async () => {
    sessionStorage.setItem("ob.drafts", JSON.stringify({ c_2: "typed before the update" }));
    const d = await fresh();
    expect(d.draftOf("c_2")).toBe("typed before the update");
    d.keepDraft("c_3", "more");
    expect(sessionStorage.getItem("ob.drafts")).toBeNull();
    expect(JSON.parse(localStorage.getItem("ob.drafts")!)).toEqual({ c_2: "typed before the update", c_3: "more" });
  });

  it("follow what another window typed, and are forgotten on signing out", async () => {
    const d = await fresh();
    page.dispatchEvent(Object.assign(new Event("storage"), { key: "ob.drafts", newValue: JSON.stringify({ c_4: "from the other window" }) }));
    expect(d.draftOf("c_4")).toBe("from the other window");
    d.keepDraft("c_5", "mine");
    d.forgetDrafts();
    expect(d.drafts.get()).toEqual({});
    expect(localStorage.getItem("ob.drafts")).toBeNull();
  });
});
