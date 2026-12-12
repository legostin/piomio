// The desktop installers' shared launcher and stage (packaging/desktop) and the text the macOS build generates
// (packaging/macos).
import { describe, expect, it } from "vitest";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
// @ts-ignore: plain ESM helpers without type declarations
import { RESOLVE_HOOK, defaultDataDir, desktopPorts, hubEnv, openUrl, setupCode } from "../../../packaging/desktop/launch.mjs";
// @ts-ignore
import { resolveWorkspace, workspaces } from "../../../packaging/desktop/resolve.mjs";
// @ts-ignore
import { TAILNET_TARGETS, goBinaries, removeDanglingLinks, wanted } from "../../../packaging/desktop/stage.mjs";
// @ts-ignore
import { loadCatalogs } from "../../../packaging/desktop/locales.mjs";
// @ts-ignore
import { distributionXml, installerPage } from "../../../packaging/macos/generate.mjs";
// @ts-ignore
import { machOFiles, tauriEnv } from "../../../packaging/macos/sign.mjs";
// @ts-ignore
import { latestJson } from "../../../packaging/desktop/latest-json.mjs";
// @ts-ignore
import { nsisHooks, nsisString, toastActivatorKeys } from "../../../packaging/windows/generate.mjs";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const tmp = () => mkdtempSync(join(tmpdir(), "owl-desktop-"));

