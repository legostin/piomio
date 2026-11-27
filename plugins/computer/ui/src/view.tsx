// The computer's live view: the window of the app an agent works in, as pictures, with the agent's cursor and the
// line of what it does now. The person pauses or stops the work, and takes the app over from here: their clicks and
// keys go to the app on the Mac, in the background.

import { useEffect, useRef, useState } from "react";
import { AppWindow, Hand, Keyboard as KeyboardIcon, Monitor, Pause, Play, Square } from "lucide-react";
import { Badge, EmptyState, Spinner } from "@piomio/ui";
import type { LiveViewProps } from "@piomio/ui";
import { host, send, statusOf, t, touchScreen, viewerId, type Frame, type SessionView, type ViewState } from "./host.ts";
import { Screen } from "./screen.tsx";
import { addStyles } from "./styles.ts";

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
      host.plugin.on("error", (e: { id: string; text: string }) => (!shown.current || e.id === shown.current) && setError(e.text)),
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

  if (!session) {
    return (
      <div className="occ" style={expanded ? undefined : { fontSize: 12 }}>
        {expanded ? (
          <div className="occ-area">
            <EmptyState icon="monitor" title={t("ui.idle.title")} hint={t("ui.idle.hint")} />
          </div>
        ) : (
          <div className="occ-mini">
            <span className="occ-muted">{t("ui.idle.title")}</span>
          </div>
        )}
      </div>
    );
  }

  const control = expanded && session.control;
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

  const status = statusOf(session, "status")!;
  const held = session.stopped || session.paused || session.control || session.person || session.screen;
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
          {!session.readOnly && !session.stopped && (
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
        </div>
        {error && <div className="occ-error">{error}</div>}
        <div className="occ-body">
          {picture}
          {!frame && (
            <div className="occ-area" style={{ position: "absolute", inset: 0 }}>
              <Spinner size={14} />
              <span className="occ-muted">{t("ui.waiting")}</span>
            </div>
          )}
          {frame && !session.control && !session.readOnly && !session.stopped && <div className="occ-lock">{t("ui.screen.locked")}</div>}
        </div>
        <div className="occ-foot">
          <Badge tone={held ? "warning" : session.busy ? "info" : "neutral"}>{status}</Badge>
          <span className="occ-trunc">{session.control ? t("ui.hint.user") : frame?.title}</span>
        </div>
      </div>
    </div>
  );
}
