// Data streams' tables and events (docs/superpowers/specs/2026-11-29-dashboards-streams-design.md): every replica
// carries the three tables, and the apps hear what changes.
import { describe, expect, it } from "vitest";
import { toUiEvent } from "../src/bus.ts";
import { MAIN_TABLES } from "../src/cluster.ts";
import { openDb } from "../src/db.ts";

describe("data streams' schema", () => {
  it("has the three tables and replicates them", () => {
    const db = openDb(":memory:");
    for (const tbl of ["streams", "stream_chunks", "stream_items"]) {
      expect(db.prepare("select 1 from sqlite_master where type = 'table' and name = ?").get(tbl), tbl).toBeTruthy();
      expect(MAIN_TABLES.filter((x) => x.name === tbl), tbl).toHaveLength(1);
    }
    expect(MAIN_TABLES.find((x) => x.name === "streams")!.pk).toEqual(["id"]);
    expect(MAIN_TABLES.find((x) => x.name === "stream_chunks")!.pk).toEqual(["stream_id", "start"]);
    expect(MAIN_TABLES.find((x) => x.name === "stream_items")!.pk).toEqual(["stream_id", "key"]);
  });

  it("passes stream events on to the apps", () => {
    expect(toUiEvent("stream.points", { id: "str_1", points: [[1, 2]] })).toEqual({ type: "stream.points", data: { id: "str_1", points: [[1, 2]] } });
    for (const n of ["stream.updated", "stream.deleted", "stream.items"]) expect(toUiEvent(n, { id: "str_1" })?.type).toBe(n);
  });
});
