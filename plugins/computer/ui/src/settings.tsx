// The settings section of the computer plugin: each Mac with its five switches for the kinds of apps that are closed
// to agents there (the person's browsers, code editors, System Settings, terminals, other assistants' apps), each
// with one line of what it opens. A press here is the person's own: it goes to the plugin's HTTP endpoint
// (server/http.ts), which sets it on that Mac. An agent asks for the same in the chat (computer_access, on a card).
// The settings page puts the section in a card under its title, so it draws no card of its own.

import { useCallback, useEffect, useRef, useState } from "react";
import { Badge, Spinner } from "@piomio/ui";
import { host, KINDS, t, type Kind, type LimitsRow } from "./host.ts";
import { addStyles } from "./styles.ts";

/** A Mac whose switches cannot be shown: why, in a word. */
const TONE = { offline: "neutral", old: "warning", error: "danger" } as const;

export function LimitsSettings() {
  addStyles();
  const [rows, setRows] = useState<LimitsRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const loadedAt = useRef(0);

  const load = useCallback(() => {
    loadedAt.current = Date.now();
    host.plugin
      .http<{ computers: LimitsRow[] }>("GET", "/limits")
      .then((r) => {
        setRows(r.computers);
        setFailed(false);
      })
      .catch(() => setFailed(true));
  }, []);

  useEffect(() => {
    load();
    // A switch may change from the chat meanwhile (an agent's card): the backend says when something changed.
    return host.plugin.on("activity", () => Date.now() - loadedAt.current > 3_000 && load());
  }, [load]);

  const flip = async (row: LimitsRow, kind: Kind) => {
    setBusy(row.id);
    try {
      // One switch, not the row: what this page shows of the others may be old.
      const next = await host.plugin.http<LimitsRow>("POST", "/limits", { machine: row.id, kind, on: !row.open.includes(kind) });
      setRows((all) => (all ?? []).map((r) => (r.id === next.id ? next : r)));
    } catch {
      host.toast(t("ui.limits.failed", { machine: row.name }), "error");
      load();
    } finally {
      setBusy(null);
    }
  };

  if (!rows) return failed ? <p className="occ-muted">{t("ui.limits.loadFailed")}</p> : <Spinner />;

  return (
    <div className="occ-limits">
      <p className="occ-muted">{t("ui.limits.intro")}</p>
      {!rows.length && <p className="occ-muted">{t("ui.limits.none")}</p>}
      {rows.map((row) => (
        <section key={row.id}>
          <div className="occ-kind">
            <div className="occ-kind-text occ-mac">
              <b>{row.name}</b>
            </div>
            {row.state !== "ok" && <Badge tone={TONE[row.state]}>{t(`ui.limits.state.${row.state}`)}</Badge>}
          </div>
          {/* What holds on a Mac that does not answer is not known: nothing is shown as off that may be on. */}
          {row.state === "ok" &&
            KINDS.map((kind) => {
              const on = row.open.includes(kind);
              return (
                <div className="occ-kind" key={kind}>
                  <div className="occ-kind-text">
                    <b>{t(`ui.limits.${kind}`)}</b>
                    <span>{t(`ui.limits.${kind}.hint`)}</span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    className="occ-switch"
                    aria-checked={on}
                    aria-label={t("ui.limits.switch", { kind: t(`ui.limits.${kind}`), machine: row.name })}
                    disabled={busy === row.id}
                    onClick={() => flip(row, kind)}
                  />
                </div>
              );
            })}
        </section>
      ))}
      <p className="occ-muted">{t("ui.limits.never")}</p>
    </div>
  );
}