describe("desktop launcher", () => {
  it("stages the hub without the desktop app's own sources", () => {
    expect(wanted(join(ROOT, "packages", "core", "src", "cli.ts"))).toBe(true);
    expect(wanted(join(ROOT, "packages", "desktop", "package.json"))).toBe(true);
    expect(wanted(join(ROOT, "packages", "desktop", "src-tauri", "target", "release", "piomio"))).toBe(false);
    expect(wanted(join(ROOT, "packages", "desktop", "ui", "src", "main.ts"))).toBe(false);
    expect(wanted(join(ROOT, "packages", "core", "test", "hub.test.ts"))).toBe(false);
    // The Tailscale node ships as the target's binaries only (stage() copies them), not its Go sources.
    expect(wanted(join(ROOT, "packages", "tailnet"))).toBe(true);
    expect(wanted(join(ROOT, "packages", "tailnet", "main.go"))).toBe(false);
    expect(wanted(join(ROOT, "packages", "tailnet", "bin", "linux-x64", "piomio-tailnet"))).toBe(false);
    // Integrations ship built, like plugins; their template is the agents' skill and ships whole.
    expect(wanted(join(ROOT, "integrations", "weather", "ui", "dist", "index.js"))).toBe(true);
    expect(wanted(join(ROOT, "integrations", "weather", "ui", "src", "index.tsx"))).toBe(false);
    expect(wanted(join(ROOT, "integrations", "weather", "test", "weather.test.ts"))).toBe(false);
    expect(wanted(join(ROOT, "integrations", "_template", "ui", "src", "index.tsx"))).toBe(true);
    expect(wanted(join(ROOT, "integrations", "_template", "test", "sun.test.ts"))).toBe(true);
  });

  it("stages the Tailscale node for every target, and no other Go helper", () => {
    // Binaries per architecture, no Go sources.
    expect(wanted(join(ROOT, "packages", "tailnet", "main.go"))).toBe(false);
    expect(wanted(join(ROOT, "packages", "tailnet", "bin", "darwin-arm64", "piomio-tailnet"))).toBe(false);
    for (const target of ["win-x64", "darwin", "linux-x64", "linux-arm64"]) {
      const bins: string[] = goBinaries(target);
      expect(bins).toEqual((TAILNET_TARGETS[target] as string[]).map((t) => `packages/tailnet/bin/${t}`));
    }
  });

  it("leaves behind a plugin folder without a manifest, as the hub does not load one", () => {
    const root = tmp();
    // A removed plugin's build output left in a local checkout, next to a plugin that is still there.
    mkdirSync(join(root, "plugins", "triggers", "ui", "dist"), { recursive: true });
    writeFileSync(join(root, "plugins", "triggers", "ui", "dist", "index.js"), "export {}");
    for (const [top, id] of [["plugins", "memory"], ["integrations", "weather"]]) {
      mkdirSync(join(root, top, id, ".piomio-plugin"), { recursive: true });
      writeFileSync(join(root, top, id, ".piomio-plugin", "plugin.json"), JSON.stringify({ id }));
    }
    // A Claude Code plugin is one too.
    mkdirSync(join(root, "plugins", "claude-only", ".claude-plugin"), { recursive: true });
    writeFileSync(join(root, "plugins", "claude-only", ".claude-plugin", "plugin.json"), JSON.stringify({ name: "claude-only" }));
    writeFileSync(join(root, "integrations", "README.md"), "# Integrations");
    expect(wanted(join(root, "plugins", "triggers"), root)).toBe(false);
    expect(wanted(join(root, "plugins", "triggers", "ui", "dist", "index.js"), root)).toBe(false);
    expect(wanted(join(root, "plugins", "memory"), root)).toBe(true);
    expect(wanted(join(root, "plugins", "memory", ".piomio-plugin", "plugin.json"), root)).toBe(true);
    expect(wanted(join(root, "plugins", "claude-only"), root)).toBe(true);
    expect(wanted(join(root, "integrations", "weather"), root)).toBe(true);
    expect(wanted(join(root, "integrations", "README.md"), root)).toBe(true);
    // Every plugin and integration in this checkout ships. A folder with no package.json and no manifest is only
    // build output a removed plugin left in a local checkout (git ignores it), never one that ships.
    const isPlugin = (dir: string) =>
      ["package.json", ".piomio-plugin/plugin.json", ".claude-plugin/plugin.json", ".codex-plugin/plugin.json"].some((f) => existsSync(join(dir, f)));
    for (const top of ["plugins", "integrations"])
      for (const d of readdirSync(join(ROOT, top), { withFileTypes: true }))
        if (d.isDirectory() && isPlugin(join(ROOT, top, d.name))) expect(wanted(join(ROOT, top, d.name)), `${top}/${d.name}`).toBe(true);
  });

  it("keeps data in the user's profile", () => {
    expect(defaultDataDir({ LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" }, "win32", "C:\\Users\\u")).toBe(join("C:\\Users\\u\\AppData\\Local", "Piomio"));
    expect(defaultDataDir({}, "darwin", "/Users/u")).toBe(join("/Users/u", "Library", "Application Support", "Piomio"));
  });

  it("keeps an Owlbot install's data folder, where agents' messages point", () => {
    const home = tmp();
    const support = join(home, "Library", "Application Support");
    mkdirSync(join(support, "Owlbot"), { recursive: true });
    expect(defaultDataDir({}, "darwin", home)).toBe(join(support, "Owlbot"));
    mkdirSync(join(support, "Piomio"));
    expect(defaultDataDir({}, "darwin", home)).toBe(join(support, "Piomio"));
  });

  it("reads ports from desktop.json and keeps one setup code", () => {
    const data = tmp();
    expect(desktopPorts(data)).toEqual({ port: 41780, consolePort: 41781, egressPort: 41789 });
    writeFileSync(join(data, "desktop.json"), JSON.stringify({ port: 18080 }));
    expect(desktopPorts(data)).toEqual({ port: 18080, consolePort: 18081, egressPort: 18089 });
    // The test build's ports (PIOMIO_DESKTOP_PORT from the app) come only when desktop.json has none.
    expect(desktopPorts(data, { PIOMIO_DESKTOP_PORT: "41790" }).port).toBe(18080);
    expect(desktopPorts(tmp(), { PIOMIO_DESKTOP_PORT: "41790" })).toEqual({ port: 41790, consolePort: 41791, egressPort: 41799 });
    const code = setupCode(data);
    expect(code).toMatch(/^[\w-]{12,64}$/);
    expect(setupCode(data)).toBe(code);
  });

  it("gives the hub its settings without overriding the caller's, and loads the resolve hook once", () => {
    const data = tmp();
    const env = hubEnv({ PIOMIO_PORT: "9999", NODE_OPTIONS: "--max-old-space-size=512" }, data);
    expect(env.PIOMIO_PORT).toBe("9999");
    expect(env.PIOMIO_DATA_DIR).toBe(data);
    expect(env.PIOMIO_PUBLIC_URL).toBe("http://localhost:41780");
    expect(env.PIOMIO_INSTALL_CLIS).toBe("1");
    expect(env.PIOMIO_DESKTOP).toBe("1");
    expect(env.PIOMIO_BRAIN_HOME).toBe(homedir());
    expect(env.PIOMIO_SETUP_TOKEN).toBe(readFileSync(join(data, "setup-code"), "utf8").trim());
    expect(env.NODE_OPTIONS).toBe(`--max-old-space-size=512 --import=${RESOLVE_HOOK}`);
    expect(hubEnv(env, data).NODE_OPTIONS).toBe(env.NODE_OPTIONS);
  });

  it("opens the setup form with the code until a password is set", async () => {
    const data = tmp();
    const code = setupCode(data);
    const answer = (hasPassword: boolean) => async () => new Response(JSON.stringify({ hasPassword }));
    expect(await openUrl(data, { fetchImpl: answer(false) })).toEqual({ ready: true, url: `http://localhost:41780/#setup=${code}` });
    expect(await openUrl(data, { fetchImpl: answer(true) })).toEqual({ ready: true, url: "http://localhost:41780/" });
    const down = async () => {
      throw new Error("ECONNREFUSED");
    };
    expect(await openUrl(data, { fetchImpl: down, timeoutMs: 600 })).toEqual({ ready: false, url: "http://localhost:41780/" });
  });

  it("resolves @piomio/* to the workspace folders without node_modules links", () => {
    const table = workspaces(ROOT);
    const shared = resolveWorkspace("@piomio/shared", table);
    expect(shared && fileURLToPath(shared)).toBe(join(ROOT, "packages", "shared", table.get("@piomio/shared").exports["."] ?? table.get("@piomio/shared").exports));
    expect(resolveWorkspace("@piomio/no-such-package", table)).toBeUndefined();
    expect(resolveWorkspace("react", table)).toBeUndefined();
  });

  // Windows creates links only with developer mode on.
  it.skipIf(process.platform === "win32")("drops links whose target is gone, keeps the others", () => {
    const app = tmp();
    mkdirSync(join(app, "runtime", "bin"), { recursive: true });
    writeFileSync(join(app, "runtime", "npm-cli.js"), "");
    symlinkSync("../npm-cli.js", join(app, "runtime", "bin", "npm"));
    symlinkSync("../lib/node_modules/corepack/dist/corepack.js", join(app, "runtime", "bin", "corepack"));
    expect(removeDanglingLinks(app)).toBe(1);
    expect(lstatSync(join(app, "runtime", "bin", "npm")).isSymbolicLink()).toBe(true);
    expect(existsSync(join(app, "runtime", "bin", "corepack"))).toBe(false);
  });
});

describe("installer text", () => {
  const catalogs = loadCatalogs();

  it("writes NSIS strings", () => {
    expect(nsisString('Say "hi"\nfor $5')).toBe('"Say $\\"hi$\\"$\\nfor $$5"');
  });

  it("builds the NSIS hooks: the data question in both languages, a start after a silent install", () => {
    const hooks: string = nsisHooks(catalogs);
    expect(hooks).toContain("!macro NSIS_HOOK_POSTUNINSTALL");
    expect(hooks).toContain("${If} $LANGUAGE == 1049");
    expect(hooks).toContain("$LOCALAPPDATA\\Piomio");
    expect(hooks).toContain("Удалить и ваши данные Piomio");
    expect(hooks).toContain('Exec \'"$INSTDIR\\Piomio.exe" --background\'');
    expect(hooks).not.toContain("{dir}");
    const test: string = nsisHooks(catalogs, "Piomio Test");
    expect(test).toContain('Exec \'"$INSTDIR\\Piomio Test.exe" --background\'');
    expect(test).toContain('RMDir /r "$LOCALAPPDATA\\Piomio Test"');
  });

  it("has the uninstaller take away what the app registered for its notifications, each build its own", () => {
    // The names the app writes (src-tauri notify/registered.rs reads the same file and checks the same words).
    expect(toastActivatorKeys("ai.piomio.app")).toEqual(["Software\\Classes\\AppUserModelId\\ai.piomio.app", "Software\\Classes\\CLSID\\{6F1D2C5E-8A34-4B0F-9D27-3C1E5A7B9F42}"]);
    expect(toastActivatorKeys("ai.piomio.test")).toEqual(["Software\\Classes\\AppUserModelId\\ai.piomio.test", "Software\\Classes\\CLSID\\{6F1D2C5E-8A34-4B0F-9D27-3C1E5A7B9F43}"]);
    expect(() => toastActivatorKeys("ai.piomio.other")).toThrow();
    const hooks: string = nsisHooks(catalogs);
    const uninstall = hooks.slice(hooks.indexOf("!macro NSIS_HOOK_POSTUNINSTALL"));
    for (const key of toastActivatorKeys("ai.piomio.app")) expect(uninstall).toContain(`DeleteRegKey HKCU "${key}"`);
    // Only its own, only whole keys it named itself, and not on an update.
    expect(hooks.match(/DeleteRegKey[^\n]*/g)).toHaveLength(2);
    expect(hooks).not.toContain("9F43}");
    expect(uninstall.indexOf("${If} $UpdateMode <> 1")).toBeLessThan(uninstall.indexOf("DeleteRegKey"));
    expect(hooks.slice(0, hooks.indexOf("!macro NSIS_HOOK_POSTUNINSTALL"))).not.toContain("DeleteRegKey");
    const test: string = nsisHooks(catalogs, "Piomio Test", "ai.piomio.test");
    for (const key of toastActivatorKeys("ai.piomio.test")) expect(test).toContain(`DeleteRegKey HKCU "${key}"`);
    expect(test).not.toContain("9F42}");
  });

  it("builds the Installer pages and distribution", () => {
    const page = installerPage(catalogs, "ru", "welcome");
    expect(page).toContain('<html lang="ru">');
    expect(page).toContain("<h1>Добро пожаловать в Piomio</h1>");
    const xml = distributionXml({ version: "1.2.3", componentPkg: "piomio-app.pkg" });
    expect(xml).toContain('<pkg-ref id="ai.piomio.pkg" version="1.2.3" onConclusion="none">piomio-app.pkg</pkg-ref>');
    expect(xml).toContain('hostArchitectures="arm64,x86_64"');
  });
});

describe("desktop updates", () => {
  it("lists the signed update files of a release in latest.json", () => {
    const dir = tmp();
    writeFileSync(join(dir, "piomio-0.2.0-mac.app.tar.gz"), "app");
    writeFileSync(join(dir, "piomio-0.2.0-mac.app.tar.gz.sig"), "mac-signature\n");
    writeFileSync(join(dir, "piomio-setup-0.2.0-x64.exe"), "exe");
    writeFileSync(join(dir, "piomio-setup-0.2.0-x64.exe.sig"), "win-signature\n");
    const mac = { signature: "mac-signature", url: "https://github.com/legostin/piomio/releases/download/v0.2.0/piomio-0.2.0-mac.app.tar.gz" };
    expect(latestJson(dir, "0.2.0", "legostin/piomio", new Date("2026-10-30T12:00:00Z"))).toEqual({
      version: "0.2.0",
      pub_date: "2026-10-30T12:00:00.000Z",
      platforms: {
        "darwin-aarch64": mac,
        "windows-x86_64": { signature: "win-signature", url: "https://github.com/legostin/piomio/releases/download/v0.2.0/piomio-setup-0.2.0-x64.exe" },
      },
    });
    expect(() => latestJson(dir, "0.3.0", "legostin/piomio")).toThrow(/missing piomio-0.3.0-mac.app.tar.gz/);
  });
});

describe("macOS signing", () => {
  it("finds the binaries to sign by their first bytes, not a Java class or a script", () => {
    const dir = tmp();
    const file = (rel: string, bytes: number[]) => {
      mkdirSync(join(dir, rel, ".."), { recursive: true });
      writeFileSync(join(dir, rel), Buffer.from([...bytes, 0, 0, 0, 0, 0, 0, 0, 0]));
    };
    file("bin/darwin-arm64/piomio-tailnet", [0xcf, 0xfa, 0xed, 0xfe]);
    file("runtime/x64/bin/node", [0xcf, 0xfa, 0xed, 0xfe]);
    file("bin/universal", [0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 2]);
    file("lib/Main.class", [0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 0x41]);
    writeFileSync(join(dir, "run.sh"), "#!/bin/sh\necho hi\n");
    symlinkSync(join(dir, "runtime", "x64", "bin", "node"), join(dir, "node-link"));
    expect((machOFiles(dir) as string[]).map((f) => f.slice(dir.length + 1)).sort()).toEqual(["bin/darwin-arm64/piomio-tailnet", "bin/universal", "runtime/x64/bin/node"]);
  });

  it("hands Tauri the notary sign-in only for a signed app with all of it, never an empty variable", () => {
    const id = "Developer ID Application: Someone (TEAM123456)";
    const signIn = { APPLE_ID: "a@b.c", APPLE_PASSWORD: "pw", APPLE_TEAM_ID: "TEAM123456" };
    // A run without the secrets: Actions passes them empty, and Tauri would try to notarize the ad hoc app.
    expect(tauriEnv({ PATH: "/bin", APPLE_ID: "", APPLE_PASSWORD: "" }, "")).toEqual({ PATH: "/bin" });
    expect(tauriEnv({ PATH: "/bin", ...signIn }, "")).toEqual({ PATH: "/bin" });
    expect(tauriEnv({ PATH: "/bin", ...signIn, APPLE_API_KEY: "" }, id)).toEqual({ PATH: "/bin", ...signIn });
    // Signed without a team: signed, not notarized.
    expect(tauriEnv({ PATH: "/bin", APPLE_ID: "a@b.c", APPLE_PASSWORD: "pw", APPLE_SIGNING_IDENTITY: id }, id)).toEqual({ PATH: "/bin", APPLE_SIGNING_IDENTITY: id });
  });
});
