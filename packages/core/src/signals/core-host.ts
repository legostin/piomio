// The trigger engine's host in core (host.ts): plugin_kv under "triggers" for its storage (where the plugin kept it),
// core's own calls, the hub bus, the tool registry (tools named trigger_*, owned by "triggers" as the plugin's were),
// the hub's two trigger settings (settings.ts), and page loads through the egress proxy. Its pipeline reaches the
// agents' read tools through the gateway, the quick model, and a fetch of its own per script run through the egress
// proxy. Triggers are part of the hub: it starts the engine while it leads (unless PIOMIO_PLUGINS is "none") and stops
// it when it stands down. The Triggers card the plugin had is not needed; what it saved is carried over once, and a
// card the person had turned off leaves each trigger off.

import type { CoreMethod, ToolResult } from "@piomio/shared";
import type { QuickModel } from "../bare-ask.ts";
import type { EventBus } from "../bus.ts";
import { json, tx, type Db } from "../db.ts";
import type { EgressProxy } from "../egress.ts";
import { hubLocale, tFor } from "../i18n.ts";
import { pluginKv, type PluginKv } from "../plugins/kv.ts";
import { TRIGGERS_WATCH_TIMEOUT, type CoreSettings } from "../settings.ts";
import type { ToolGateway } from "../tools/gateway.ts";
import type { ToolRegistry } from "../tools/registry.ts";
import { INITIAL_OFF, type TriggerEngine } from "./engine.ts";
import type { FetchLike, PipelineServices, TriggerHost, TriggerHttpRequest, TriggerHttpResponse } from "./host.ts";
import { startTriggers } from "./index.ts";
import { proxiedGet } from "./net.ts";
import type { DeliverOptions } from "./pipeline.ts";
import { gatewayReads } from "./pio.ts";
import type { SignalSources } from "./sources.ts";
import { migrateRunLists, sqlStore, type NoteQuery, type NoteRow, type TriggerStore } from "./store.ts";
import type { RunReason, Signal, Trigger, TriggerRun } from "./types.ts";
import { pipelineStreams } from "../streams/pio.ts";
import type { Streams } from "../streams/store.ts";

/** The triggers plugin's id, which the engine keeps: its storage, its tools' owner, its webhook addresses (/hooks/triggers/…) and its UI events carry it. */
export const TRIGGERS_ID = "triggers";
/** Its tools are named trigger_<name>, as the plugin's were (manifest toolPrefix "trigger"). */
const TOOL_PREFIX = "trigger";
/** The meta key that records the Triggers card's saved settings were carried over into the hub settings. */
export const TRIGGERS_CARRIED = "triggers.settings_carried";

/** The hub settings the engine reads. */
export type TriggerSettings = Pick<CoreSettings, "triggersAllowPrivateUrls" | "triggersWatchTimeoutSec">;

