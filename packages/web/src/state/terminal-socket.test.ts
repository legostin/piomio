import { afterEach, describe, expect, it, vi } from "vitest";
import { openTerminalSocket } from "./terminal-socket";

class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  binaryType = "blob";
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  url: string;
  constructor(url: string) {
    this.url = url;
    FakeSocket.all.push(this);
  }
  send(s: string) {
    this.sent.push(s);
  }
  close() {
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  drop(code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

afterEach(() => {
  FakeSocket.all = [];
  vi.useRealTimers();
});

function handlers() {
  const data: string[] = [];
  const states: string[] = [];
  let resets = 0;
  return {
    data,
    states,
    resets: () => resets,
    h: { data: (b: Uint8Array) => data.push(new TextDecoder().decode(b)), state: (s: string) => states.push(s), reset: () => resets++ },
  };
}

describe("terminal socket", () => {
  it("sends input as base64 JSON and resize as JSON; binary frames reach data()", () => {
    const t = handlers();
    const s = openTerminalSocket("term_1", t.h, { WebSocket: FakeSocket as unknown as typeof WebSocket, url: (id) => `ws://hub/api/terminal/${id}` });
    const ws = FakeSocket.all[0];
    expect(ws.url).toBe("ws://hub/api/terminal/term_1");
    expect(ws.binaryType).toBe("arraybuffer");
    ws.open();
    s.input("é\r");
    s.resize(100, 30);
    expect(JSON.parse(ws.sent[0])).toEqual({ type: "input", data: btoa(String.fromCharCode(...new TextEncoder().encode("é\r"))) });
    expect(JSON.parse(ws.sent[1])).toEqual({ type: "resize", cols: 100, rows: 30 });
    ws.onmessage?.({ data: new TextEncoder().encode("hello").buffer });
    ws.onmessage?.({ data: JSON.stringify({ type: "state", status: "exited" }) });
    expect(t.data).toEqual(["hello"]);
    expect(t.states).toContain("exited");
    s.close();
  });

  it("reconnects after a drop, says so, and starts the screen over", () => {
    vi.useFakeTimers();
    const t = handlers();
    const s = openTerminalSocket("term_2", t.h, { WebSocket: FakeSocket as unknown as typeof WebSocket, url: (id) => `ws://hub/${id}` });
    FakeSocket.all[0].open();
    FakeSocket.all[0].drop();
    expect(t.states.at(-1)).toBe("unreachable");
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.all).toHaveLength(2);
    FakeSocket.all[1].open();
    expect(t.resets()).toBe(1);
    // The size goes again on the new socket.
    s.resize(80, 24);
    expect(FakeSocket.all[1].sent.map((m) => JSON.parse(m).type)).toContain("resize");
    s.close();
  });

  it("a terminal the hub does not know is not retried", () => {
    vi.useFakeTimers();
    const t = handlers();
    openTerminalSocket("nope", t.h, { WebSocket: FakeSocket as unknown as typeof WebSocket, url: (id) => `ws://hub/${id}` });
    FakeSocket.all[0].open();
    FakeSocket.all[0].drop(4404);
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.all).toHaveLength(1);
    expect(t.states.at(-1)).toBe("exited");
  });
});
