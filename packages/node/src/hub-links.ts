// A machine's connections to the hub's other replicas: one to each address the hub lists (node.setup `hubs`), so
// whichever replica leads finds this machine at once. The list changes: a replica's link comes up after it started,
// a replica is removed. An address that left the list is dropped unless its connection works, or the machine would
// knock at it every minute for as long as it runs.
//
// None goes to the hub the main link reaches now (its challenge names it): a second link there would only fight the
// first, or fail for ever on a name this computer cannot resolve. Which hub that is changes: the main link of a hub
// replica's own computer goes to its replica, which hands it on to the leader while it stands by, or keeps it while it
// reaches none. So the whole list is kept, and the links follow the main link: one left out (or one that stopped itself
// as a second link to that hub) comes back when the main link reaches another hub.

export interface HubLink {
  state: string;
  start(): void;
  stop(): Promise<void> | void;
}

const norm = (u: string) => u.replace(/\/+$/, "");

export class HubLinks<C extends HubLink> {
  private main: string;
  private make: (url: string) => C;
  private others = new Map<string, C>();
  /** Every replica's address as the hub listed them last, and whose each one is (a replica's id). */
  private listed: string[] = [];
  private owners: Record<string, string> = {};
  /** The hub the main link reached last. */
  private mainHub?: string;

  /** `main`: the hub this machine paired with, which has a connection of its own. */
  constructor(main: string, make: (url: string) => C) {
    this.main = norm(main);
    this.make = make;
  }

  /**
   * The replicas' addresses as the hub lists them now, and whose each one is. No list (an older hub, a hub of one)
   * changes nothing.
   */
  set(urls: string[], owners?: Record<string, string>): void {
    if (!urls.length) return;
    this.listed = [...new Set(urls.map(norm))];
    this.owners = Object.fromEntries(Object.entries(owners ?? {}).map(([u, id]) => [norm(u), id]));
    this.apply(false);
  }

  /** The main link reached `hubId` (its challenge): a link left out for the hub it reached before comes back. */
  mainReached(hubId: string): void {
    if (hubId === this.mainHub) return;
    this.mainHub = hubId;
    this.apply(true);
  }

  urls(): string[] {
    return [...this.others.keys()];
  }

  async stop(): Promise<void> {
    const all = [...this.others.values()];
    this.others.clear();
    await Promise.all(all.map((c) => c.stop()));
  }

  /** `revive`: the main link moved, so a link that stopped itself as a second link to its hub may work now. */
  private apply(revive: boolean): void {
    const want = new Set(this.listed.filter((u) => u !== this.main && !(this.mainHub && this.owners[u] === this.mainHub)));
    for (const [u, c] of this.others) {
      if (c.state === "online") continue;
      if (want.has(u) && !(revive && c.state === "stopped")) continue;
      this.others.delete(u);
      void c.stop();
    }
    for (const u of want) {
      if (this.others.has(u)) continue;
      const c = this.make(u);
      this.others.set(u, c);
      c.start();
    }
  }
}