export interface CoreTriggersDeps {
  db: Db;
  bus: EventBus;
  tools: ToolRegistry;
  /** Whether the engine should run now: the hub leads and its plugin filter is not "none" (app.ts). Unset: always. */
  wanted?: () => boolean;
  /** The hub settings (settings.ts): read at each start, written once by the card's carry-over, heard when they change. */
  settings: {
    get(): TriggerSettings;
    update(patch: Partial<TriggerSettings>): void;
    /** Hear a change of these settings; returns the way to stop hearing it. */
    onChange(cb: () => void): () => void;
  };
  /** Core calls as a plugin makes them (core-call.ts), on behalf of "triggers". */
  coreCall: (pluginId: string, method: CoreMethod, params: unknown) => Promise<unknown>;
  hubUrl: string;
  /**
   * How the watch loads pages (net.ts proxiedGet); unset: the global fetch. Made afresh on every start; `release` is
   * called when that start's engine stops (its egress token is revoked, its connections closed).
   */
  fetch?: () => { fetch: FetchLike; release?(): void };
  /** A trigger's script reads with its agent's tools through this (ToolGateway.callRead); unset: it reads nothing. */
  gateway?: Pick<ToolGateway, "callRead">;
  /** The quick model of triage and pio.llm.ask (bare-ask.ts); unset: unavailable. */
  quick?: QuickModel;
  /** The hub's data streams, for pio.streams; unset: a script's stream calls are refused. */
  streams?: Streams;
  /**
   * The egress proxy a script's fetches go through, and its port on loopback: each run gets a token of its own (owner
   * trigger:<id>, allowlist the trigger's hosts, no session context), revoked when the run ends. Unset: no fetches.
   */
  egress?: { proxy: Pick<EgressProxy, "issueToken" | "revoke">; port: number };
  /** The vault: a webhook's signing secret is read from it (`vault.access`, actor trigger:<id>, for its agent). Unset: signed webhooks answer 503. */
  vault?: { access(ref: string, req: { actor: string; agentId?: string }): Record<string, string> };
  /**
   * The signal sources beyond core's own (sources.ts): trigger_sources lists them, the engine syncs their plugin
   * subscriptions. They start with the engine and stop with it. Unset: only core's four.
   */
  sources?: Pick<SignalSources, "list" | "sync" | "start" | "stop"> & Partial<Pick<SignalSources, "check" | "refused">>;
  /** Why an agent cannot run a skill's script with no model (TriggerHost.skillScript); unset: not checked. */
  skillScript?: (name: string) => string | undefined;
  /** The computers a skill belongs to, as triggers name computers (TriggerHost.skillMachines); unset: no skill is bound. */
  skillMachines?: (name: string) => string[];
  /** A project a trigger's runs start tasks on (TriggerHost.project); unset: triggers take no project. */
  project?: TriggerHost["project"];
  /** Quiet news of a failing trigger (TriggerHost.news); unset: nothing is written. */
  news?: TriggerHost["news"];
  /** The engine's boot ended (its catch-ups ran) and it still runs: once for each start that got that far. */
  onBooted?: () => void;
}

/** What one start registered: released together, so a stop during a start takes back exactly that start's. */
interface Session {
  offs: Array<() => void>;
  toolNames: string[];
  handler?: (req: TriggerHttpRequest) => Promise<TriggerHttpResponse> | TriggerHttpResponse;
  /** The session's guarded store (refused once closed). */
  store?: TriggerStore;
  /**
   * Released: what its engine still does (a page load in flight, a stale start, a boot on the next turn) goes nowhere,
   * as it did when a stopped plugin's process was gone. Storage and core calls reject, UI events and logs are dropped.
   */
  closed: boolean;
  /** Script runs' egress tokens not yet let go: they go with the session. */
  nets: Set<() => void>;
}

/** What a released session's storage and core calls reject with (the plugin's closed RPC peer did the same). */
const STOPPED = "the trigger engine was stopped";

export class CoreTriggers {
  engine?: TriggerEngine;
  private d: CoreTriggersDeps;
  private starting?: Promise<void>;
  /** Bumped by stop(): a start that finds it changed was stopped while it ran. */
  private gen = 0;
  private startGen = 0;
  private session?: Session;

  constructor(d: CoreTriggersDeps) {
    this.d = d;
  }

  /** The hub wants it running: it leads and PIOMIO_PLUGINS is not "none". No Triggers card is needed. */
  wanted(): boolean {
    return this.d.wanted?.() ?? true;
  }

