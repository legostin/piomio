// Signing in to an app of a Mac with a login the person keeps in the vault (computer_fill_secret). The vault decides
// whether the item may be typed into this app (its bundle id is asked with the item); the Mac's desktop app types it
// and checks the field once more: a password only into a password field, a username or a one-time code only into a
// plain one. The value goes from the vault to that one call and nowhere else: not into a result, an error, a log line
// or the live view.

import { createHmac } from "node:crypto";
import type { PluginContext } from "@piomio/plugin-sdk";
import type { ComputerElement, ComputerSecretField, ToolCallContext } from "@piomio/shared";
import { COMPUTER_ACCESS_VERSION } from "@piomio/shared";
import { KINDS, ToolError, type Engine, type Session } from "./engine.ts";

/** A one-time code sits in a plain field, where the next look would read it: cut from the session's results this long. */
export const CODE_HIDE_MS = 2 * 60_000;
/** The roles a username or a one-time code is typed into. */
/** Where the Mac's app types a username or a one-time code: not a search field or a text area. */
const TEXT_ROLES = new Set(["text field", "combo box"]);
/** The longest value the Mac's app types. */
const MAX_SECRET = 1024;
const LABEL: Record<ComputerSecretField, string> = { password: "password", username: "username", totp: "one-time code" };

function base32Decode(input: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of input.toUpperCase().replace(/[\s=-]/g, "")) {
    const i = alphabet.indexOf(ch);
    if (i < 0) throw new ToolError("The item's TOTP secret is not base32.");
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 0xff);
    }
  }
  return Buffer.from(out);
}

/**
 * The code for a base32 secret or an otpauth:// URI (RFC 6238). The same lines as the browser plugin's
 * (plugins/browser/server/util.ts `totpCode`): one of the two should move to packages/shared.
 */
export function totpCode(secretOrUri: string, now = Date.now()): string {
  let secret = secretOrUri.trim();
  let digits = 6;
  let period = 30;
  let algorithm = "sha1";
  if (/^otpauth:\/\//i.test(secret)) {
    const u = new URL(secret);
    secret = u.searchParams.get("secret") ?? "";
    digits = Number(u.searchParams.get("digits") ?? 6) || 6;
    period = Number(u.searchParams.get("period") ?? 30) || 30;
    algorithm = (u.searchParams.get("algorithm") ?? "SHA1").toLowerCase();
  }
  const key = base32Decode(secret);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(now / 1000 / period)));
  const mac = createHmac(algorithm, key).update(msg).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const bin = ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
  return String(bin % 10 ** digits).padStart(digits, "0");
}

/** What typing into a password field any other way is told: the ways on, when the Mac's app has them. */
export function passwordFieldWords(s: Pick<Session, "app" | "appName" | "machine" | "version">): string {
  if (s.version < COMPUTER_ACCESS_VERSION) return "A password field is the person's to fill: ask them to type it on the Mac.";
  return (
    "A password field is the person's to fill, and only the vault types into one. " +
    `computer_fill_secret {vaultRef} types a login the person keeps for ${s.appName} (vault_list shows what there is); ` +
    `when there is none, hub_secret_request {login: {app: "${s.app}", machine: "${s.machine}"}} asks them for it on a card, ` +
    "or computer_ask_person {what} asks them to type it on the Mac themselves."
  );
}

/** Is this the Mac's refusal to type into a password field with the whole screen? */
export function isPasswordRefusal(e: unknown): boolean {
  return /^refused: a password field\b/.test(String((e as Error)?.message ?? e));
}

const named = (e: ComputerElement) => `[${e.ref}] ${e.role} ${JSON.stringify(e.name || "unnamed")}`;

export interface SecretDeps {
  engine: Engine;
  vault: PluginContext["vault"];
  /** The session's app, when agents may act in it now. */
  acting(sessionId: string): Session;
  /** A control of the session's last snapshot. */
  known(s: Session, ref: string): ComputerElement;
}

