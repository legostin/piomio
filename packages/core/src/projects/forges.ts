// Which forge a project's pull requests go through, and where it runs. The person's choice (meta.forge) or the one the
// repository's remote names (detected on its computer, kept a while), else GitHub. GitHub and GitLab run on the
// repository's computer; Bitbucket runs here in the hub, with the token the project's meta.forgeToken names in the
// vault: the secret is resolved in this process and is never sent to a paired computer, a prompt or a log.

import type { ForgeKind, Project } from "@piomio/shared";
import { forgeFor, hubForge, HUB_FORGES, SUPPORTED_FORGES, type Forge } from "@piomio/shared/forges";
import type { RepoInfo } from "@piomio/shared/repo-flow";
import { LocalizedError } from "../i18n.ts";

/** A vault reference: vault://<id> or vault://<id>#<field>. */
export const VAULT_REF = /^vault:\/\/([A-Za-z0-9][\w.-]{0,127})(?:#(\w{1,64}))?$/;

const DETECTED_MS = 10 * 60_000;

export interface ForgeHost {
  /** What the repository's computer says about it (its remote's host and web address). */
  detect(p: Project): Promise<RepoInfo>;
  /** A vault item's fields for the hub itself (VaultService.access); throws when locked, missing or not allowed. */
  vaultFields?(id: string): Record<string, string>;
}

export class ProjectForges {
  private detected = new Map<string, { at: number; forge?: ForgeKind; repoUrl?: string }>();
  /** Tests only: local stand-ins for the forges' web APIs. */
  apiBase: Partial<Record<ForgeKind, string>> = {};

  private readonly h: ForgeHost;

  constructor(h: ForgeHost) {
    this.h = h;
  }

  /** The project's forge; `onHub` ones (Bitbucket) come with the repository and the token, ready to call from here. */
  async of(p: Project): Promise<Forge> {
    let kind = p.meta?.forge;
    let repoUrl = p.meta?.repoUrl;
    if (!kind || (HUB_FORGES.includes(kind) && !repoUrl)) {
      const d = await this.detect(p);
      kind ??= d.forge ?? "github";
      repoUrl ??= d.repoUrl;
    }
    if (!SUPPORTED_FORGES.includes(kind)) throw new LocalizedError("workflow.forge.unsupported", { forge: kind });
    if (!HUB_FORGES.includes(kind)) return forgeFor(kind);
    const token = p.meta?.forgeToken ? this.secret(p.meta.forgeToken) : undefined;
    return hubForge(kind, { ...(repoUrl ? { repoUrl } : {}), ...(token ? { token } : {}), ...(this.apiBase[kind] ? { apiBase: this.apiBase[kind] } : {}) });
  }

  /** The person changed the project: detect its remote again next time. */
  forget(projectId: string): void {
    for (const k of [...this.detected.keys()]) if (k === projectId || k.startsWith(`${projectId}:`)) this.detected.delete(k);
  }

  private async detect(p: Project): Promise<{ forge?: ForgeKind; repoUrl?: string }> {
    // Per repository: a project of many has one forge per repository (Projects.repoView).
    const key = `${p.id}:${p.path}`;
    const known = this.detected.get(key);
    if (known && Date.now() - known.at < DETECTED_MS) return known;
    // The computer is away: GitHub as before, and no memory of it, so the next call asks again.
    const info = await this.h.detect(p).catch(() => undefined);
    if (!info) return {};
    const d = { at: Date.now(), ...(info.forge ? { forge: info.forge } : {}), ...(info.repoUrl ? { repoUrl: info.repoUrl } : {}) };
    this.detected.set(key, d);
    return d;
  }

  /** The value a vault reference names: its #field, else its one value (value, token, password, or the only field). */
  private secret(ref: string): string | undefined {
    const m = VAULT_REF.exec(ref.trim());
    if (!m || !this.h.vaultFields) return undefined;
    const fields = this.h.vaultFields(m[1]);
    if (m[2]) return fields[m[2]];
    const keys = Object.keys(fields);
    // "user:secret" when the item keeps both (a login, or a username next to an app password).
    const secret = fields.token ?? fields.value ?? fields.password ?? (keys.length === 1 ? fields[keys[0]] : undefined);
    return secret && fields.username && !secret.includes(":") ? `${fields.username}:${secret}` : secret;
  }
}

/** meta.forgeToken as the person or an agent gave it: a vault reference only; a secret itself is refused. */
export function cleanForgeToken(v: unknown): string | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v === "string" && VAULT_REF.test(v.trim())) return v.trim();
  throw new LocalizedError("projects.forgeTokenRef", undefined, 400);
}