  /** Start the engine when it should run and does not; a call while it starts waits for that start. */
  start(): Promise<void> {
    // Whether or not it runs (so Settings shows them): what the card left moves into the hub, once, before the engine
    // reads its triggers. A paused card that could not be carried over keeps the engine from starting until it is.
    if (!this.carryOver()) return Promise.reject(new Error("the Triggers card's pause was not carried over"));
    if (this.engine || !this.wanted()) return this.starting ?? Promise.resolve();
    // A start still running after a stop() is stale: the new one waits for it to take its registrations back.
    if (this.starting && this.startGen === this.gen) return this.starting;
    const prev = this.starting;
    const gen = this.gen;
    const s: Session = { offs: [], toolNames: [], closed: false, nets: new Set() };
    const p: Promise<void> = (async () => {
      await prev?.catch(() => {});
      if (this.gen !== gen) return;
      this.session = s;
      try {
        const store = this.store(s);
        s.store = store;
        // The run lists the plugin kept in storage move into the journal, once, before the engine reads them.
        migrateRunLists(pluginKv(this.d.db, TRIGGERS_ID), store, {
          atomically: (fn) => tx(this.d.db, fn),
          warn: (m) => console.warn(`[piomio] triggers warn: ${m}`),
        });
        const engine = await startTriggers(this.host(s, store), {
          onBooted: (e) => {
            if (this.engine === e) this.d.onBooted?.();
          },
        });
        if (this.gen !== gen) {
          engine.stop();
          this.release(s);
          return;
        }
        this.engine = engine;
        // Before the engine's boot (on the next turn), which syncs the subscriptions again.
        this.d.sources?.start();
      } catch (e) {
        this.release(s);
        if (this.session === s) this.session = undefined;
        // Stopped while it started: its calls were cut off, which is no failure to start.
        if (this.gen !== gen) return;
        throw e;
      }
    })();
    this.starting = p;
    this.startGen = gen;
    const clear = () => {
      if (this.starting === p) this.starting = undefined;
    };
    p.then(clear, clear);
    return p;
  }

  /** The engine runs and its boot is over: what was missed while the hub was away has had its catch-up. */
  booted(): boolean {
    return !!this.engine?.ready();
  }

  /** Stop it: its timers, its tools, its bus and settings listeners, its HTTP. A start in flight is stopped too. */
  stop(): void {
    this.gen++;
    // Its sources first: no plugin subscription and no signal outlives the engine.
    this.d.sources?.stop();
    this.engine?.stop();
    this.engine = undefined;
    if (this.session) this.release(this.session);
    this.session = undefined;
  }

  /**
   * What the Triggers card left (its plugins row, which an older hub wrote and this one leaves in place) into the hub,
   * once: recorded in meta (replicated, as plugin_kv is), so a later change is never overwritten and a replica that
   * leads later does not do it again. Its saved settings go into the hub settings; what it did not save, or saved in a
   * form the engine would not have used, stays as the hub has it. A card the person had turned off kept every trigger
   * from running: each one is turned off instead, in the same step as the record and before the engine reads them, and
   * the person is told once of those this turned off (none: nothing to tell). A failure is retried next start; false when the card's pause may not have been carried
   * over, and the engine must not start (it would run what the person had paused).
   */
  private carryOver(): boolean {
    const db = this.d.db;
    let paused: boolean | undefined;
    try {
      if (db.prepare("select 1 from meta where key = ?").get(TRIGGERS_CARRIED)) return true;
      const row = db.prepare("select enabled, settings from plugins where id = ?").get(TRIGGERS_ID) as { enabled: number; settings: string | null } | undefined;
      paused = !!row && !row.enabled;
      const card = json<unknown>(row?.settings, {});
      const patch = cardSettings(card && typeof card === "object" ? (card as Record<string, unknown>) : {});
      const now = this.d.settings.get();
      const changed = Object.fromEntries(Object.entries(patch).filter(([k, v]) => now[k as keyof TriggerSettings] !== v)) as Partial<TriggerSettings>;
      if (Object.keys(changed).length) this.d.settings.update(changed);
      const off = tx(db, () => {
        const out = paused ? pauseAll(pluginKv(db, TRIGGERS_ID)) : undefined;
        db.prepare("insert into meta(key, value) values (?, ?) on conflict(key) do update set value = excluded.value").run(TRIGGERS_CARRIED, new Date().toISOString());
        return out;
      });
      if (off?.count) this.tellPaused(off);
      return true;
    } catch (e: any) {
      console.warn(`[piomio] triggers warn: what the Triggers card left was not carried over: ${e?.message ?? e}`);
      // A card that was on starts as before; one that was off, or a row that could not be read, waits for the next start.
      return paused === false;
    }
  }

