// A refresh token is spent once: the connection's stream and a call that are refused at the same moment both renew,
// and a server that rotates refresh tokens would end the sign-in at the second use of the old one (mcp/oauth.ts).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { McpOAuth } from "../src/mcp/oauth.ts";

describe("renewing an integration's sign-in", () => {
  let server: Server;
  let url = "";
  let asked: string[] = [];
  let refuse = false;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const p = new URLSearchParams(Buffer.concat(chunks).toString());
        asked.push(`${p.get("grant_type")}:${p.get("refresh_token") ?? p.get("code")}`);
        // Slow enough for a second asker to arrive while the first is on its way.
        setTimeout(() => {
          if (refuse) return res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "invalid_grant" }));
          res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ access_token: `at-${asked.length}`, token_type: "Bearer", refresh_token: "rt-next" }));
        }, 30);
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    url = `http://127.0.0.1:${(server.address() as any).port}/token`;
  });

  afterAll(() => {
    server.close();
  });

  const provider = () => new McpOAuth({ server: "notes", vault: {} as any, redirectUri: "http://localhost/oauth/mcp" });
  const renew = (o: McpOAuth, token: string, grant = "refresh_token") =>
    o.fetch(url, { method: "POST", body: new URLSearchParams(grant === "refresh_token" ? { grant_type: grant, refresh_token: token } : { grant_type: grant, code: token }) });

  it("asks the server once when two renew with the same refresh token at the same moment, and both get the answer", async () => {
    asked = [];
    const o = provider();
    const [a, b] = await Promise.all([renew(o, "rt-1"), renew(o, "rt-1")]);
    expect(asked).toEqual(["refresh_token:rt-1"]);
    expect(await a.json()).toMatchObject({ access_token: "at-1", refresh_token: "rt-next" });
    expect(await b.json()).toMatchObject({ access_token: "at-1", refresh_token: "rt-next" });
  });

  it("gives the same answer to one that comes right after, and asks again for another refresh token", async () => {
    asked = [];
    const o = provider();
    await (await renew(o, "rt-1")).text();
    expect(await (await renew(o, "rt-1")).json()).toMatchObject({ access_token: "at-1" });
    expect(asked).toEqual(["refresh_token:rt-1"]);
    expect(await (await renew(o, "rt-next")).json()).toMatchObject({ access_token: "at-2" });
    expect(asked).toEqual(["refresh_token:rt-1", "refresh_token:rt-next"]);
  });

  it("does not keep a renewal the server refused", async () => {
    asked = [];
    refuse = true;
    const o = provider();
    expect((await renew(o, "rt-1")).status).toBe(400);
    refuse = false;
    expect((await renew(o, "rt-1")).status).toBe(200);
    expect(asked).toHaveLength(2);
  });

  it("leaves every other request alone: a sign-in's code is exchanged each time", async () => {
    asked = [];
    const o = provider();
    await Promise.all([renew(o, "code-1", "authorization_code"), renew(o, "code-1", "authorization_code")]);
    expect(asked).toEqual(["authorization_code:code-1", "authorization_code:code-1"]);
  });
});
