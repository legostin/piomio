// The computer's live view: the window of the app an agent works in, as pictures, with the agent's cursor and the
// line of what it does now. The person pauses or stops the work, and takes the app over from here: their clicks and
// keys go to the app on the Mac, in the background. "Teach the agent" in the menu asks the Mac to record them showing
// a task in that app; the showing happens at the Mac (its own bar), and here one line says how it goes. When an agent
// asks for the person's hands on a Mac, its request shows as a line with the bar's own Done and Can't.

import { useEffect, useRef, useState } from "react";
import { AppWindow, GraduationCap, Hand, HandHelping, Keyboard as KeyboardIcon, Monitor, MoreHorizontal, Pause, Play, Square } from "lucide-react";
import { Badge, Button, EmptyState, Spinner } from "@piomio/ui";
import type { LiveViewProps } from "@piomio/ui";
import { askFor, askLine, errorText, host, lessonFor, lessonLine, send, shownIn, statusOf, t, touchScreen, viewerId, type AskView, type Frame, type SessionView, type TeachView, type ViewError, type ViewState } from "./host.ts";
import { Screen } from "./screen.tsx";
import { addStyles } from "./styles.ts";

/** A demonstration in one line, with what the bar on the Mac also offers: Done (once it records) and Cancel. */
function TeachLine({ lesson }: { lesson: TeachView }) {
  const end = (how: "done" | "cancel") => send({ type: "teach", on: false, machine: lesson.machine, how });
  const line = lessonLine(lesson);
  return (
    <div className="occ-teach" role="status">
      <span className={`occ-rec${lesson.state === "ask" ? " is-ask" : ""}`} aria-hidden />
      <span className="occ-teach-text occ-trunc" title={line}>
        {line}
      </span>
      {lesson.state === "on" && (
        <Button variant="primary" size="sm" onClick={() => end("done")}>
          {t("ui.teach.done")}
        </Button>
      )}
      <Button variant="ghost" size="sm" onClick={() => end("cancel")}>
        {t("ui.teach.cancel")}
      </Button>
    </div>
  );
}

/** An agent's request for the person's hands on a Mac, with what the bar there offers: Done and Can't. */
function AskLine({ ask }: { ask: AskView }) {
  const [busy, setBusy] = useState(false);
  const end = async (how: "done" | "cannot") => {
    setBusy(true);
    try {
      await host.plugin.http("POST", "/ask", { machine: ask.machine, how });
    } catch {
      host.toast(t("ui.ask.failed"), "error");
    } finally {
      setBusy(false);
    }
  };
  const line = askLine(ask);
  return (
    <div className="occ-ask" role="status">
      <HandHelping aria-hidden />
      <span className="occ-ask-text occ-trunc" title={line}>
        {line}
      </span>
      <Button variant="primary" size="sm" disabled={busy} onClick={() => end("done")}>
        {t("ui.ask.done")}
      </Button>
      <Button variant="ghost" size="sm" disabled={busy} onClick={() => end("cannot")}>
        {t("ui.ask.cannot")}
      </Button>
    </div>
  );
}

/** "⋯" beside Take control: what is not needed at every look. Today: teach the agent a task in this app. */
function MoreMenu({ onTeach }: { onTeach: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Close the menu, not the live view.
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);
  return (
    <div ref={ref} className="occ-more">
      <button type="button" className="occ-btn" aria-label={t("ui.menu.more")} title={t("ui.menu.more")} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <MoreHorizontal aria-hidden />
      </button>
      {open && (
        <div className="occ-menu" role="menu">
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onTeach();
            }}
          >
            <GraduationCap aria-hidden />
            {t("ui.teach.start")}
          </button>
        </div>
      )}
    </div>
  );
}

