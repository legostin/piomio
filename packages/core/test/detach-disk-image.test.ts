import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("../../../scripts/detach-disk-image.sh", import.meta.url));

function detach(mode: "retry" | "busy" | "error" | "force-fails") {
  const dir = mkdtempSync(join(tmpdir(), "detach-image-"));
  const log = join(dir, "calls");
  writeFileSync(log, "");
  const stub = (name: string, body: string) => writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  stub("sleep", 'echo "sleep $*" >> "$CALL_LOG"');
  stub("lsof", 'echo "lsof $*" >> "$CALL_LOG"; exit 1');
  stub("hdiutil", `
echo "hdiutil $*" >> "$CALL_LOG"
if [ "$1" = info ]; then exit 0; fi
if [ "$2" = -force ]; then
  if [ "$DETACH_MODE" = force-fails ]; then exit 17; fi
  exit 0
fi
if [ "$DETACH_MODE" = error ]; then echo "no such image" >&2; exit 1; fi
if [ "$DETACH_MODE" = retry ] && grep -q '^sleep ' "$CALL_LOG"; then exit 0; fi
echo "Resource busy" >&2
exit 16`);
  const result = spawnSync("bash", [script, "/tmp/test image"], {
    env: { ...process.env, PATH: dir + delimiter + process.env.PATH, CALL_LOG: log, DETACH_MODE: mode },
    encoding: "utf8",
  });
  return { status: result.status, calls: readFileSync(log, "utf8").trim().split("\n") };
}

describe("macOS disk image detach", () => {
  const normal = "hdiutil detach /tmp/test image";
  const forced = [
    normal, "sleep 2", normal, "sleep 2", normal, "sleep 2", normal, "sleep 2", normal,
    "hdiutil info", "lsof +f -- /tmp/test image", "hdiutil detach -force /tmp/test image",
  ];

  it("retries a busy image and stops after a successful detach", () => {
    expect(detach("retry")).toEqual({ status: 0, calls: [normal, "sleep 2", normal] });
  });

  it("collects diagnostics and forces detach after five busy attempts", () => {
    expect(detach("busy")).toEqual({ status: 0, calls: forced });
  });

  it("preserves other errors and a failure from force detach", () => {
    expect(detach("error")).toEqual({ status: 1, calls: [normal] });
    expect(detach("force-fails")).toEqual({ status: 17, calls: forced });
  });
});
