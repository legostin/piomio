import { describe, expect, it } from "vitest";
import { HubLinks } from "../src/hub-links.ts";

class FakeLink {
  url: string;
  state = "idle";
  constructor(url: string) {
    this.url = url;
  }
  start(): void {
    this.state = "connecting";
  }
  async stop(): Promise<void> {
    this.state = "stopped";
  }
}

function links(main = "http://127.0.0.1:41780") {
  const made: FakeLink[] = [];
  const l = new HubLinks(main, (url) => {
    const c = new FakeLink(url);
    made.push(c);
    return c;
  });
  return { l, made, byUrl: (u: string) => made.find((c) => c.url === u)! };
}

describe("a machine's connections to the hub's other replicas", () => {
  it("connects to each listed replica once, and never twice to its own hub", () => {
    const { l, made } = links();
    l.set(["http://127.0.0.1:41780/", "https://vps.example.ts.net", "https://vps.example.ts.net/"]);
    l.set(["https://vps.example.ts.net"]);
    expect(made.map((c) => c.url)).toEqual(["https://vps.example.ts.net"]);
    expect(made[0].state).toBe("connecting");
    expect(l.urls()).toEqual(["https://vps.example.ts.net"]);
  });

  it("stops knocking at an address the hub no longer lists", () => {
    // A replica that started before its link was up listed its own localhost for a moment (2026-11-17).
    const { l, byUrl } = links();
    l.set(["http://localhost:8080", "https://mac.example.ts.net"]);
    l.set(["https://vps.example.ts.net", "https://mac.example.ts.net"]);
    expect(byUrl("http://localhost:8080").state).toBe("stopped");
    expect(l.urls()).toEqual(["https://mac.example.ts.net", "https://vps.example.ts.net"]);
  });

  it("keeps a connection that works even when the list leaves it out", () => {
    const { l, byUrl } = links();
    l.set(["https://old.example.ts.net"]);
    byUrl("https://old.example.ts.net").state = "online";
    l.set(["https://new.example.ts.net"]);
    expect(byUrl("https://old.example.ts.net").state).toBe("online");
    expect(l.urls()).toEqual(["https://old.example.ts.net", "https://new.example.ts.net"]);
  });

  it("keeps what it has when the hub sends no list", () => {
    const { l, byUrl } = links();
    l.set(["https://vps.example.ts.net"]);
    l.set([]);
    expect(byUrl("https://vps.example.ts.net").state).toBe("connecting");
  });

  it("stops them all", async () => {
    const { l, made } = links();
    l.set(["https://a.example.ts.net", "https://b.example.ts.net"]);
    await l.stop();
    expect(made.map((c) => c.state)).toEqual(["stopped", "stopped"]);
    expect(l.urls()).toEqual([]);
  });
});

describe("the replicas a machine links to besides its main one", () => {
  const mac = "https://piomio.example.ts.net";
  const vps = "https://piomio-vps.example.ts.net";
  const owners = { [mac]: "rep_mac", [vps]: "rep_vps" };

  it("leaves out the hub the main link already reaches", () => {
    // 2026-12: the Mac's own node (main link 127.0.0.1) dialled its own hub's tailnet name too, for ever.
    const { l } = links();
    l.mainReached("rep_mac");
    l.set([mac, vps], owners);
    expect(l.urls()).toEqual([vps]);
  });

  it("keeps them all while it is not known which hub that is", () => {
    const a = links();
    a.l.set([mac, vps], owners);
    expect(a.l.urls()).toEqual([mac, vps]);
    const b = links();
    b.l.mainReached("rep_mac");
    b.l.set([mac, vps]);
    expect(b.l.urls()).toEqual([mac, vps]);
  });

  it("links to the leader again once the main link no longer reaches it", () => {
    // 2026-12-14: the Mac's own node went through its standby hub to the VPS leader, so it left the VPS out; the Mac
    // hub, back from a sleep, then took the node itself while it stood by (no setup comes from a standby), and the
    // leader saw this computer offline for 16 h.
    const { l, made } = links();
    l.mainReached("rep_mac");
    l.set([mac, vps], owners);
    l.mainReached("rep_vps");
    l.set([mac, vps], owners);
    expect(l.urls()).toEqual([mac]);
    l.mainReached("rep_mac");
    expect(l.urls()).toEqual([vps]);
    expect(made.filter((c) => c.url === vps).at(-1)!.state).toBe("connecting");
  });

  it("starts again a link that stopped as a second one to the main link's hub, once the main link reaches another", () => {
    // Its own challenge named the hub the main link reached then (client.ts onHub): it stopped for good.
    const { l, made } = links();
    l.set([vps]);
    made[0].state = "stopped";
    l.set([vps]);
    expect(made).toHaveLength(1);
    l.mainReached("rep_mac");
    expect(made).toHaveLength(2);
    expect(made[1].url).toBe(vps);
    expect(made[1].state).toBe("connecting");
    expect(l.urls()).toEqual([vps]);
  });

  it("keeps a working link to the hub the main link now reaches too", () => {
    // The hub refuses the second of two links (4409): the one that works stays.
    const { l, byUrl } = links();
    l.mainReached("rep_mac");
    l.set([mac, vps], owners);
    byUrl(vps).state = "online";
    l.mainReached("rep_vps");
    expect(byUrl(vps).state).toBe("online");
    expect(l.urls()).toEqual([vps, mac]);
  });
});
