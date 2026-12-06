// "Don't sleep" on this computer (the machines block's cup, hub_keep_awake): a system helper keeps it awake until a
// time or until it is turned off. macOS: caffeinate; Linux: systemd-inhibit; Windows: SetThreadExecutionState from
// PowerShell. The helper also watches this process and ends with it, so a crash never leaves the computer awake.

import { spawn, type ChildProcess } from "node:child_process";

/** Keeping awake now; `until` (ms since the epoch) when it ends by itself, none: until it is turned off. */
export interface KeepAwakeState {
  until?: number;
}

export interface AwakeCommand {
  cmd: string;
  args: string[];
}

/** How the helper is started on `platform` for `seconds` (none: no end), ending early when process `pid` is gone. */
export function awakeCommand(platform: NodeJS.Platform, pid: number, seconds?: number): AwakeCommand | undefined {
  const secs = seconds === undefined ? undefined : Math.max(1, Math.ceil(seconds));
  if (platform === "darwin") {
    // -d display, -i idle sleep, -m disk, -s system sleep on power; -w ends with the process.
    return {
      cmd: "/usr/bin/caffeinate",
      args: ["-dims", "-w", String(pid), ...(secs ? ["-t", String(secs)] : [])],
    };
  }
  if (platform === "linux") {
    const end = secs ? `$(( $(date +%s) + ${secs} ))` : "0";
    const loop = `end=${end}; while kill -0 ${pid} 2>/dev/null && { [ "$end" = 0 ] || [ "$(date +%s)" -lt "$end" ]; }; do sleep 5; done`;
    return {
      cmd: "systemd-inhibit",
      args: ["--what=idle:sleep", "--who=Piomio", "--why=Keep awake", "--mode=block", "sh", "-c", loop],
    };
  }
  if (platform === "win32") {
    const script = [
      `$t = Add-Type -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);' -Name Awake -Namespace Piomio -PassThru`,
      // ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED
      `$null = $t::SetThreadExecutionState([uint32]2147483651)`,
      `$end = ${secs ? `(Get-Date).AddSeconds(${secs})` : "$null"}`,
      `while ((Get-Process -Id ${pid} -ErrorAction SilentlyContinue) -and (-not $end -or (Get-Date) -lt $end)) { Start-Sleep -Seconds 5 }`,
    ].join("; ");
    return {
      cmd: "powershell.exe",
      args: ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
    };
  }
  return undefined;
}

export interface KeepAwakeOptions {
  platform?: NodeJS.Platform;
  now?: () => number;
  run?: (c: AwakeCommand) => ChildProcess;
  /** The state changed by itself: the time ran out, or the helper ended. */
  onChange?: (s: KeepAwakeState | undefined) => void;
  log?: (line: string) => void;
}

export class KeepAwake {
  private child?: ChildProcess;
  private current?: KeepAwakeState;
  private timer?: NodeJS.Timeout;
  private o: KeepAwakeOptions;

  constructor(o: KeepAwakeOptions = {}) {
    this.o = o;
  }

  /** This computer can be kept awake. */
  get supported(): boolean {
    return !!awakeCommand(this.o.platform ?? process.platform, process.pid);
  }

  state(): KeepAwakeState | undefined {
    if (this.current?.until !== undefined && this.current.until <= this.now()) this.end();
    return this.current ? { ...this.current } : undefined;
  }

  /** Keep awake for `seconds` (none: until turned off), or `false`: let it sleep again. Throws where it cannot. */
  set(seconds: number | undefined | false): KeepAwakeState | undefined {
    this.end();
    if (seconds === false) return undefined;
    if (seconds !== undefined && !(seconds > 0)) throw new Error("keep awake: seconds must be positive");
    const c = awakeCommand(this.o.platform ?? process.platform, process.pid, seconds);
    if (!c) throw new Error(`keeping this computer awake is not supported on ${this.o.platform ?? process.platform}`);
    // Its own process group off Windows, so ending it ends what it runs (systemd-inhibit's shell loop) too.
    const child = (
      this.o.run ??
      ((x) =>
        spawn(x.cmd, x.args, {
          stdio: "ignore",
          windowsHide: true,
          detached: process.platform !== "win32",
        }))
    )(c);
    this.child = child;
    this.current = seconds === undefined ? {} : { until: this.now() + seconds * 1000 };
    const gone = (why: string) => {
      if (this.child !== child) return;
      this.o.log?.(`keep awake ended: ${why}`);
      this.end();
      this.o.onChange?.(undefined);
    };
    child.on("error", (e) => gone(e.message));
    child.on("exit", (code) => gone(`helper exited (${code})`));
    if (seconds !== undefined) {
      this.timer = setTimeout(() => {
        this.end();
        this.o.onChange?.(undefined);
      }, seconds * 1000);
      this.timer.unref?.();
    }
    return { ...this.current };
  }

  private end(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    const child = this.child;
    this.child = undefined;
    this.current = undefined;
    if (child && child.exitCode === null && !child.killed) {
      try {
        if (child.pid && process.platform !== "win32" && !this.o.run) process.kill(-child.pid);
        else child.kill();
      } catch {
        /* already gone */
      }
    }
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }
}
