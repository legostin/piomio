// Agents learn from the person in an app of a Mac. A demonstration ("let me show you", computer_teach or the live
// view's Teach) is recorded by the desktop app on that Mac, between Start and Done on its bar; here it is asked for,
// followed (the app is only ever asked, it never calls the hub), written into the journal and told to the agent. What
// the person does in an app while an agent works there (from the live view, or at the Mac) is not kept: it rides on
// that agent's next result as a hint.

import { readFileSync } from "node:fs";
import { basename } from "node:path";
import type { ComputerApp, ComputerSpeech, ComputerStep, ComputerTeachPoll, ComputerTeachRecording } from "@piomio/shared";
import { COMPUTER_ACCESS_VERSION, COMPUTER_TEACH_VERSION } from "@piomio/shared";
import { KINDS, PERSON_MS, ToolError, type Caller, type Engine, type Host, type Session } from "./engine.ts";
import type { Journal } from "./journal.ts";
import { addStep, hintText, isAction, toMarkdown, type Recording } from "./recording.ts";

/** A Mac that stopped answering for this long has lost its demonstration (its app ends one nobody asks about). */
const LOST_MS = 2 * 60_000;
/** Done waits at most this long for the last words still being written down. */
const SPEECH_WAIT_MS = 15_000;
const MAX_SPEECH_BYTES = 8 * 1024 * 1024;
const MAX_SAY = 2000;
/** One of this plugin's tools as agents know it: an agent whose tools include it can work on a computer. */
const OWN_TOOL = "computer_app";

/** A demonstration going on, for the live view. "ask": the bar on the Mac waits for the person's Start. */
export interface TeachView {
  id: string;
  goal: string;
  scope: "task" | "step";
  machine: string;
  machineName: string;
  app: string;
  appName: string;
  state: "ask" | "on";
  steps: number;
  startedAt: number;
  speech: boolean;
}

interface Lesson extends TeachView {
  version?: string;
  /** Whom the recording goes to: the agent's chat (and its task), or the default agent's dialog. */
  agentId?: string;
  /** The person started it with the live view's Teach: the agent did not ask to be shown. */
  unasked?: boolean;
  conversationId?: string;
  sessionId?: string;
  taskId?: string;
  /** Speech still being written down. */
  writing: Set<Promise<void>>;
  /** Words the Mac no longer took (the demonstration had ended there): they go into the recording here. */
  words: Array<{ text: string; at: number }>;
}

export class Teaching {
  readonly journal: Journal;
  private engine: Engine;
  private host: Host;
  /** One demonstration per computer, by its id. */
  private lessons = new Map<string, Lesson>();
  /** The person's input from the live view since the session's last tool, by session; in another app it is no news. */
  private live = new Map<string, { app: string; steps: ComputerStep[] }>();
  /** The person's last input at the Mac (Session.personAt) that the session has already been told about. */
  private told = new Map<string, { app: string; at: number }>();
  /** Why no demonstration can start on a computer now, in words (asking.ts: a request to the person is up there). */
  busy: (machine: string) => string | undefined = () => undefined;
  /** Takes down a request to the person that is nobody's any more, before a bar goes up on that Mac (asking.ts). */
  clear: (machine: string) => Promise<void> = async () => {};
  private disposed = false;

  constructor(engine: Engine, host: Host, journal: Journal) {
    this.engine = engine;
    this.host = host;
    this.journal = journal;
    engine.showing = (machine, app) => this.in(machine, app);
  }

  dispose(): void {
    this.disposed = true;
    // The bar would stay up for two minutes more: take it down now (the Mac ends an unasked-about one by itself).
    for (const l of this.lessons.values()) void this.engine.call(l.machine, "teach.end", { how: "cancel" }, undefined, 5_000).catch(() => {});
    this.lessons.clear();
  }

  // ---------- a demonstration ----------