  /** The person hears once, in the hub language, that the triggers the pause held are each off now and how to turn them on. */
  private tellPaused(off: { count: number; example: string | undefined }): void {
    const t = tFor(hubLocale());
    void this.d
      .coreCall(TRIGGERS_ID, "notify", {
        level: "notify",
        title: t("triggers.notify.paused.title", { n: off.count }),
        body: t("triggers.notify.paused.body", { n: off.count, example: off.example ?? "" }),
      })
      .catch((e: any) => console.warn(`[piomio] triggers warn: notify failed: ${e?.message ?? e}`));
  }

  /** An agent's notes (store.ts), for the turns' `[Signals]` block; none while the engine does not run. */
  notes(q: NoteQuery): NoteRow[] {
    const s = this.session;
    if (!this.engine || !s || s.closed || !s.store) return [];
    try {
      return s.store.notes(q);
    } catch {
      return [];
    }
  }

  /**
   * Signals from a source (sources.ts) for one trigger, into the pipeline's arrival-time intake (match, dedup, flood
   * count, then the trigger's queue or batch): undefined while the engine does not run, or the trigger is gone or off.
   */
  async deliver(triggerId: string, signals: Signal[], reason: RunReason, o: Pick<DeliverOptions, "via"> = {}): Promise<TriggerRun | undefined> {
    const e = this.engine;
    const s = this.session;
    if (!e || !s || s.closed) return undefined;
    const t = e.get(triggerId);
    if (!t?.enabled) return undefined;
    return e.pipeline.deliver(t, signals, reason, o.via ? { via: o.via } : {});
  }

  /** Its HTTP API (/api/triggers/*, and the old plugin's address /api/plugins/triggers/http/*) and webhooks (/hooks/triggers/*): 404 while it does not run. */
  async http(req: TriggerHttpRequest): Promise<TriggerHttpResponse> {
    const handler = this.engine ? this.session?.handler : undefined;
    if (!handler) return { status: 404, body: { error: "not found" } };
    return handler(req);
  }

  private release(s: Session): void {
    s.closed = true;
    for (const off of s.offs.splice(0)) off();
    for (const name of s.toolNames.splice(0)) this.d.tools.unregister(name, TRIGGERS_ID);
    for (const release of [...s.nets]) release();
    s.handler = undefined;
  }

  /** The journal, notes and script state on the hub's database; refused once the session is closed, as `storage` is. */
  private store(s: Session): TriggerStore {
    const inner = sqlStore(this.d.db);
    const guard =
      <A extends unknown[], R>(fn: (...a: A) => R) =>
      (...a: A): R => {
        if (s.closed) throw new Error(STOPPED);
        return fn(...a);
      };
    return {
      runs: guard(inner.runs),
      run: guard(inner.run),
      addRun: guard(inner.addRun),
      signal: guard(inner.signal),
      recentSignals: guard(inner.recentSignals),
      dropRuns: guard(inner.dropRuns),
      addNote: guard(inner.addNote),
      notes: guard(inner.notes),
      stateGet: guard(inner.stateGet),
      stateSet: guard(inner.stateSet),
      stateDelete: guard(inner.stateDelete),
      dropState: guard(inner.dropState),
      stateBytes: guard(inner.stateBytes),
    };
  }

