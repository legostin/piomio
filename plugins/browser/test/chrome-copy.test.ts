// The Mac's own copy of Google Chrome for windowless runs: when it is made, when it is made again, and what is used
// when it cannot be made. The app here is a folder of small files shaped like Chrome's bundle.

import { describe, expect, it } from "vitest";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cloneApp, ownChromeCopy } from "../server/chrome-copy.ts";

const VERSIONS = "Contents/Frameworks/Google Chrome Framework.framework/Versions";

function fakeChrome(version = "158.0.1"): { root: string; app: string; executable: string; dir: string } {
  const root = mkdtempSync(join(tmpdir(), "chrome-copy-"));
  const app = join(root, "Applications", "Google Chrome.app");
  mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
  writeFileSync(join(app, "Contents/Info.plist"), `<plist><string>${version}</string></plist>`);
  writeFileSync(join(app, "Contents/MacOS/Google Chrome"), "#!/bin/sh\n", { mode: 0o755 });
  for (const v of ["157.0.9", version]) {
    mkdirSync(join(app, VERSIONS, v), { recursive: true });
    writeFileSync(join(app, VERSIONS, v, "Google Chrome Framework"), v);
  }
  symlinkSync(version, join(app, VERSIONS, "Current"));
  return { root, app, executable: join(app, "Contents/MacOS/Google Chrome"), dir: join(root, "data", "chrome") };
}

/** A plain copy standing in for the copy-on-write one (`cp -c` exists only on a Mac). */
function copier() {
  const calls: string[] = [];
  const clone = (from: string, to: string) => {
    calls.push(from);
    cpSync(from, to, { recursive: true, verbatimSymlinks: true });
  };
  return { calls, clone };
}

describe("own copy of Chrome", () => {
  it("is only made on a Mac, for an app bundle", () => {
    const { executable, dir } = fakeChrome();
    const { calls, clone } = copier();
    expect(ownChromeCopy(executable, dir, { platform: "linux", clone })).toBe(executable);
    expect(ownChromeCopy("/usr/bin/google-chrome", dir, { platform: "darwin", clone })).toBe("/usr/bin/google-chrome");
    expect(calls).toEqual([]);
    expect(existsSync(dir)).toBe(false);
  });

  it("copies the app and launches the copy", () => {
    const { executable, dir } = fakeChrome();
    const { clone } = copier();
    const own = ownChromeCopy(executable, dir, { platform: "darwin", clone });
    expect(own).toBe(join(dir, "Google Chrome.app/Contents/MacOS/Google Chrome"));
    expect(readFileSync(own, "utf8")).toBe("#!/bin/sh\n");
    expect(readFileSync(join(dir, "Google Chrome.app/Contents/Info.plist"), "utf8")).toContain("158.0.1");
  });

  it("leaves out the versions Chrome keeps from before an update", () => {
    const { executable, dir } = fakeChrome();
    ownChromeCopy(executable, dir, { platform: "darwin", clone: copier().clone });
    const versions = join(dir, "Google Chrome.app", VERSIONS);
    expect(readdirSync(versions).sort()).toEqual(["158.0.1", "Current"]);
    expect(readlinkSync(join(versions, "Current"))).toBe("158.0.1");
  });

  it("keeps the copy until Chrome is updated", () => {
    const { app, executable, dir } = fakeChrome();
    const { calls, clone } = copier();
    const first = ownChromeCopy(executable, dir, { platform: "darwin", clone });
    expect(ownChromeCopy(executable, dir, { platform: "darwin", clone })).toBe(first);
    expect(calls.length).toBe(1);
    writeFileSync(join(app, "Contents/Info.plist"), "<plist><string>159.0.0</string></plist>");
    expect(ownChromeCopy(executable, dir, { platform: "darwin", clone })).toBe(first);
    expect(calls.length).toBe(2);
    expect(readFileSync(join(dir, "Google Chrome.app/Contents/Info.plist"), "utf8")).toContain("159.0.0");
    expect(existsSync(`${dir}.old`)).toBe(false);
    expect(existsSync(`${dir}.new`)).toBe(false);
  });

  it("launches Chrome itself when the copy cannot be made, and leaves nothing half-made", () => {
    const { executable, dir } = fakeChrome();
    const warnings: string[] = [];
    const log = { warn: (m: string) => warnings.push(m) };
    const half = (from: string, to: string) => {
      mkdirSync(join(to, "Contents"), { recursive: true });
      writeFileSync(join(to, "Contents/Info.plist"), readFileSync(join(from, "Contents/Info.plist")));
      throw new Error("no space left on device");
    };
    expect(ownChromeCopy(executable, dir, { platform: "darwin", clone: half, log })).toBe(executable);
    expect(warnings.join("\n")).toContain("no space left on device");
    expect(existsSync(dir)).toBe(false);
    expect(existsSync(`${dir}.new`)).toBe(false);
    // The next launch makes it.
    expect(ownChromeCopy(executable, dir, { platform: "darwin", clone: copier().clone, log })).toBe(join(dir, "Google Chrome.app/Contents/MacOS/Google Chrome"));
  });

  it("keeps the copy it has when a newer one cannot be made", () => {
    const { app, executable, dir } = fakeChrome();
    const own = ownChromeCopy(executable, dir, { platform: "darwin", clone: copier().clone });
    writeFileSync(join(app, "Contents/Info.plist"), "<plist><string>159.0.0</string></plist>");
    const failing = () => {
      throw new Error("cp: clonefile failed");
    };
    // The app itself is launched this time (the copy is of the version before), and the old copy is still whole.
    expect(ownChromeCopy(executable, dir, { platform: "darwin", clone: failing })).toBe(executable);
    expect(readFileSync(own, "utf8")).toBe("#!/bin/sh\n");
    expect(readFileSync(join(dir, "Google Chrome.app/Contents/Info.plist"), "utf8")).toContain("158.0.1");
  });

  it("does not copy to another disk: there a copy takes real space", () => {
    const { app, executable, dir } = fakeChrome();
    const { calls, clone } = copier();
    const warnings: string[] = [];
    const volumeOf = (p: string) => (p.startsWith(app) ? 1 : 2);
    expect(ownChromeCopy(executable, dir, { platform: "darwin", clone, volumeOf, log: { warn: (m) => warnings.push(m) } })).toBe(executable);
    expect(calls).toEqual([]);
    expect(warnings.length).toBe(1);
  });

  it.skipIf(process.platform !== "darwin")("clones on a Mac with what the app's files are: modes and links", () => {
    const { app, root } = fakeChrome();
    const to = join(root, "clone", "Google Chrome.app");
    mkdirSync(join(root, "clone"));
    cloneApp(app, to);
    expect(statSync(join(to, "Contents/MacOS/Google Chrome")).mode & 0o111).toBe(0o111);
    expect(readlinkSync(join(to, VERSIONS, "Current"))).toBe("158.0.1");
    expect(readFileSync(join(to, VERSIONS, "157.0.9", "Google Chrome Framework"), "utf8")).toBe("157.0.9");
  });
});
