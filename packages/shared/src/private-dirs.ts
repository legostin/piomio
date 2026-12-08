// The person's credentials and private stores in a home folder: no agent's tool reads them, on the hub
// (native-permissions.ts) and on every computer (a node's sandboxed project commands).
import { homedir } from "node:os";
import { join } from "node:path";

/** Credentials and private stores in a home folder that no agent's tool reads (relative to the home); machines.ts checks other computers' commands against them too. */
export const PRIVATE = [
  ".ssh",
  ".gnupg",
  ".aws",
  ".azure",
  ".kube",
  ".docker",
  ".netrc",
  ".npmrc",
  ".pypirc",
  ".git-credentials",
  ".password-store",
  ".config/gh",
  ".config/gcloud",
  ".local/share/keyrings",
  ".codex",
  ".claude/.credentials.json",
  ".claude.json",
  "Library/Keychains",
  "Library/Cookies",
  "Library/Messages",
  "Library/Mail",
  "Library/Safari",
  "Library/Application Support/Google/Chrome",
  "Library/Application Support/Firefox",
  "Library/Application Support/BraveSoftware",
  "Library/Application Support/Microsoft Edge",
  "Library/Application Support/Arc",
  "Library/Application Support/1Password",
  "Library/Application Support/com.apple.TCC",
  "Library/Group Containers/group.com.apple.notes",
];

/** The person's credentials and private stores in `home`, which no agent's tool reads. */
export function privateDirs(home = homedir()): string[] {
  return PRIVATE.map((p) => join(home, p));
}

/** System folders no project lives in (macOS, Linux, Windows); temp folders are writable anyway. */
export const SYSTEM_DIRS = [
  "/System",
  "/Library",
  "/Applications",
  "/usr",
  "/bin",
  "/sbin",
  "/etc",
  "/private/etc",
  "/var/db",
  "/private/var/db",
  "/var/root",
  "/private/var/root",
  "/dev",
  "/proc",
  "/sys",
  "/boot",
  "C:\\Windows",
  "C:\\Program Files",
];
