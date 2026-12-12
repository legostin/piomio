import { describe, expect, it } from "vitest";
import { answer, RETRY_DELAYS_MS, type HubAnswer } from "../src/bridge.ts";

const noWait = async () => {};
const req = (method: string, id: number | string = 7) => JSON.stringify({ jsonrpc: "2.0", id, method, params: {} });

/** A hub that answers from a list, one per call, and counts the calls. */
function hub(...answers: Array<HubAnswer | Error>) {
  let calls = 0;
  const post = async () => {
    const a = answers[Math.min(calls++, answers.length - 1)]!;
    if (a instanceof Error) throw a;
    return a;
  };
  return { post, calls: () => calls };
}

const neterr = (code: string) => Object.assign(new Error(`connect ${code}`), { code });

describe("the MCP bridge's answers", () => {
  it("passes the hub's answer through", async () => {
    const h = hub({ status: 200, text: JSON.stringify({ jsonrpc: "2.0", id: 7, result: { tools: [] } }) });
    expect(await answer(req("tools/list"), h.post, noWait)).toEqual([{ jsonrpc: "2.0", id: 7, result: { tools: [] } }]);
  });

  it("answers a request the hub refused with an error that carries its id", async () => {
    // A 401 with an id-less JSON-RPC error and a standby's plain {"error": …}: neither answered the request before.
    for (const text of [JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Unauthorized" } }), JSON.stringify({ error: "no leader" })]) {
      const out = await answer(req("tools/call"), hub({ status: 401, text }).post, noWait);
      expect(out).toHaveLength(1);
      expect(out[0]).toMatchObject({ jsonrpc: "2.0", id: 7, error: { code: -32603 } });
      expect((out[0] as { error: { message: string } }).error.message).toMatch(/HTTP 401/);
    }
  });

  it("reads an event-stream answer", async () => {
    const h = hub({ status: 200, text: `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: "a", result: {} })}\n\n` });
    expect(await answer(req("initialize", "a"), h.post, noWait)).toEqual([{ jsonrpc: "2.0", id: "a", result: {} }]);
  });

  it("tries the handshake and the tool list again while the hub is away, then says so", async () => {
    const back = hub({ status: 502, text: "Bad Gateway" }, neterr("ECONNRESET"), { status: 200, text: JSON.stringify({ jsonrpc: "2.0", id: 7, result: {} }) });
    expect(await answer(req("initialize"), back.post, noWait)).toEqual([{ jsonrpc: "2.0", id: 7, result: {} }]);
    expect(back.calls()).toBe(3);

    const gone = hub({ status: 503, text: "" });
    const out = await answer(req("tools/list"), gone.post, noWait);
    expect(gone.calls()).toBe(RETRY_DELAYS_MS.length + 1);
    expect(out).toEqual([{ jsonrpc: "2.0", id: 7, error: { code: -32603, message: "piomio hub unreachable: HTTP 503" } }]);
  });

  it("sends a tool call again only when it never reached the hub", async () => {
    // Reset mid-call: the tool may have run, so it is not run twice.
    const reset = hub(neterr("ECONNRESET"), { status: 200, text: "{}" });
    expect(await answer(req("tools/call"), reset.post, noWait)).toMatchObject([{ id: 7, error: { message: /ECONNRESET/ } }]);
    expect(reset.calls()).toBe(1);
    const busy = hub({ status: 502, text: "" }, { status: 200, text: "{}" });
    expect(await answer(req("tools/call"), busy.post, noWait)).toMatchObject([{ id: 7, error: { message: /HTTP 502/ } }]);
    expect(busy.calls()).toBe(1);
    // Refused before anything was sent: safe to send again.
    const refused = hub(neterr("ECONNREFUSED"), { status: 200, text: JSON.stringify({ jsonrpc: "2.0", id: 7, result: { content: [] } }) });
    expect(await answer(req("tools/call"), refused.post, noWait)).toEqual([{ jsonrpc: "2.0", id: 7, result: { content: [] } }]);
    expect(refused.calls()).toBe(2);
  });

  it("answers nothing to a notification and a parse error to garbage", async () => {
    const h = hub({ status: 202, text: "" });
    expect(await answer(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }), h.post, noWait)).toEqual([]);
    expect(await answer("{nope", h.post, noWait)).toEqual([{ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }]);
  });
});
