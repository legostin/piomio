import { describe, expect, it, vi } from "vitest";
import type { NativeBridge, NativeEvent } from "@piomio/ui";
import { createApprovals } from "./approve";

/** The app's bridge, as far as approvals go: `say` is the app talking to the page. */
function app(reply: { ok: boolean; cancelled?: boolean } = { ok: true }) {
  const listeners: Array<(e: NativeEvent) => void> = [];
  const approve = vi.fn(async () => reply);
  const bridge = { approve, onEvent: (l: (e: NativeEvent) => void) => (listeners.push(l), () => {}) } as unknown as NativeBridge;
  return { bridge, approve, say: (e: NativeEvent) => listeners.forEach((l) => l(e)) };
}

describe("a yes on an approval card", () => {
  it("is one request to the hub in a browser", async () => {
    const post = vi.fn(async () => ({}));
    const a = createApprovals(undefined, post);
    await expect(a.approve("a1")).resolves.toBe(true);
    await expect(a.approve("a2", true)).resolves.toBe(true);
    expect(post.mock.calls).toEqual([
      ["a1", false, false],
      ["a2", true, false],
    ]);
  });

  it("is one request inside the app until the app asks for it", async () => {
    const post = vi.fn(async () => ({}));
    const { bridge, approve, say } = app();
    const a = createApprovals(bridge, post);
    await a.approve("a1");
    say({ type: "approvals", faceID: false });
    await a.approve("a2");
    expect(post).toHaveBeenCalledTimes(2);
    expect(approve).not.toHaveBeenCalled();
  });

  it("goes to the app while its Face ID switch is on, and back to the hub when it is turned off", async () => {
    const post = vi.fn(async () => ({}));
    const { bridge, approve, say } = app();
    const a = createApprovals(bridge, post);
    say({ type: "approvals", faceID: true });
    await expect(a.approve("a1")).resolves.toBe(true);
    await expect(a.approve("a2", true)).resolves.toBe(true);
    expect(approve.mock.calls).toEqual([
      ["a1", false],
      ["a2", true],
    ]);
    expect(post).not.toHaveBeenCalled();
    say({ type: "approvals", faceID: false });
    await a.approve("a3");
    expect(post.mock.calls).toEqual([["a3", false, false]]);
  });

  it("answers nothing when the person backs out of Face ID", async () => {
    const post = vi.fn(async () => ({}));
    const { bridge, say } = app({ ok: false, cancelled: true });
    const a = createApprovals(bridge, post);
    say({ type: "approvals", faceID: true });
    await expect(a.approve("a1")).resolves.toBe(false);
    expect(post).not.toHaveBeenCalled();
  });

  it("passes the app's reason on when the yes fails", async () => {
    const { bridge, approve, say } = app();
    approve.mockRejectedValueOnce(new Error("Answered"));
    const a = createApprovals(bridge, vi.fn());
    say({ type: "approvals", faceID: true });
    await expect(a.approve("a1")).rejects.toThrow("Answered");
  });
  it("lets the card's task read any site: in one request, or after the app's signed yes", async () => {
    const post = vi.fn(async () => ({}));
    const grant = vi.fn(async () => ({}));
    await createApprovals(undefined, post, grant).approve("a1", false, true);
    expect(post.mock.calls).toEqual([["a1", false, true]]);
    expect(grant).not.toHaveBeenCalled();
    const { bridge, approve, say } = app();
    const a = createApprovals(bridge, post, grant);
    say({ type: "approvals", faceID: true });
    await a.approve("a2", false, true);
    expect(approve.mock.calls).toEqual([["a2", false]]);
    expect(grant.mock.calls).toEqual([["a2"]]);
    const backedOut = app({ ok: false, cancelled: true });
    const b = createApprovals(backedOut.bridge, post, grant);
    backedOut.say({ type: "approvals", faceID: true });
    await b.approve("a3", false, true);
    expect(grant).toHaveBeenCalledTimes(1);
  });
});