  /**
   * Asks the person to show a task in an app of a Mac: the bar goes up there, waiting for their Start. Refused in
   * words (before anything is asked of the Mac) when its app is too old, it is locked or not allowed, or the app is
   * closed to agents or look only.
   */
  async start(o: { app: string; machine: string; goal: string; scope?: "task" | "step"; agentId?: string; conversationId?: string; sessionId?: string; taskId?: string; unasked?: boolean }): Promise<TeachView> {
    const c = await this.engine.computer(o.machine);
    if (this.lessons.has(c.id)) throw new ToolError(`The person is already showing something on ${c.name}: wait for that recording to come.`, "busy");
    const busy = this.busy(c.id);
    if (busy) throw new ToolError(busy, "busy");
    if (c.computerUse.version < COMPUTER_TEACH_VERSION) {
      throw new ToolError(`Update the Piomio app on ${c.name}: the one there cannot record what the person shows yet. Until then, ask the person to describe the steps in words.`, "old");
    }
    const by: Caller = { agentId: o.agentId, sessionId: o.sessionId };
    return this.engine.plain(c.name, async () => {
      await this.engine.ready(c, by);
      const found = await this.engine.app(c, o.app, by);
      if (found.readOnly) throw new ToolError(`Agents only look at ${found.name}, so there is nothing to learn to do there. For a website, the person shows it in your own browser (browser_teach).`, "read-only");
      // Opened by the person or not: what is typed in a terminal or an editor may be a password, and a browser has browser_teach.
      if (found.kind) throw new ToolError(`A task in ${found.name} is not recorded (${KINDS[found.kind]}): what the person types there may be a password. For a website, the person shows it in your own browser (browser_teach); otherwise ask them to tell you the steps.`, "kind");
      const app = found.running ? found : await this.engine.call<ComputerApp>(c.id, "apps.open", { app: found.id }, by, 20_000);
      const speech = await this.host.core
        .call<{ available?: boolean }>("speech.transcribe", { check: true })
        .then((r) => !!r?.available)
        .catch(() => false);
      // The bar says who asks. A lesson the person started themselves (the live view's Teach) is asked by nobody.
      const who = o.agentId && !o.unasked ? await this.engine.agentName(o.agentId) : undefined;
      const goal = o.goal.trim().slice(0, 200);
      if (c.computerUse.version >= COMPUTER_ACCESS_VERSION) await this.clear(c.id);
      await this.engine.call<{ id: string }>(c.id, "teach.begin", { app: app.id, goal, ...(who ? { who } : {}), speech }, by, 20_000);
      const l: Lesson = {
        id: this.journal.newId(),
        goal,
        scope: o.scope === "step" ? "step" : "task",
        machine: c.id,
        machineName: c.name,
        app: app.id,
        appName: app.name,
        state: "ask",
        steps: 0,
        startedAt: this.engine.now(),
        speech,
        writing: new Set(),
        words: [],
      };
      if (app.version) l.version = app.version;
      for (const k of ["agentId", "conversationId", "sessionId", "taskId"] as const) if (o[k]) l[k] = o[k];
      if (o.unasked) l.unasked = true;
      this.lessons.set(c.id, l);
      this.host.log.info(`demonstration ${l.id} asked for on ${c.name}${l.agentId ? ` for ${l.agentId}` : ""}`);
      this.follow(l);
      this.engine.onChange();
      return view(l);
    });
  }

  /**
   * The live view's Teach, for the app a session works in. The lesson is for the agent whose chat is on the person's
   * screen (`chatAgent`, as the view says) when it can work on a computer, so the skill it saves is its own; else for
   * the agent that works in the app.
   */
  async startByPerson(s: Session, chatAgent: unknown): Promise<TeachView> {
    const other = await this.computerAgent(chatAgent);
    const mine = !other || other === s.agentId;
    // The recording's files go to a workspace: the session's, when the lesson is its agent's.
    return this.start({ app: s.app, machine: s.machine, goal: "", unasked: true, agentId: mine ? s.agentId : other, ...(mine ? { sessionId: s.id } : {}) });
  }

  /** `id` when it is an agent of the team that may use this plugin's tools. */
  private async computerAgent(id: unknown): Promise<string | undefined> {
    if (typeof id !== "string" || !id) return undefined;
    const team = await this.host.core.call<Array<{ id: string; tools?: string[] }>>("agents.list", {}).catch((e) => {
      this.host.log.warn(`the team is not known, so the lesson is the working agent's: ${e?.message ?? e}`);
      return [];
    });
    const agent = (Array.isArray(team) ? team : []).find((a) => a.id === id);
    if (!agent) return undefined;
    // An agent's tools are name globs; none listed means all (as the hub reads them).
    const globs = agent.tools?.length ? agent.tools : ["*"];
    return globs.some((g) => globMatches(g, OWN_TOOL)) ? id : undefined;
  }

  /** Done or Cancel from the hub's side (the live view): what the bar's buttons do. The rest follows from the Mac. */
  async finish(machine: string, how: "done" | "cancel"): Promise<void> {
    const l = this.lessons.get(machine);
    if (!l) return;
    await this.engine.plain(l.machineName, () => this.engine.call(l.machine, "teach.end", { how }, undefined, 10_000));
  }

  state(): TeachView[] {
    return [...this.lessons.values()].map(view);
  }

