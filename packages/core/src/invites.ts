// One-time invites for any device: the code in a /join link, a phone's QR or the hub CLI pairs either a computer (a
// machine) or a phone, once, within an hour. The first device to use it wins. A replica of the hub (cluster.ts) has an
// invite of its own kind: it gets the hub's whole database, the sealed vault and the phones' TLS key, so what was made
// for a device never makes one, and its invite pairs no device.

import { randomBytes } from "node:crypto";
import { nowIso } from "@piomio/shared";
import type { Db } from "./db.ts";
import type { EventBus } from "./bus.ts";
import type { AuditLog } from "./audit.ts";

export const INVITE_TTL = 60 * 60_000;
/** What an invite makes of whoever uses it. */
export type InviteKind = "device" | "replica";

/** "ab12-cd34" as typed or read aloud → "AB12CD34". */
export const normalizeInviteCode = (code: unknown): string =>
  String(code ?? "")
    .replace(/[\s-]/g, "")
    .toUpperCase();

export class InviteRegistry {
  db: Db;
  bus: EventBus;
  audit: AuditLog;

  constructor(d: { db: Db; bus: EventBus; audit: AuditLog }) {
    this.db = d.db;
    this.bus = d.bus;
    this.audit = d.audit;
  }

  create(kind: InviteKind = "device", ttlMs = INVITE_TTL): { code: string; expiresAt: string } {
    // A used one stays a while past its time: a replica whose answer was lost asks again with it (usedBy).
    this.db.prepare("delete from invites where expires_at < ?").run(new Date(Date.now() - INVITE_TTL).toISOString());
    // 8 of [A-Z0-9]: the format the phone app reads from its link.
    const code = randomBytes(8).toString("base64url").replace(/[^A-Za-z0-9]/g, "").toUpperCase().padEnd(8, "X").slice(0, 8);
    const expiresAt = new Date(Date.now() + ttlMs).toISOString();
    this.db.prepare("insert into invites(code, expires_at, kind) values (?,?,?)").run(code, expiresAt, kind);
    this.audit.append("user", "invite.create", undefined, kind === "device" ? undefined : { kind });
    return { code, expiresAt };
  }

  /** Unused, not expired and of this kind. */
  valid(code: string, kind: InviteKind = "device"): boolean {
    return !!this.db.prepare("select 1 from invites where code = ? and kind = ? and used_at is null and expires_at > ?").get(normalizeInviteCode(code), kind, nowIso());
  }

  /** Marks the invite used by `by`; false when it is unknown, used, expired or of another kind. One caller wins a race. */
  consume(code: string, by: string, kind: InviteKind = "device"): boolean {
    const r = this.db.prepare("update invites set used_at = ?, used_by = ? where code = ? and kind = ? and used_at is null and expires_at > ?").run(nowIso(), by, normalizeInviteCode(code), kind, nowIso());
    return r.changes === 1;
  }

  /** Who used the invite, if anyone did. */
  usedBy(code: string): string | undefined {
    const row = this.db.prepare("select used_by as by from invites where code = ? and used_at is not null").get(normalizeInviteCode(code)) as { by: string | null } | undefined;
    return row?.by ?? undefined;
  }

  /** Called once the device behind a consumed invite exists: the card and pages that show the invite close. */
  joined(code: string, kind: "machine" | "device", name: string): void {
    this.bus.emit("invite.used", { code: normalizeInviteCode(code), kind, name });
  }

  revoke(code: string): boolean {
    const r = this.db.prepare("delete from invites where code = ? and used_at is null").run(normalizeInviteCode(code));
    if (r.changes) this.audit.append("user", "invite.revoke");
    return r.changes === 1;
  }
}