/** computer_fill_secret's handler. */
export function fillSecret({ engine, vault, acting, known }: SecretDeps): (input: Record<string, any>, call: ToolCallContext) => Promise<string> {
  return async (input, call) => {
    const s = acting(call.sessionId);
    if (s.version < COMPUTER_ACCESS_VERSION) {
      throw new ToolError(`Update the Piomio app on ${s.machineName}: the one there cannot type from the vault yet. Until then the person signs in there themselves: ask them in the chat.`, "old");
    }
    // Opened by the person or not: a browser has the agents' own (and its checks), and an editor or a terminal shows what is typed.
    if (s.kind) {
      throw new ToolError(
        `Nothing from the vault is typed into ${s.appName} (${KINDS[s.kind]}): what is typed there can be read back or kept. ` +
          "For a website's sign-in use your own browser (browser_open, browser_fill_secret); for anything else the person types it: computer_ask_person {what}.",
      );
    }
    if (typeof input.vaultRef !== "string" || !input.vaultRef.trim()) throw new ToolError("vaultRef is required.");
    if (input.vaultRef.length > 200) throw new ToolError("vaultRef is too long.");
    const vaultRef = input.vaultRef.trim();
    const field: ComputerSecretField = input.field ?? "password";
    if (field !== "password" && field !== "username" && field !== "totp") throw new ToolError("field must be password, username or totp.");
    const ref = typeof input.ref === "string" && input.ref.trim() ? input.ref.trim() : undefined;
    if (ref && s.screen) {
      throw new ToolError("While you have the whole screen a secret goes into the field that has the keyboard: click the field in the picture first (computer_click x, y), then call computer_fill_secret without ref.");
    }
    // What the snapshot already says, before the vault is asked for anything (the Mac checks the field itself again).
    const e = ref ? known(s, ref) : undefined;
    if (e && field === "password" && !e.secure) throw new ToolError(`${named(e)} is no password field: a password is typed only into one, so that it cannot be read back. Nothing was typed.`);
    if (e && field !== "password" && e.secure) throw new ToolError(`${named(e)} is a password field: a ${LABEL[field]} goes into a plain text field. Nothing was typed.`);
    if (e && field !== "password" && !TEXT_ROLES.has(e.role)) throw new ToolError(`${named(e)} is no text field: a ${LABEL[field]} goes into a plain text field. Nothing was typed.`);

    let value: string | undefined;
    /** Nothing the Mac or the hub says back may carry the value on. */
    const clean = (text: string) => (value ? text.split(value).join("•••") : text);
    const read = async (): Promise<string> => {
      let fields: Record<string, string>;
      try {
        fields = await vault.get(vaultRef, { app: s.app, reason: `computer_fill_secret in ${s.appName} on ${s.machineName}` });
      } catch (err: any) {
        throw new ToolError(
          `The vault refused: ${String(err?.message ?? err).replace(/\.$/, "")}. Only the person lets a login into an app: ` +
            `for a login they already keep (a site's, used by its app), hub_secret_app {vault: "${vaultRef}", app: "${s.app}", machine: "${s.machine}"} asks them on a card; ` +
            `for a new one, hub_secret_request {login: {app: "${s.app}", machine: "${s.machine}"}}; or computer_ask_person {what} asks them to type it on the Mac.`,
        );
      }
      if (field === "totp") {
        if (!fields.totp) throw new ToolError(`Item ${vaultRef} has no TOTP secret.`);
        return totpCode(fields.totp, engine.now());
      }
      const v = fields[field];
      if (!v) throw new ToolError(`Item ${vaultRef} has no ${field} field.`);
      if (v.length > MAX_SECRET) throw new ToolError(`The ${field} of ${vaultRef} is longer than ${MAX_SECRET} characters: nothing that long is typed on a Mac. Nothing was typed.`);
      return v;
    };
    try {
      return await engine.run(s, "fill_secret", async () => {
        // Asked once, however long the step waits for the person to leave the app.
        value ??= await read();
        // The code is about to sit in a plain field: hidden from the session's results from now on.
        if (field === "totp") engine.hide(s.id, value, CODE_HIDE_MS);
        await engine.call(s.machine, "secret.type", { app: s.app, ...(e ? { ref: e.ref } : {}), text: value, field, ...(s.screen ? { screen: true } : {}) }, call, 20_000);
        const where = e ? named(e) : "the field that has the keyboard";
        return `Typed the ${LABEL[field]} from ${vaultRef} into ${where} in ${s.appName} on ${s.machineName}${s.screen ? "'s screen" : ""} (the value is not shown).`;
      });
    } catch (err: any) {
      const te = err instanceof ToolError ? err : engine.words(err, s);
      // The Mac says when the field took nothing behind other apps: the way on is the whole screen, or the person.
      const untaken = !s.screen && /did not take the text while the app is behind others/.test(te.message);
      const way = untaken ? " Ask for the whole screen (computer_screen {reason}), click the field in the picture and call computer_fill_secret again without ref; or ask the person to type it (computer_ask_person)." : "";
      throw new ToolError(clean(te.message) + way, te.code);
    }
  };
}