  /** A demonstration is going on in this app on this computer: agents stand back. */
  in(machine: string, app: string): boolean {
    return this.lessons.get(machine)?.app.toLowerCase() === app.toLowerCase();
  }

  /** Asks the Mac how the demonstration goes until it ends there: its state and count for the live view, its speech for words. */
  private follow(l: Lesson): void {
    void (async () => {
      let since = 0;
      let silentSince = 0;
      while (!this.disposed && this.lessons.get(l.machine) === l) {
        let r: ComputerTeachPoll;
        try {
          r = await this.engine.call<ComputerTeachPoll>(l.machine, "teach.poll", { since }, undefined, 10_000);
          silentSince = 0;
        } catch (e: any) {
          silentSince ||= this.engine.now();
          if (this.engine.now() - silentSince < LOST_MS) {
            await this.engine.sleep(2_000);
            continue;
          }
          this.host.log.warn(`demonstration ${l.id}: ${l.machineName} stopped answering: ${e?.message ?? e}`);
          r = { seq: since, state: "off", steps: l.steps };
        }
        if (this.disposed || this.lessons.get(l.machine) !== l) return;
        since = r.seq;
        for (const piece of r.speech ?? []) this.heard(l, piece);
        if (r.state === "ask" || r.state === "on") {
          if (l.state !== r.state || l.steps !== r.steps) {
            l.state = r.state;
            l.steps = r.steps;
            this.engine.onChange();
          }
          continue;
        }
        this.lessons.delete(l.machine);
        this.engine.onChange();
        await this.absorb(l);
        if (r.state === "done") await this.taken(l);
        else await this.ended(l, r.state === "off" ? "lost" : l.state === "ask" ? "unstarted" : "cancelled");
        return;
      }
    })().catch((e) => this.host.log.error(`demonstration ${l.id}: ${e?.message ?? e}`));
  }

  /** A piece of the person's speech: written down by the hub, then placed among the steps on the Mac by its time. */
  private heard(l: Lesson, piece: ComputerSpeech): void {
    if (!piece?.data || piece.data.length > (MAX_SPEECH_BYTES * 4) / 3) return;
    const job = (async () => {
      let text = "";
      try {
        const r = await this.host.core.call<{ text?: string }>("speech.transcribe", { data: piece.data, mimeType: String(piece.mimeType ?? "").split(";")[0].trim() || "audio/webm" });
        text = String(r?.text ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_SAY);
      } catch (e: any) {
        this.host.log.warn(`demonstration ${l.id}: speech not written down: ${e?.message ?? e}`);
      }
      if (!text) return;
      try {
        await this.engine.call(l.machine, "teach.say", { text, at: piece.at }, undefined, 10_000);
      } catch {
        l.words.push({ text, at: piece.at });
      }
    })();
    l.writing.add(job);
    void job.finally(() => l.writing.delete(job));
  }

  /** The person pressed Done: the recording comes from the Mac into the journal, the agent's workspace and its chat. */
  private async taken(l: Lesson): Promise<void> {
    const asked = !!l.agentId && !l.unasked;
    // The last words are still being written down: they land before the recording is taken.
    if (l.writing.size) await Promise.race([Promise.allSettled([...l.writing]), this.engine.sleep(SPEECH_WAIT_MS)]);
    let rec: ComputerTeachRecording;
    try {
      rec = await this.engine.call<ComputerTeachRecording>(l.machine, "teach.take", {}, undefined, 30_000);
    } catch (e: any) {
      this.host.log.warn(`demonstration ${l.id}: its recording did not come from ${l.machineName}: ${e?.message ?? e}`);
      if (asked) await this.tell(l, `[Computer] The person pressed Done on ${l.machineName}, but the recording${goalOf(l)} did not come from that Mac. Tell them in a sentence and ask whether to show it again.`);
      return;
    }
    const steps = [...(rec.steps ?? [])];
    for (const w of l.words) {
      let i = steps.length;
      while (i > 0 && steps[i - 1].at > w.at) i--;
      steps.splice(i, 0, { kind: "say", at: w.at, text: w.text });
    }
    // Done with nothing shown and nothing said: there is nothing to learn from, and no skill to ask for.
    if (!steps.some((s) => isAction(s) || s.kind === "say")) {
      this.host.log.info(`demonstration ${l.id}: nothing was recorded`);
      if (asked) {
        await this.tell(l, `[Computer] The person pressed Done on ${l.machineName} without doing anything in ${l.appName}: nothing was recorded${goalOf(l)}. Do not write a skill from it. Ask in a sentence whether they want to show it again or tell you the steps in words.`);
      }
      return;
    }
    // The pictures of the places they framed, next to the recording, under the names its steps then use.
    const files = new Map<string, string>();
    for (const [name, data] of Object.entries(rec.images ?? {})) {
      try {
        files.set(name, this.journal.writeImage(l.id, name, Buffer.from(String(data), "base64")));
      } catch (e: any) {
        this.host.log.warn(`demonstration ${l.id}: picture ${name} not kept: ${e?.message ?? e}`);
      }
    }
    const r: Recording = {
      id: l.id,
      kind: "teach",
      ...(l.goal ? { goal: l.goal } : {}),
      ...(l.agentId ? { agentId: l.agentId } : {}),
      machine: l.machine,
      machineName: l.machineName,
      app: rec.app?.id ? rec.app : { id: l.app, name: l.appName, ...(l.version ? { version: l.version } : {}) },
      startedAt: rec.startedAt || l.startedAt,
      endedAt: rec.endedAt || this.engine.now(),
      steps: steps.map((s) => {
        if (s.kind !== "highlight" || !s.image) return s;
        const { image, ...rest } = s;
        const file = files.get(image);
        return file ? { ...rest, image: file } : rest;
      }),
    };
    this.journal.save(r);
    let delivered: string[] = [];
    if (l.sessionId) {
      try {
        delivered = await exportFiles(this.host, this.journal, r, l.sessionId);
      } catch (e: any) {
        this.host.log.warn(`demonstration ${l.id}: files not delivered: ${e?.message ?? e}`);
      }
    }
    await this.tell(l, demonstrationNote(l, r, delivered));
  }

