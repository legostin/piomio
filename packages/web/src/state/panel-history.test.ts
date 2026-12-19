import { describe, expect, it } from "vitest";
import { createStore } from "../lib/store";
import { syncPanelHistory, type PanelHistoryEnv, type PanelLike } from "./panel-history";

/** A browser tab's history as the panel and wouter use it: entries with a path and a state, push/replace events, Back. */
function tab(start = "/") {
  const entries: { path: string; state: unknown }[] = [{ path: start, state: null }];
  let at = 0;
  const target = new EventTarget();
  const clone = (v: unknown) => (v === undefined ? null : structuredClone(v));
  const env: PanelHistoryEnv & { path(): string; navigate(path: string, replace?: boolean): void } = {
    history: {
      get state() {
        return entries[at]!.state;
      },
      pushState(state: unknown, _: string, url?: string | URL | null) {
        entries.splice(at + 1);
        entries.push({ path: String(url ?? entries[at]!.path), state: clone(state) });
        at++;
        target.dispatchEvent(new Event("pushState"));
      },
      replaceState(state: unknown, _: string, url?: string | URL | null) {
        entries[at] = { path: String(url ?? entries[at]!.path), state: clone(state) };
        target.dispatchEvent(new Event("replaceState"));
      },
      back() {
        if (at === 0) return;
        at--;
        target.dispatchEvent(new Event("popstate"));
      },
    } as PanelHistoryEnv["history"],
    location: {
      get href() {
        return entries[at]!.path;
      },
    },
    addEventListener: (type, listener) => target.addEventListener(type, listener),
    path: () => entries[at]!.path,
    /** The router's navigation: a new entry (or the same one) with no state of its own. */
    navigate(path, replace = false) {
      if (replace) this.history.replaceState(null, "", path);
      else this.history.pushState(null, "", path);
    },
  };
  return env;
}

const closed = (p: PanelLike): PanelLike => (p.open ? { ...p, open: false } : p);

function setup(start = "/") {
  const env = tab(start);
  const panel = createStore<PanelLike>({ open: false, section: "home" });
  const steps = syncPanelHistory(panel, env, closed);
  return { env, panel, steps };
}

describe("the settings panel in the browser's history", () => {
  it("Back closes a panel opened over a chat instead of leaving the chat", () => {
    const { env, panel, steps } = setup("/");
    env.navigate("/agent/researcher");
    steps.forward({ open: true, section: "tasks" });
    env.history.back();
    expect(env.path()).toBe("/agent/researcher");
    expect(panel.get().open).toBe(false);
    env.history.back();
    expect(env.path()).toBe("/");
  });

  it("Back walks out of an item, then the section, then closes", () => {
    const { env, panel, steps } = setup("/agent/researcher");
    steps.forward({ open: true, section: "home" });
    steps.forward({ open: true, section: "agents" });
    steps.forward({ open: true, section: "agents", item: "researcher" });
    env.history.back();
    expect(panel.get()).toEqual({ open: true, section: "agents" });
    env.history.back();
    expect(panel.get()).toEqual({ open: true, section: "home" });
    env.history.back();
    expect(panel.get().open).toBe(false);
    expect(env.path()).toBe("/agent/researcher");
  });

  it("the panel's own Back and Close go back through the history, so the browser's Back does not repeat them", () => {
    const { env, panel, steps } = setup("/agent/researcher");
    steps.forward({ open: true, section: "agents" });
    steps.forward({ open: true, section: "agents", item: "researcher" });
    steps.backTo({ open: true, section: "agents" });
    expect(panel.get()).toEqual({ open: true, section: "agents" });
    steps.backTo(closed(panel.get()));
    expect(panel.get().open).toBe(false);
    env.history.back();
    expect(env.path()).toBe("/agent/researcher");
  });

  it("Back where the history has no such step stays in place and only changes the panel", () => {
    const { env, panel, steps } = setup("/");
    env.navigate("/agent/researcher");
    // Opened by its address (/tasks): that entry is the panel's, no step before it inside the panel.
    panel.set({ open: true, section: "tasks" });
    steps.backTo({ open: true, section: "home" });
    expect(panel.get()).toEqual({ open: true, section: "home" });
    expect(env.path()).toBe("/agent/researcher");
  });

  it("a page opened with the panel open keeps the panel when Back and Forward come to it", () => {
    const { env, panel, steps } = setup("/");
    steps.forward({ open: true, section: "tasks" });
    env.navigate("/tasks/t1");
    env.history.back();
    expect(env.path()).toBe("/");
    expect(panel.get()).toEqual({ open: true, section: "tasks" });
  });

  it("a section's address leaves one entry: Back from it goes to the chat it was opened over", () => {
    const { env, panel } = setup("/");
    env.navigate("/agent/researcher");
    env.navigate("/tasks");
    panel.set({ open: true, section: "tasks" });
    env.navigate("/agent/researcher", true);
    env.history.back();
    expect(env.path()).toBe("/agent/researcher");
    expect(panel.get().open).toBe(false);
  });

  it("a reload brings back the panel of the entry", () => {
    const { env, steps } = setup("/");
    steps.forward({ open: true, section: "skills" });
    const again = createStore<PanelLike>({ open: false, section: "home" });
    syncPanelHistory(again, env, closed);
    expect(again.get()).toEqual({ open: true, section: "skills" });
  });
});
