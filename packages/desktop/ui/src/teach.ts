// A demonstration's two windows (src-tauri/src/computer/teach.rs): the bar above every window ("computer-teach",
// teach.html) and the window the person drags a frame in ("computer-highlight", highlight.html). The app puts
// `window.piomioTeach` in before the page runs and says what changed with a `piomio-teach` event; the pages have five
// commands and nothing else of the app. The bar has a second mode: an agent's request for the person's hands
// (`mode: "ask"`), with who asks what, Done and Can't, and one line on what of their doing is told.

import { invoke } from "@tauri-apps/api/core";
// Cutting speech into pieces on a pause is the agents' browser's: one way of hearing the person show a task.
import { blobToBase64, startVoice, type Segment, type Voice } from "../../../../plugins/browser/ui/src/voice";

interface Teach {
  page: "bar" | "highlight";
  mode?: undefined;
  lang: string;
  /** "ask": the bar waits for Start (nothing is recorded yet); "on": recording. */
  state: "ask" | "on";
  /** Who asks to show what, in which app: one line. */
  ask: string;
  goal: string;
  steps: number;
  /** The hub writes speech down: the microphone is shown. */
  speech: boolean;
  texts: { start: string; steps: string; highlight: string; done: string; cancel: string; mic: string; frame: string };
}

/** The bar as an agent's request for the person's hands: it stays until Done or Can't. */
interface Ask {
  page: "bar";
  mode: "ask";
  lang: string;
  /** Who asks what. */
  ask: string;
  /** What of the person's doing in the app is told to the agent; none when nothing is. */
  note?: string | null;
  texts: { done: string; cannot: string };
}

declare global {
  interface Window {
    piomioTeach?: Teach | Ask;
  }
}

/** No piece of speech is said to be longer than this (the browser's voice ends one on a pause, well before). */
const PIECE_MAX_MS = 60_000;

const call = (command: string, args: Record<string, unknown> = {}) => void invoke(command, args).catch(() => {});

function h(tag: string, attrs: Record<string, string> = {}, ...children: Array<Node | string>): HTMLElement {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...children);
  return e;
}

function button(text: string, onClick: () => void, kind = ""): HTMLButtonElement {
  const b = h("button", { type: "button", ...(kind ? { class: kind } : {}) }, text) as HTMLButtonElement;
  b.addEventListener("click", onClick);
  return b;
}