export function ComputerView({ mode }: LiveViewProps) {
  addStyles();
  const expanded = mode === "expanded";
  const [state, setState] = useState<ViewState | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [frame, setFrame] = useState<Frame | null>(null);
  const [error, setError] = useState<string | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const kbRef = useRef<HTMLInputElement | null>(null);
  // The latest picture: a new <img> (the compact and the large view lay out differently) shows it at once.
  const last = useRef<{ id: string; src: string } | null>(null);

  const sessions = state?.sessions ?? [];
  const session: SessionView | undefined = sessions.find((s) => s.id === picked) ?? sessions.find((s) => s.id === state?.current) ?? sessions[0];
  const id = session?.id;
  const shown = useRef<string | undefined>(id);
  shown.current = id;

  useEffect(() => {
    const watch = () => send({ type: "watch", on: true, id: viewerId, ...(shown.current ? { session: shown.current } : {}) });
    watch();
    const renew = setInterval(watch, 20_000);
    const offs = [
      host.plugin.on("state", (s: ViewState) => setState(s)),
      host.plugin.on("frame", (f: Frame) => {
        if (shown.current && f.id !== shown.current) return;
        last.current = { id: f.id, src: `data:image/jpeg;base64,${f.data}` };
        if (imgRef.current) imgRef.current.src = last.current.src;
        setFrame({ ...f, data: "" });
      }),
      // One that names no session (a demonstration's Done or Cancel that did not go through) is for every view.
      host.plugin.on("error", (e: ViewError) => (!shown.current || !e.id || e.id === shown.current) && setError(errorText(e))),
    ];
    return () => {
      clearInterval(renew);
      send({ type: "watch", on: false, id: viewerId });
      offs.forEach((off) => off());
    };
  }, []);

  // Another session's window: ask for its pictures, drop the old one.
  useEffect(() => {
    if (!id) return;
    if (last.current?.id !== id) {
      last.current = null;
      setFrame(null);
    }
    send({ type: "watch", on: true, id: viewerId, session: id });
  }, [id]);

  // A fresh <img> after the layout changed.
  useEffect(() => {
    if (imgRef.current && last.current && last.current.id === id) imgRef.current.src = last.current.src;
  });

  // The compact window takes no input: leaving the large view hands the app back to the agent.
  useEffect(() => {
    if (!expanded && session?.control) send({ type: "control", session: session.id, on: false });
  }, [expanded]);

  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => setError(null), 6000);
    return () => clearTimeout(timer);
  }, [error]);

  // The person may be showing a task with no agent at work (computer_teach before any app was opened).
  const lesson = lessonFor(state?.teach, session);
  // An agent may ask with no app of its own (a prompt of the system it cannot see).
  const ask = askFor(state?.asks, session);

  if (!session) {
    return (
      <div className="occ" style={expanded ? undefined : { fontSize: 12 }}>
        {expanded ? (
          <>
            {ask && <AskLine ask={ask} />}
            {lesson && <TeachLine lesson={lesson} />}
            {error && <div className="occ-error">{error}</div>}
            <div className="occ-area">
              <EmptyState icon="monitor" title={t("ui.idle.title")} hint={t("ui.idle.hint")} />
            </div>
          </>
        ) : (
          <div className="occ-mini">
            <span className="occ-muted">{ask ? askLine(ask) : t("ui.idle.title")}</span>
          </div>
        )}
      </div>
    );
  }

  // While they show a task in this app at the Mac, the view only watches: input from here would not be recorded.
  const teaching = shownIn(lesson, session);
  const control = expanded && session.control && !teaching;
  const picture = (
    <Screen session={session.id} control={control} frame={frame} imgRef={imgRef} agentName={session.control ? "" : session.agentName} kbRef={kbRef} />
  );

  if (!expanded) {
    return (
      <div className="occ" style={{ fontSize: 12 }}>
        <div className="occ-mini">{frame ? <img ref={imgRef} alt={frame.title} /> : <Spinner size={14} />}</div>
      </div>
    );
  }

  const status = statusOf(session, "status", teaching)!;
  const held = teaching || session.stopped || session.paused || session.control || session.person || session.screen || !!session.asking;
  // The lesson is for the agent whose chat is open under the view (the backend falls back to the one working here).
  const onTeach = () => send({ type: "teach", on: true, session: session.id, chatAgent: host.chat.current()?.agentId });
  return (
    <div className="occ">
      <div className="occ-frame">
        <div className="occ-toolbar">
          {sessions.length > 1 ? (
            <select className="occ-select" aria-label={t("ui.session.pick")} value={session.id} onChange={(e) => setPicked(e.target.value)}>
              {sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.appName} — {s.agentName}
                </option>
              ))}
            </select>
          ) : (
            <span className="occ-chip" title={session.app}>
              <AppWindow aria-hidden />
              <span className="occ-trunc">{session.appName}</span>
            </span>
          )}
          <span className="occ-chip is-muted">
            <Monitor aria-hidden />
            <span className="occ-trunc">{session.machineName}</span>
          </span>
          <span className="occ-spacer" />
          {control && touchScreen() && (
            <button type="button" className="occ-btn" title={t("ui.control.take")} onClick={() => kbRef.current?.focus()}>
              <KeyboardIcon aria-hidden />
            </button>
          )}
          {session.stopped || session.paused ? (
            <button type="button" className="occ-btn" onClick={() => send({ type: "resume", session: session.id })}>
              <Play aria-hidden />
              <span>{t("ui.resume")}</span>
            </button>
          ) : (
            <button type="button" className="occ-btn" onClick={() => send({ type: "pause", session: session.id })}>
              <Pause aria-hidden />
              <span>{t("ui.pause")}</span>
            </button>
          )}
          <button type="button" className="occ-btn is-danger" disabled={session.stopped} onClick={() => send({ type: "stop", session: session.id })}>
            <Square aria-hidden />
            <span>{t("ui.stop")}</span>
          </button>
          {!session.readOnly && !session.stopped && !teaching && (
            <button
              type="button"
              className={`occ-btn${session.control ? " is-on" : ""}`}
              title={session.control ? t("ui.control.return") : t("ui.control.take")}
              onClick={() => send({ type: "control", session: session.id, on: !session.control })}
            >
              <Hand aria-hidden />
              <span>{session.control ? t("ui.control.return") : t("ui.control.take")}</span>
            </button>
          )}
          {session.canTeach && !session.stopped && !lesson && !ask && <MoreMenu onTeach={onTeach} />}
        </div>
        {ask && <AskLine ask={ask} />}
        {lesson && <TeachLine lesson={lesson} />}
        {error && <div className="occ-error">{error}</div>}
        <div className="occ-body">
          {picture}
          {!frame && (
            <div className="occ-area" style={{ position: "absolute", inset: 0 }}>
              <Spinner size={14} />
              <span className="occ-muted">{t("ui.waiting")}</span>
            </div>
          )}
          {frame && !session.control && !session.readOnly && !session.stopped && !teaching && <div className="occ-lock">{t("ui.screen.locked")}</div>}
        </div>
        <div className="occ-foot">
          <Badge tone={held ? "warning" : session.busy ? "info" : "neutral"}>{status}</Badge>
          <span className="occ-trunc">{session.control ? t("ui.hint.user") : frame?.title}</span>
        </div>
      </div>
    </div>
  );
}