  /** It ended with no recording. The agent that asked hears why; one the person started themselves needs no word. */
  private async ended(l: Lesson, why: "cancelled" | "unstarted" | "lost"): Promise<void> {
    this.host.log.info(`demonstration ${l.id} ended: ${why}`);
    if (!l.agentId || l.unasked) return;
    const what = `the demonstration${goalOf(l)} on ${l.machineName}`;
    const text =
      why === "unstarted"
        ? `[Computer] The person did not start ${what}: the bar waited for Start there and is gone (they pressed Cancel, or two minutes passed). Nothing was recorded. Ask in a sentence whether they are at that Mac and want to try again.`
        : why === "lost"
          ? `[Computer] ${cap(what)} ended without a recording: the Piomio app there stopped answering or was restarted. Ask in a sentence whether to try again.`
          : `[Computer] The person cancelled ${what}: nothing was recorded. Ask in a sentence whether to try again later.`;
    await this.tell(l, text);
  }

  private async tell(l: Pick<Lesson, "agentId" | "conversationId" | "taskId">, text: string): Promise<void> {
    // The chat the agent asked from, else its own dialog, else (no agent) the default agent's.
    const where = l.conversationId ? { conversationId: l.conversationId } : l.agentId ? { agentId: l.agentId } : {};
    try {
      await this.host.core.call("conversations.tell", { ...where, ...(l.taskId ? { taskId: l.taskId } : {}), text });
    } catch (e: any) {
      this.host.log.warn(`could not tell the agent: ${e?.message ?? e}`);
    }
  }

  // ---------- what the person does while an agent works ----------

  /** The person's input from the live view, as a step of the session's takeover. */
  took(s: Session, step: ComputerStep): void {
    // Sessions that ended take their notes with them.
    for (const id of this.live.keys()) if (!this.engine.sessions.has(id)) this.live.delete(id);
    let mine = this.live.get(s.id);
    if (mine?.app !== s.app) this.live.set(s.id, (mine = { app: s.app, steps: [] }));
    addStep(mine.steps, step);
  }

  /** What the person did since the session's last tool (live view and at the Mac), in words; "" when nothing. */
  async hint(s: Session): Promise<string> {
    // They are still at it, or told the agent to stop: it hears it all at once, when it may go on.
    const now = this.engine.now();
    // Nor while they do what an agent asked of them there: that comes whole, with their answer.
    if (s.control || s.paused || now < s.stoppedUntil || this.in(s.machine, s.app) || this.engine.asked(s.machine, s.app) || now - s.personAt < PERSON_MS) return "";
    const mine = this.live.get(s.id);
    this.live.delete(s.id);
    let steps = mine?.app === s.app ? mine.steps : [];
    for (const id of this.told.keys()) if (!this.engine.sessions.has(id)) this.told.delete(id);
    // The Mac keeps what the person did in the app themselves; it is asked only when they were there since last time.
    const told = this.told.get(s.id);
    if (s.version >= COMPUTER_TEACH_VERSION && s.personAt !== (told?.app === s.app ? told.at : 0)) {
      const at = s.personAt;
      try {
        const r = await this.engine.call<{ steps?: ComputerStep[] }>(s.machine, "record.take", { app: s.app }, { agentId: s.agentId, sessionId: s.id }, 10_000);
        this.told.set(s.id, { app: s.app, at });
        steps = [...steps, ...(r?.steps ?? [])].sort((a, b) => a.at - b.at);
      } catch (e: any) {
        this.host.log.warn(`what the person did in ${s.appName} did not come from ${s.machineName}: ${e?.message ?? e}`);
      }
    }
    // Where they were is no news without something done there.
    if (!steps.some((x) => x.kind !== "app" && x.kind !== "window")) return "";
    return hintText(steps, s.appName, steps[0].at);
  }

