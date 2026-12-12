// Computer use: the way from the hub to the desktop app of any Mac. The hub's own computer is reached through the
// socket its app gave this process; any other through the machine that serves it (node method `computer.call`).
// Plugins call this with the core methods `computer.list` and `computer.call`.

import type { AppLink } from "@piomio/node";
import type { Computer, ComputerMethod, ComputerUse, Machine } from "@piomio/shared";
import { COMPUTER_OWN_METHODS, isComputerMethod, onMachine } from "@piomio/shared";

export interface ComputersDeps {
  /** This hub's own app, when one runs it on a Mac. */
  link?: AppLink;
  here(): string;
  computers(): Computer[];
  resolve(idOrName: string): string | undefined;
  machine(id: string): Machine | undefined;
  canonical(id: string): string;
  callMachine<T>(machine: string, method: string, params: unknown, timeoutMs: number): Promise<T>;
  /** The computers an agent is bound to (AgentDef.machines), and its name for a refusal. */
  agent(agentId: string): { name: string; machines?: string[] } | undefined;
  /** The skill a session's task follows, when that skill belongs to computers (skill_machines): its name and their ids. */
  skillOf?(sessionId: string): { name: string; machines: string[] } | undefined;
}

export interface ComputerWithUse {
  id: string;
  name: string;
  online: boolean;
  computerUse: ComputerUse;
}

const DEFAULT_MS = 30_000;
const MAX_MS = 120_000;

export class Computers {
  private d: ComputersDeps;

  constructor(d: ComputersDeps) {
    this.d = d;
  }

  /** The computers whose desktop app lets agents work in their apps, the hub's own first. */
  async list(): Promise<ComputerWithUse[]> {
    const out: ComputerWithUse[] = [];
    for (const c of this.d.computers()) {
      const via = await this.via(c);
      if (via) out.push({ id: c.id, name: c.name, online: via.online, computerUse: via.use });
    }
    return out;
  }

  /** `sessionId`: the session the call is made for; a run of a skill that belongs to computers stays on them. */
  /**
   * `own`: the caller is the hub's own computer plugin. Only it flips the person's switches, types a secret, asks the
   * person on the Mac, sends a line, or passes on the person's own hand: a permission another plugin was granted on
   * an install card does not reach that far.
   */
  async call<T>(o: { machine: string; method: string; params?: unknown; agentId?: string; sessionId?: string; timeoutMs?: number; own?: boolean }): Promise<T> {
    if (!isComputerMethod(o.method)) throw new Error(`computer.call has no method ${String(o.method)}`);
    if (!o.own) {
      if (COMPUTER_OWN_METHODS.includes(o.method)) throw new Error(`computer.call: ${o.method} is the hub's own computer plugin's alone.`);
      if (o.params && typeof o.params === "object" && "person" in o.params) throw new Error("computer.call: person is the hub's own computer plugin's to say.");
    }
    const all = this.d.computers();
    const id = this.d.resolve(String(o.machine ?? ""));
    const c = id ? all.find((x) => x.id === id) : undefined;
    if (!c) throw new Error(`No computer named "${o.machine}". Computers: ${all.map((x) => x.name).join(", ")}.`);
    const named = (machines: string[]) => machines.map((m) => all.find((x) => x.id === this.d.canonical(m === "local" ? this.d.here() : m))?.name ?? m).join(", ");
    const agent = o.agentId ? this.d.agent(o.agentId) : undefined;
    if (agent && !onMachine(c.id, agent.machines, this.d.here(), this.d.canonical)) throw new Error(`${agent.name} works only on ${named(agent.machines ?? [])}.`);
    // A skill taught in an app belongs to its Macs: what it was shown, and what its card allowed, is there.
    const skill = o.sessionId ? this.d.skillOf?.(o.sessionId) : undefined;
    if (skill && !onMachine(c.id, skill.machines, this.d.here(), this.d.canonical)) throw new Error(`The skill "${skill.name}" works only on ${named(skill.machines)}.`);
    const via = await this.via(c);
    if (!via) throw new Error(`${c.name} cannot do this: it needs the Piomio desktop app on a Mac.`);
    if (!via.online) throw new Error(`${c.name} is offline.`);
    const ms = typeof o.timeoutMs === "number" && o.timeoutMs > 0 ? Math.min(o.timeoutMs, MAX_MS) : DEFAULT_MS;
    if (via.link) return via.link.call<T>(o.method as ComputerMethod, o.params, ms);
    // A little longer than the app's own wait, so its answer (or its refusal) is what comes back.
    return this.d.callMachine<T>(via.machine!, "computer.call", { method: o.method, params: o.params ?? {}, timeoutMs: ms }, ms + 5_000);
  }

  /** How a computer's app is reached: this hub's own link, or the machine serving it that says it can. */
  private async via(c: Computer): Promise<{ link?: AppLink; machine?: string; online: boolean; use: ComputerUse } | undefined> {
    if (c.id === this.d.here() && this.d.link) {
      const use = await this.d.link.ready();
      if (use) return { link: this.d.link, online: true, use };
    }
    const served = [c.id, ...(c.aliases ?? [])].flatMap((id) => this.d.machine(id) ?? []).filter((m) => m.info?.computerUse);
    const m = served.find((x) => x.status === "online") ?? served[0];
    return m ? { machine: m.id, online: m.status === "online", use: m.info!.computerUse! } : undefined;
  }
}
