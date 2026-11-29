// Skills and computers (docs/superpowers/specs/2026-11-27-computer-use-design.md): a skill taught in an app on a Mac
// belongs to that Mac. Its computers are the replicated table skill_machines (no row: not bound, every skill of
// before); its apps are in SKILL.md's frontmatter.
import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAIN_TABLES } from "../src/cluster.ts";
import { openDb } from "../src/db.ts";
import { SkillIndex, SkillMachines } from "../src/skills.ts";

function index(files: Record<string, string>): SkillIndex {
  const dir = mkdtempSync(join(tmpdir(), "piomio-skill-machines-"));
  for (const [name, front] of Object.entries(files)) {
    mkdirSync(join(dir, name));
    writeFileSync(join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${name} things\n${front}---\nDo ${name}.`);
  }
  const skills = new SkillIndex();
  skills.setRoots([{ source: "user", skillsDir: dir }]);
  return skills;
}

describe("a skill's computers", () => {
  it("no row: not bound; a list binds it; an empty list unbinds it", () => {
    const m = new SkillMachines(openDb(":memory:"));
    expect(m.get("mail-report")).toEqual([]);
    m.set("mail-report", ["local", "local", "mach_2"]);
    expect(m.get("mail-report")).toEqual(["local", "mach_2"]);
    m.set("notes", ["mach_2"]);
    expect([...m.all()].sort()).toEqual([["mail-report", ["local", "mach_2"]], ["notes", ["mach_2"]]]);
    m.set("mail-report", []);
    expect(m.get("mail-report")).toEqual([]);
    expect([...m.all().keys()]).toEqual(["notes"]);
  });

  it("travels to every replica, as who has a skill does", () => {
    expect(MAIN_TABLES).toContainEqual({ name: "skill_machines", pk: ["skill"] });
  });
});

describe("a skill's apps", () => {
  it("come from the frontmatter: id, name and the version it was taught in", () => {
    const skills = index({
      "mail-report": 'apps:\n  - id: com.apple.mail\n    name: Mail\n    version: "16.0"\n  - id: com.apple.TextEdit\n    name: TextEdit\n',
      "order-water": "sites:\n  - 5vodi.kz\n",
    });
    expect(skills.get("mail-report")?.apps).toEqual([{ id: "com.apple.mail", name: "Mail", version: "16.0" }, { id: "com.apple.TextEdit", name: "TextEdit" }]);
    expect(skills.get("order-water")?.apps).toEqual([]);
  });

  it("a malformed list loads as none, and the skill still loads", () => {
    const skills = index({
      text: "apps: Mail\n",
      "no-id": "apps:\n  - name: Mail\n  - 7\n  - id: com.apple.mail\n",
    });
    expect(skills.get("text")).toMatchObject({ name: "text", apps: [] });
    expect(skills.get("no-id")?.apps).toEqual([]);
  });
});
