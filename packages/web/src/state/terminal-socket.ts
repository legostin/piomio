// One terminal's socket (/api/terminal/:id): output arrives as binary frames, its state as JSON; what the person
// types and the view's size go up as JSON. A dropped socket comes back by itself and the screen starts over from the
// scrollback the hub sends again.

import { backoffDelay } from "../lib/backoff";

export type TerminalStatus = "running" | "exited" | "unreachable";

export interface TerminalHandlers {
  data(b: Uint8Array): void;
  state(s: TerminalStatus): void;
  /** The screen starts over: the scrollback follows. */
  reset?(): void;
  error?(message: string): void;
}

export interface TerminalSocket {
  input(text: string): void;
  resize(cols: number, rows: number): void;
  close(): void;
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function openTerminalSocket(
  id: string,
  h: TerminalHandlers,
  o: { WebSocket?: typeof WebSocket; url?: (id: string) => string } = {},
): TerminalSocket {
  const WS = o.WebSocket ?? WebSocket;
  const url = o.url ?? ((tid: string) => `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/api/terminal/${encodeURIComponent(tid)}`);
  let ws: WebSocket | undefined;
  let attempt = 0;
  let opened = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let size: { cols: number; rows: number } | undefined;

  const send = (m: unknown) => {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(m));
  };

  const connect = () => {
    const sock = new WS(url(id));
    ws = sock;
    sock.binaryType = "arraybuffer";
    sock.onopen = () => {
      if (opened) h.reset?.();
      opened = true;
      attempt = 0;
      if (size) send({ type: "resize", ...size });
    };
    sock.onmessage = (e: MessageEvent) => {
      if (typeof e.data !== "string") {
        h.data(new Uint8Array(e.data as ArrayBuffer));
        return;
      }
      let m: { type?: string; status?: TerminalStatus; message?: string };
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      if (m.type === "state" && m.status) h.state(m.status);
      else if (m.type === "reset") h.reset?.();
      else if (m.type === "error" && m.message) h.error?.(m.message);
    };
    sock.onclose = (e: CloseEvent) => {
      if (ws !== sock || stopped) return;
      ws = undefined;
      if (e.code === 4404 || e.code === 4403) {
        h.state("exited");
        return;
      }
      h.state("unreachable");
      timer = setTimeout(connect, backoffDelay(attempt++, { base: 500, max: 10_000 }));
    };
  };
  connect();

  return {
    input(text) {
      send({ type: "input", data: toBase64(new TextEncoder().encode(text)) });
    },
    resize(cols, rows) {
      size = { cols, rows };
      send({ type: "resize", cols, rows });
    },
    close() {
      stopped = true;
      clearTimeout(timer);
      ws?.close(1000, "bye");
      ws = undefined;
    },
  };
}
