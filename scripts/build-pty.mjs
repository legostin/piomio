// Builds piomio-pty, the helper that owns a computer's terminals (packages/pty, Go), into
// packages/pty/bin/<platform>-<arch>/piomio-pty[.exe] — the names Node's process.platform/arch use.
//   node scripts/build-pty.mjs            this computer's platform
//   node scripts/build-pty.mjs --all      every platform Piomio ships
//   node scripts/build-pty.mjs --target darwin-arm64 --target linux-x64
// Needs Go. The version stamped in (piomio-pty --version) is the root package.json's, or PIOMIO_VERSION.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = join(root, "packages/pty");

export const TARGETS = ["darwin-arm64", "darwin-x64", "win32-x64", "linux-x64", "linux-arm64"];
const GOOS = { darwin: "darwin", win32: "windows", linux: "linux" };
const GOARCH = { arm64: "arm64", x64: "amd64" };

export function binaryPath(target) {
  return join(pkg, "bin", target, target.startsWith("win32") ? "piomio-pty.exe" : "piomio-pty");
}

const { values } = parseArgs({ options: { all: { type: "boolean" }, target: { type: "string", multiple: true } } });
const targets = values.all ? TARGETS : values.target?.length ? values.target : [`${process.platform}-${process.arch}`];
const version = process.env.PIOMIO_VERSION || JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;

try {
  execFileSync("go", ["version"], { stdio: "ignore" });
} catch {
  console.error("build-pty: Go is not installed (https://go.dev/dl/). Without it project terminals are unavailable.");
  process.exit(1);
}

for (const target of targets) {
  const [platform, arch] = target.split("-");
  if (!GOOS[platform] || !GOARCH[arch]) throw new Error(`build-pty: unknown target ${target} (${TARGETS.join(", ")})`);
  const out = binaryPath(target);
  mkdirSync(dirname(out), { recursive: true });
  execFileSync("go", ["build", "-trimpath", "-ldflags", `-s -w -X main.version=${version}`, "-o", out, "."], {
    cwd: pkg,
    stdio: "inherit",
    env: { ...process.env, CGO_ENABLED: "0", GOOS: GOOS[platform], GOARCH: GOARCH[arch], GOTOOLCHAIN: process.env.GOTOOLCHAIN || "auto" },
  });
  console.log(`built ${out.slice(root.length + 1)}`);
}
