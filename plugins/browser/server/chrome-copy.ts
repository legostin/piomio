// A Mac's windowless Chrome runs from the hub's own copy of the app.
//
// macOS sends a click on an app's Dock icon, a link and `open` to a process of that app that is already running, and
// it tells apps apart by their files on disk. A windowless Chrome started from /Applications is such a process: with it
// running, the person's click on Chrome went to it and nothing opened. A symlink to the app is still the same files;
// a copy is another app to macOS, and it keeps finding the person's Chrome in /Applications for the icon and for links.
// The copy is copy-on-write (APFS): it takes no disk space and a fraction of a second.

import { execFile, execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

export interface OwnCopyOptions {
  platform?: NodeJS.Platform;
  /** Copies the app folder `from` to the new folder `to`. */
  clone?: (from: string, to: string) => void;
  /** The disk a path is on: a copy to another disk cannot share the files and would take their full size. */
  volumeOf?: (path: string) => number;
  log?: { warn(message: string): void };
}

const LSREGISTER = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";

/** `cp -c` clones files; Node's own copy, with its clone flag too, writes them out in full on a Mac. */
export function cloneApp(from: string, to: string): void {
  execFileSync("/bin/cp", ["-Rc", from, to], { stdio: ["ignore", "ignore", "pipe"], timeout: 120_000 });
}

/**
 * Chrome keeps the versions from before an update inside its app until nothing runs from them. Cloned, they would
 * hold their space (750 MB each) after Chrome itself drops them.
 */
function dropOldVersions(app: string): void {
  const frameworks = join(app, "Contents", "Frameworks");
  if (!existsSync(frameworks)) return;
  for (const name of readdirSync(frameworks)) {
    const versions = join(frameworks, name, "Versions");
    const current = join(versions, "Current");
    if (!lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) continue;
    const keep = readlinkSync(current);
    for (const v of readdirSync(versions)) if (v !== "Current" && v !== keep) rmSync(join(versions, v), { recursive: true, force: true });
  }
}

/**
 * The executable to launch windowless: the same one inside the hub's copy of the app in `dir`, made now when there is
 * none or Chrome was updated since. Not on a Mac, or when the copy cannot be made, it is `executable` itself.
 */
export function ownChromeCopy(executable: string, dir: string, o: OwnCopyOptions = {}): string {
  if ((o.platform ?? process.platform) !== "darwin") return executable;
  const app = /^(.+\.app)\/Contents\/MacOS\/[^/]+$/.exec(executable)?.[1];
  if (!app) return executable;
  const copy = join(dir, basename(app));
  const own = join(copy, executable.slice(app.length + 1));
  const fresh = `${dir}.new`;
  const old = `${dir}.old`;
  try {
    // Every update changes the version in Info.plist.
    const plist = readFileSync(join(app, "Contents", "Info.plist"));
    if (existsSync(own) && existsSync(join(copy, "Contents", "Info.plist")) && readFileSync(join(copy, "Contents", "Info.plist")).equals(plist)) return own;
    mkdirSync(dirname(dir), { recursive: true });
    const volumeOf = o.volumeOf ?? ((p: string) => statSync(p).dev);
    if (volumeOf(app) !== volumeOf(dirname(dir))) throw new Error("the app is on another disk than the hub's data");
    // Made aside and moved into place whole, the one before moved out whole: a copy cut short, or one half deleted,
    // must not pass for a finished one.
    removeCopy(fresh);
    removeCopy(old);
    mkdirSync(fresh, { recursive: true });
    (o.clone ?? cloneApp)(app, join(fresh, basename(app)));
    dropOldVersions(join(fresh, basename(app)));
    if (existsSync(dir)) renameSync(dir, old);
    renameSync(fresh, dir);
    removeCopy(old);
    return own;
  } catch (e: any) {
    removeCopy(fresh);
    const detail = String(e?.stderr?.toString?.().trim() || e?.message || e).split("\n")[0];
    o.log?.warn(`no own copy of ${basename(app)} (${detail}): launching the app itself, so its Dock icon may not answer while the browser runs`);
    return executable;
  }
}

/** Deletes a copy (or what is left of one); what cannot be deleted now is tried again before the next copy. */
export function removeCopy(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* in use or not ours to delete */
  }
}

/**
 * macOS lists every app it has seen run, the copy too. It goes on choosing the one in /Applications for links and
 * the icon; taking the copy off the list keeps it out of the "Open With" menus as well. Asked after each launch.
 */
export function unlistCopy(executable: string, platform: NodeJS.Platform = process.platform): void {
  const app = /^(.+\.app)\/Contents\/MacOS\/[^/]+$/.exec(executable)?.[1];
  if (platform !== "darwin" || !app) return;
  try {
    execFile(LSREGISTER, ["-u", app], { timeout: 10_000 }, () => {}).unref();
  } catch {
    /* only tidiness: the browser runs either way */
  }
}