function micIcon(): SVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  for (const [k, v] of Object.entries({ fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round" })) svg.setAttribute(k, v);
  for (const d of ["M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z", "M19 10v2a7 7 0 0 1-14 0v-2", "M12 19v3"]) {
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

/** The microphone: on, the person's words go to the hub in pieces, each cut on a pause. */
class Mic {
  private voice: Voice | undefined;
  private starting = false;
  /** Pieces on their way to the app. */
  private readonly sending = new Set<Promise<void>>();
  readonly button: HTMLButtonElement;

  constructor(label: string) {
    this.button = h("button", { type: "button", class: "mic", title: label, "aria-label": label, "aria-pressed": "false" }) as HTMLButtonElement;
    this.button.append(micIcon());
    this.button.addEventListener("click", () => void this.toggle());
  }

  private show(on: boolean): void {
    this.button.classList.toggle("on", on);
    this.button.setAttribute("aria-pressed", String(on));
    if (!on) this.button.style.removeProperty("--level");
  }

  private upload(seg: Segment): Promise<void> {
    // From when the words began to now: the app places the piece by it.
    const durationMs = Math.min(PIECE_MAX_MS, Math.max(0, Date.now() - seg.wordsAt));
    const sent = blobToBase64(seg.blob)
      .then((data) => invoke("computer_teach_speech", { data, mimeType: seg.mimeType, durationMs }))
      .then(
        () => {},
        () => {},
      )
      .finally(() => this.sending.delete(sent));
    this.sending.add(sent);
    return sent;
  }

  async toggle(): Promise<void> {
    if (this.starting) return;
    if (this.voice) return this.stop();
    this.starting = true;
    try {
      this.voice = await startVoice({ onLevel: (level) => this.button.style.setProperty("--level", level.toFixed(2)), upload: (seg) => this.upload(seg) });
      this.show(true);
    } catch {
      // No microphone, or the person said no to it: the button stays off.
      this.show(false);
    } finally {
      this.starting = false;
    }
  }

  /** What is being said now still goes to the hub: resolves once the app has every piece. */
  async stop(): Promise<void> {
    const voice = this.voice;
    this.voice = undefined;
    this.show(false);
    await voice?.finish();
    await Promise.all(this.sending);
  }
}

function bar(root: HTMLElement, t: Teach): void {
  const mic = t.speech ? new Mic(t.texts.mic) : undefined;
  const end = (how: "done" | "cancel") => {
    // The last words first: they belong to the demonstration.
    void (mic?.stop() ?? Promise.resolve()).finally(() => call("computer_teach_end", { how }));
  };
  const steps = h("span", { class: "steps" });
  let shown: Teach["state"] | undefined;
  const render = () => {
    steps.textContent = t.texts.steps.replace("{n}", String(t.steps));
    if (shown === t.state) return;
    shown = t.state;
    if (t.state === "ask") {
      root.replaceChildren(h("span", { class: "text", title: t.ask }, t.ask), button(t.texts.start, () => call("computer_teach_start"), "main"), button(t.texts.cancel, () => end("cancel")));
      return;
    }
    root.replaceChildren(
      h("span", { class: "text", title: t.goal }, t.goal),
      steps,
      ...(mic ? [mic.button] : []),
      button(t.texts.highlight, () => call("computer_teach_highlight", { on: true })),
      button(t.texts.done, () => end("done"), "main"),
      button(t.texts.cancel, () => end("cancel")),
    );
  };
  window.addEventListener("piomio-teach", render);
  render();
}

function askBar(root: HTMLElement, a: Ask): void {
  root.classList.add("ask");
  let answered = false;
  const end = (how: "done" | "cannot") => {
    if (answered) return;
    answered = true;
    call("computer_teach_end", { how });
  };
  const words = h("div", { class: "words" }, h("div", { class: "what", title: a.ask }, a.ask));
  if (a.note) words.append(h("div", { class: "note", title: a.note }, a.note));
  root.replaceChildren(words, button(a.texts.done, () => end("done"), "main"), button(a.texts.cannot, () => end("cannot")));
}

/** A frame smaller than this is a slip of the hand, not a place. */
const FRAME_MIN = 6;

function highlight(t: Teach): void {
  const frame = document.getElementById("frame")!;
  document.getElementById("hint")!.textContent = t.texts.frame;
  let from: { x: number; y: number } | undefined;
  const rect = (e: MouseEvent) => {
    const x = Math.min(from!.x, e.clientX);
    const y = Math.min(from!.y, e.clientY);
    return { x, y, width: Math.abs(e.clientX - from!.x), height: Math.abs(e.clientY - from!.y) };
  };
  const draw = (e: MouseEvent) => {
    const r = rect(e);
    Object.assign(frame.style, { display: "block", left: `${r.x}px`, top: `${r.y}px`, width: `${r.width}px`, height: `${r.height}px` });
  };
  window.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    from = { x: e.clientX, y: e.clientY };
    draw(e);
  });
  window.addEventListener("mousemove", (e) => {
    if (from) draw(e);
  });
  window.addEventListener("mouseup", (e) => {
    if (!from || e.button !== 0) return;
    const r = rect(e);
    from = undefined;
    if (r.width < FRAME_MIN || r.height < FRAME_MIN) {
      frame.style.display = "none";
      return;
    }
    call("computer_teach_area", r);
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") call("computer_teach_highlight", { on: false });
  });
}

const teach = window.piomioTeach;
if (teach) {
  document.documentElement.lang = teach.lang;
  const root = document.getElementById("root");
  if (teach.mode === "ask") {
    if (root) askBar(root, teach);
  } else if (teach.page === "bar" && root) bar(root, teach);
  else if (teach.page === "highlight") highlight(teach);
}