  private host(s: Session, store: TriggerStore): TriggerHost {
    const d = this.d;
    const kv = pluginKv(d.db, TRIGGERS_ID);
    // As the plugin's logs were: debug and info stay quiet, what went wrong reaches the hub's console.
    const say =
      (level: "warn" | "error") =>
      (...a: unknown[]) =>
        s.closed ? undefined : console[level](`[piomio] triggers ${level}: ${a.map(String).join(" ")}`);
    /** Run `fn` while the session is open; a call that was in flight when it closed has its answer dropped. */
    const open = async <T>(fn: () => T | Promise<T>, settle = false): Promise<T> => {
      if (s.closed) throw new Error(STOPPED);
      const out = await fn();
      if (settle && s.closed) throw new Error(STOPPED);
      return out;
    };
    /** A listener added after the release is taken back at once. */
    const keep = (off: () => void) => void (s.closed ? off() : s.offs.push(off));
    const net = d.fetch?.();
    if (net?.release) keep(net.release);
    const fetch = net?.fetch;
    const pipeline: PipelineServices = {
      callRead: (as, name, input) =>
        open(async () => {
          if (!d.gateway) {
            const result: ToolResult = { content: [{ type: "text", text: `Tool ${name} is not available to triggers on this hub` }], isError: true, _meta: { status: "denied" } };
            return { result, source: false };
          }
          return gatewayReads(d.gateway, as)(name, input);
        }, true),
      fetchFor: (triggerId, hosts) => {
        if (s.closed) throw new Error(STOPPED);
        const egress = d.egress;
        if (!egress) return { fetch: () => Promise.reject(new Error("pio.fetch is not available on this hub")), release() {} };
        // No NetworkContext: nothing in an unattended script's run may raise a network card (hub_network_request).
        const token = egress.proxy.issueToken(`trigger:${triggerId}`, [...hosts]);
        const get = proxiedGet(`http://${token}:x@127.0.0.1:${egress.port}`);
        const release = () => {
          if (!s.nets.delete(release)) return;
          egress.proxy.revoke(token);
          get.close();
        };
        s.nets.add(release);
        return { fetch: (url, init) => open(() => get(url, init)), release };
      },
      quick: {
        ask: (prompt, o) => open(() => (d.quick ? d.quick.ask(prompt, o) : Promise.reject(new Error("no quick model on this hub"))), true),
      },
      ...(d.streams ? { streams: pipelineStreams(d.streams) } : {}),
    };
    // The hub settings under the names the engine reads (engine.ts readEngineSettings), as the card's form had them.
    const engineSettings = () => {
      const hs = d.settings.get();
      return { allowPrivateUrls: hs.triggersAllowPrivateUrls, watchTimeoutSec: hs.triggersWatchTimeoutSec };
    };
    return {
      pluginId: TRIGGERS_ID,
      hubUrl: d.hubUrl,
      settings: engineSettings(),
      onSettingsChange: (cb) => keep(d.settings.onChange(() => void (s.closed || cb(engineSettings())))),
      i18n: { locale: hubLocale, t: (key, params, locale) => tFor(locale ?? hubLocale())(`triggers.${key}`, params) },
      log: { debug() {}, info() {}, warn: say("warn"), error: say("error") },
      tools: {
        register: (r) => {
          if (s.closed) return;
          const { handler, name: short, fullName, effectOf, describe, ...spec } = r;
          const name = fullName ?? `${TOOL_PREFIX}_${short}`;
          // As the plugin runner did: a string is the text, a throw is an error result.
          // Owned by "triggers", as the plugin's were: "always allow" and the uses counted go by the owner.
          // A call's own effect (a new script host is an outside action) and its card's text go to the registry as a
          // core tool's do.
          d.tools.register(
            { ...spec, name, owner: TRIGGERS_ID },
            async (input, ctx): Promise<ToolResult> => {
              try {
                const out = await handler(input ?? {}, ctx);
                return typeof out === "string" ? { content: [{ type: "text", text: out }] } : out;
              } catch (e: any) {
                return { content: [{ type: "text", text: `Error: ${e?.message ?? String(e)}` }], isError: true };
              }
            },
            describe,
            effectOf && ((input, ctx) => effectOf(input ?? {}, ctx)),
          );
          s.toolNames.push(name);
        },
      },
      events: { on: (name, cb) => keep(d.bus.on(name, cb)) },
      http: { handle: (h) => void (s.closed || (s.handler = h)) },
      ui: { emit: (channel, payload) => void (s.closed || d.coreCall(TRIGGERS_ID, "ui.emit", { channel, payload }).catch(() => {})) },
      storage: {
        get: (key) => open(() => (kv.get(key) ?? undefined) as any),
        set: (key, value) => open(() => kv.set(key, value)),
        delete: (key) => open(() => kv.delete(key)),
        list: (prefix) => open(() => kv.list(prefix)),
      },
      store,
      ...(d.vault ? { vault: { get: (ref: string, actor: string, agentId?: string) => open(async () => d.vault!.access(ref, { actor, ...(agentId ? { agentId } : {}) })) } } : {}),
      core: { call: (method, params) => open(() => d.coreCall(TRIGGERS_ID, method, params) as Promise<any>, true) },
      ...(fetch ? { fetch: (url, init) => open(() => fetch(url, init)) } : {}),
      ...(d.skillScript ? { skillScript: d.skillScript } : {}),
      ...(d.skillMachines ? { skillMachines: d.skillMachines } : {}),
      ...(d.project ? { project: d.project } : {}),
      // A released session's engine tells nothing more.
      ...(d.news ? { news: { tell: (n) => void (s.closed || d.news!.tell(n)), settle: (id) => void (s.closed || d.news!.settle(id)) } } : {}),
      pipeline,
      // Listed in the hub language (trigger_sources is for the model); a sync once the session closed does nothing.
      ...(d.sources
        ? {
            sources: {
              list: () => d.sources!.list(hubLocale()),
              sync: () => (s.closed ? Promise.resolve() : d.sources!.sync()),
              ...(d.sources.check ? { check: (type: string, config: Record<string, unknown>) => d.sources!.check!(type, config) } : {}),
              ...(d.sources.refused ? { refused: () => d.sources!.refused!() } : {}),
            },
          }
        : {}),
    };
  }
}