  /**
   * A demonstration in an app agents work in has ended (or the person answered an agent's request there): what the
   * Mac kept of the person's input there meanwhile is that again, not a takeover. What they did before it started
   * still reaches the agent.
   */
  async absorb(l: { machine: string; app: string; startedAt: number }): Promise<void> {
    for (const s of this.engine.sessions.values()) {
      if (s.machine !== l.machine || s.app.toLowerCase() !== l.app.toLowerCase() || s.version < COMPUTER_TEACH_VERSION) continue;
      try {
        const at = s.personAt;
        const r = await this.engine.call<{ steps?: ComputerStep[] }>(s.machine, "record.take", { app: s.app }, undefined, 10_000);
        this.told.set(s.id, { app: s.app, at });
        for (const step of r?.steps ?? []) if (step.at < l.startedAt) this.took(s, step);
      } catch {
        /* the next tool asks again */
      }
    }
  }
}

function view(l: Lesson): TeachView {
  return { id: l.id, goal: l.goal, scope: l.scope, machine: l.machine, machineName: l.machineName, app: l.app, appName: l.appName, state: l.state, steps: l.steps, startedAt: l.startedAt, speech: l.speech };
}

const goalOf = (l: Pick<Lesson, "goal">) => (l.goal ? ` of "${l.goal}"` : "");
const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** A tool name glob of an agent's list (* any characters, ? one), as the hub matches them. */
function globMatches(glob: string, name: string): boolean {
  const pattern = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${pattern}$`, "i").test(name);
}

/** The recording and its pictures into a session's workspace (downloads/): the paths there. */
export async function exportFiles(host: Pick<Host, "core">, journal: Journal, r: Recording, sessionId: string): Promise<string[]> {
  const put = async (name: string, data: Buffer) => (await host.core.call<{ path: string }>("files.deliver", { sessionId, name, data: data.toString("base64") })).path;
  const out = [await put(`${r.id}.md`, Buffer.from(toMarkdown(r))), await put(`${r.id}.json`, Buffer.from(JSON.stringify(r, null, 2)))];
  for (const img of journal.images(r.id)) out.push(await put(basename(img), readFileSync(img)));
  return out;
}

/** What the agent is told when the recording is in: the steps in words, and what to do with them. */
function demonstrationNote(l: Lesson, r: Recording, files: string[]): string {
  const who = l.agentId ? "you" : "an agent (with Teach in the computer's live view, so you were not asked)";
  // Teach pressed in the live view: the lesson is this agent's, though it did not ask for one.
  const own = l.agentId && l.unasked ? " They pressed Teach in the computer's live view: you did not ask for it." : "";
  const asked = !!l.agentId && !l.unasked;
  const head = `[Computer] The person finished showing ${who}${l.goal ? ` how to: ${l.goal}` : " something"} in ${r.app.name} on ${l.machineName} (${l.scope === "step" ? "one step" : "the whole task"}).${own}`;
  const where = files.length ? `Files in your workspace: ${files.join(", ")}.` : `Recording ${r.id} (computer_journal export puts its files into your workspace).`;
  const app = JSON.stringify({ id: r.app.id, name: r.app.name, ...(r.app.version ? { version: r.app.version } : {}) });
  const next =
    l.scope === "step"
      ? `Carry on with your task in ${r.app.name} using what the person showed, from a new computer_snapshot; if you follow a taught skill, offer to update it at the end (hub_skill_save with replaces).`
      : `${asked ? "" : "Unless it is clear, first ask in one short question what this was for. "}Follow the teach-on-computer skill: retell the steps in a few lines, ask only what is unclear (what changes each time), ask about every step with consequences with quick replies, then save the skill with hub_skill_save {apps: [${app}], machine: "${l.machine}", …} and ${files.length ? "these files" : "the recording's files (computer_journal export)"}. The skill then belongs to ${l.machineName}.`;
  return [head, where, "", toMarkdown(r), "", next].join("\n");
}
