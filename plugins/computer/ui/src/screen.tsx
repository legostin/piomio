// The app's window as a picture, with the agent's cursor on it. While the person has taken control, their clicks,
// drags, wheel and keys on the picture go to the app on the Mac (the backend sends them the same background way an
// agent acts), as places in the picture from 0 to 1.

import { useEffect, useRef } from "react";
import type { KeyboardEvent, PointerEvent, RefObject } from "react";
import { send, t, type Frame } from "./host.ts";

const NAMED: Record<string, string> = {
  Enter: "enter",
  Escape: "esc",
  Backspace: "backspace",
  Delete: "delete",
  Tab: "tab",
  " ": "space",
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  Home: "home",
  End: "end",
  PageUp: "pageup",
  PageDown: "pagedown",
};

/** The agent's pointer in a 20×20 box, its tip at (3, 3): drawn twice, a white edge under the fill. */
const POINTER = "M3 3 16.6 8.6 10.7 10.7 8.6 16.6Z";

/** A key press as the backend's keys ("cmd+s", "enter"), or as text for a plain character; nothing for a bare modifier. */
export function keyOf(e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }): { keys: string } | { text: string } | null {
  if (["Meta", "Control", "Alt", "Shift", "CapsLock", "Dead", "Process", "Unidentified"].includes(e.key)) return null;
  const chord = e.metaKey || e.ctrlKey || e.altKey;
  const named = NAMED[e.key] ?? (/^F([1-9]|1[0-2])$/.test(e.key) ? e.key.toLowerCase() : undefined);
  if (!named && [...e.key].length === 1 && !chord) return { text: e.key };
  const key = named ?? ([...e.key].length === 1 ? e.key.toLowerCase() : undefined);
  if (!key) return null;
  const mods = [e.metaKey && "cmd", e.ctrlKey && "ctrl", e.altKey && "alt", e.shiftKey && (named || chord) && "shift"].filter(Boolean);
  return { keys: [...mods, key].join("+") };
}

/** A pointer's place in the picture, 0 to 1 on each side. */
function place(img: HTMLElement | null, e: { clientX: number; clientY: number }): { x: number; y: number } | null {
  const r = img?.getBoundingClientRect();
  if (!r || !r.width || !r.height) return null;
  const x = (e.clientX - r.left) / r.width;
  const y = (e.clientY - r.top) / r.height;
  return x < 0 || x > 1 || y < 0 || y > 1 ? null : { x, y };
}

export function Screen({
  session,
  control,
  frame,
  imgRef,
  agentName,
  kbRef,
}: {
  session: string;
  control: boolean;
  frame: Frame | null;
  imgRef: RefObject<HTMLImageElement | null>;
  agentName: string;
  kbRef: RefObject<HTMLInputElement | null>;
}) {
  const box = useRef<HTMLDivElement | null>(null);
  const down = useRef<{ x: number; y: number; cx: number; cy: number } | null>(null);
  const wheel = useRef({ dx: 0, dy: 0, x: 0.5, y: 0.5, timer: 0 as ReturnType<typeof setTimeout> | 0 });
  const input = (event: string, more: Record<string, unknown>) => send({ type: "input", session, event, ...more });

  // The wheel is the page's unless the person drives: then it must not scroll what is under the view.
  useEffect(() => {
    const el = box.current;
    if (!el || !control) return;
    const onWheel = (e: WheelEvent) => {
      const p = place(imgRef.current, e);
      if (!p) return;
      e.preventDefault();
      const w = wheel.current;
      w.dx += e.deltaX / 40;
      w.dy += e.deltaY / 40;
      w.x = p.x;
      w.y = p.y;
      if (w.timer) return;
      w.timer = setTimeout(() => {
        w.timer = 0;
        const [dx, dy] = [Math.round(w.dx), Math.round(w.dy)];
        w.dx -= dx;
        w.dy -= dy;
        if (dx || dy) input("wheel", { x: w.x, y: w.y, dx, dy });
      }, 60);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [control, session]);

  const onPointerDown = (e: PointerEvent) => {
    if (!control) return;
    const p = place(imgRef.current, e);
    if (!p) return;
    box.current?.focus();
    down.current = { ...p, cx: e.clientX, cy: e.clientY };
    (e.target as Element).setPointerCapture?.(e.pointerId);
  };
  const onPointerUp = (e: PointerEvent) => {
    const from = down.current;
    down.current = null;
    if (!control || !from) return;
    const to = place(imgRef.current, e);
    if (to && Math.hypot(e.clientX - from.cx, e.clientY - from.cy) > 6) input("drag", { x: from.x, y: from.y, toX: to.x, toY: to.y });
    else input("click", { x: from.x, y: from.y, count: Math.min(3, Math.max(1, e.detail || 1)), button: e.button === 2 ? "right" : "left" });
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (!control) return;
    const k = keyOf(e);
    if (!k) return;
    e.preventDefault();
    e.stopPropagation();
    if ("text" in k) input("text", { text: k.text });
    else input("key", { keys: k.keys });
  };

  return (
    <div
      ref={box}
      className={`occ-screen${control ? " is-control" : ""}`}
      tabIndex={control ? 0 : -1}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      onPointerCancel={() => (down.current = null)}
      onContextMenu={(e) => control && e.preventDefault()}
      onKeyDown={onKeyDown}
      onPaste={(e) => {
        if (!control) return;
        const text = e.clipboardData.getData("text/plain");
        if (text) {
          e.preventDefault();
          input("text", { text });
        }
      }}
    >
      <div className="occ-pic">
        <img ref={imgRef} alt={frame?.title ?? ""} draggable={false} />
        {frame?.cursor && frame.width > 0 && frame.height > 0 && (
          // The agent's pointer: an arrow with its tip on the spot and the agent's name beside it, on the side with room.
          <div
            className={`occ-cursor${frame.cursor.x > frame.width * 0.7 ? " is-left" : ""}${frame.cursor.y > frame.height * 0.85 ? " is-up" : ""}`}
            style={{ left: `${(frame.cursor.x / frame.width) * 100}%`, top: `${(frame.cursor.y / frame.height) * 100}%` }}
          >
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d={POINTER} />
              <path d={POINTER} />
            </svg>
            {agentName && <b>{agentName}</b>}
          </div>
        )}
      </div>
      {/* A phone shows its keyboard only for a text field: this one takes what is typed and passes it on. */}
      <input
        ref={kbRef}
        className="occ-kb"
        aria-label={t("ui.control.take")}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        value=""
        onChange={(e) => e.target.value && input("text", { text: e.target.value })}
        onKeyDown={(e) => {
          const k = keyOf(e);
          if (k && "keys" in k) {
            e.preventDefault();
            e.stopPropagation();
            input("key", { keys: k.keys });
          }
        }}
      />
    </div>
  );
}
