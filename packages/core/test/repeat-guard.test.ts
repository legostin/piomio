// The same work started again and again on its own waits for the person (repeat-guard.ts). The case it comes from:
// 2026-12-12, "Deploy the sessions fix to legost.in", seven attempts in 45 minutes after one "deploy it yourself".
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { repeatedText, repeatedWork, sameWork, workWords } from "../src/repeat-guard.ts";

describe("the same work", () => {
  it("is named alike whatever the attempt is called", () => {
    expect([...workWords("Выкладка правки сессий на legost.in (4-я попытка)")]).toEqual(["выкладка", "правки", "сессий", "на", "legost.in"]);
    expect(sameWork("Выкладка правки сессий на legost.in", "Выкладка правки сессий на legost.in (вручную, без patch)")).toBe(true);
    expect(sameWork("Deploy the fix", "Deploy the fix: final attempt 3")).toBe(true);
  });

  it("is not another step of the same project", () => {
    expect(sameWork("Выкладка правки сессий на legost.in", "Коммит правки сессий в репозиторий legost.in")).toBe(false);
    expect(sameWork("Очистка sessions на legost.in", "Подмена sessions на legost.in: финал")).toBe(false);
  });
});

describe("another attempt", () => {
  const db = () => {
    const d = new DatabaseSync(":memory:");
    d.exec(
      "create table tasks(id text, title text, status text, result text, agent_id text, parent_conversation_id text, created_by text, created_at text, updated_at text);" +
        "create table messages(conversation_id text, role text, created_at text);",
    );
    return d;
  };
  const at = (min: number) => new Date(Date.UTC(2026, 11, 12, 16, min)).toISOString();
  const task = (d: DatabaseSync, id: string, title: string, start: number, end: number | undefined, result = "") =>
    d.prepare("insert into tasks values (?,?,?,?,?,?,?,?,?)").run(id, title, end === undefined ? "running" : "done", result, "assistant", "c1", "agent", at(start), at(end ?? start));
  const said = (d: DatabaseSync, min: number) => d.prepare("insert into messages values (?,?,?)").run("c1", "user", at(min));
  const ask = (d: DatabaseSync, min: number, title = "Выкладка правки сессий на legost.in (ещё раз)") => repeatedWork(d as any, { conversationId: "c1", agentId: "assistant", title, now: Date.parse(at(min)) });

  it("starts the first two on the agent's own", () => {
    const d = db();
    said(d, 0);
    expect(ask(d, 1)).toBeUndefined();
    task(d, "t1", "Выкладка правки сессий на legost.in", 1, 3);
    expect(ask(d, 4)).toBeUndefined();
  });

  it("waits for the person after two that they did not answer", () => {
    const d = db();
    said(d, 0);
    task(d, "t1", "Выкладка правки сессий на legost.in", 1, 3);
    task(d, "t2", "Выкладка правки сессий на legost.in (вручную)", 4, 14, "rolled back: four 500s");
    const again = ask(d, 31);
    expect(again?.map((a) => a.id)).toEqual(["t1", "t2"]);
    expect(repeatedText(again!)).toMatch(/Not started: this work was already started 2 times[\s\S]*rolled back: four 500s[\s\S]*hub_access/);
    // The person wrote while the last one still ran: they had not seen how it ended.
    said(d, 10);
    expect(ask(d, 31)).toBeDefined();
  });

  it("starts again once the person wrote after the last one ended", () => {
    const d = db();
    task(d, "t1", "Deploy the fix", 1, 3);
    task(d, "t2", "Deploy the fix (2)", 4, 14);
    said(d, 15);
    expect(ask(d, 16, "Deploy the fix (3)")).toBeUndefined();
  });

  it("never starts one while the same work still runs twice", () => {
    const d = db();
    said(d, 0);
    task(d, "t1", "Deploy the fix", 1, 3);
    task(d, "t2", "Deploy the fix again", 4, undefined);
    said(d, 5);
    expect(ask(d, 6, "Deploy the fix (3)")).toBeDefined();
  });

  it("counts other work and other agents apart", () => {
    const d = db();
    task(d, "t1", "Deploy the fix", 1, 3);
    task(d, "t2", "Deploy the fix (2)", 4, 6);
    expect(ask(d, 7, "Commit the fix to the repository")).toBeUndefined();
    expect(repeatedWork(d as any, { conversationId: "c1", agentId: "pio", title: "Deploy the fix", now: Date.parse(at(7)) })).toBeUndefined();
    // Yesterday's attempts are another day's work.
    expect(ask(d, 7 + 7 * 60, "Deploy the fix")).toBeUndefined();
  });
});