/**
 * A paused card's triggers, each turned off where the engine keeps them (it only reads them later): nothing of theirs
 * runs, catches up, answers a webhook or listens to a source until the person turns it on, and a reminder whose time
 * passed is not spent. An engine that never ran (no "initialized") makes its default review off too (engine.ts
 * INITIAL_OFF). Returns how many this step turned off (on before, off now) and the first one's name, for the note:
 * one the person had turned off, or a reminder that already fired, is not theirs to turn on again.
 */
function pauseAll(kv: PluginKv): { count: number; example: string | undefined } {
  let count = 0;
  let example: string | undefined;
  for (const { key, value } of kv.list("trigger:")) {
    // What the engine would not load (engine.ts start) is no trigger; what it would not run (enabled unset) stays.
    const t = value as Partial<Trigger> | null;
    if (!t || typeof t !== "object" || !t.id || !t.kind || t.enabled !== true) continue;
    kv.set(key, { ...t, enabled: false });
    count++;
    example ??= typeof t.name === "string" && t.name ? t.name : t.id;
  }
  if (!kv.get("initialized")) kv.set(INITIAL_OFF, true);
  return { count, example };
}

/**
 * The card's saved settings as hub settings, read the way the engine read them (engine.ts readEngineSettings): only
 * `true` allowed private addresses; a timeout of at least a second counted, at most TRIGGERS_WATCH_TIMEOUT.max. What it
 * would not have used is left out, so the hub's value stays.
 */
function cardSettings(card: Record<string, unknown>): Partial<TriggerSettings> {
  const out: Partial<TriggerSettings> = {};
  if (typeof card.allowPrivateUrls === "boolean") out.triggersAllowPrivateUrls = card.allowPrivateUrls;
  const v = card.watchTimeoutSec;
  const n = typeof v === "number" || (typeof v === "string" && v.trim()) ? Number(v) : NaN;
  // A whole number of seconds, as the hub setting is.
  if (Number.isFinite(n) && n >= TRIGGERS_WATCH_TIMEOUT.min) out.triggersWatchTimeoutSec = Math.min(Math.round(n), TRIGGERS_WATCH_TIMEOUT.max);
  return out;
}
