// A live terminal (xterm.js) over /api/terminal/:id: fits its box, takes the Graphite colours, says when its
// computer is out of reach and starts over from the scrollback when it is back.
import { useEffect, useRef, useState } from "react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import { t } from "../i18n";
import { openTerminalSocket, type TerminalStatus } from "../state/terminal-socket";

function theme() {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return {
    fontFamily: v("--font-mono", "ui-monospace, monospace"),
    theme: {
      background: v("--code-bg", "#f6f6f7"),
      foreground: v("--fg", "#18181b"),
      cursor: v("--fg", "#18181b"),
      cursorAccent: v("--code-bg", "#f6f6f7"),
      selectionBackground: v("--accent-soft", "#ececef"),
    },
  };
}

export function Terminal({ terminalId, readOnly = false }: { terminalId: string; readOnly?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<TerminalStatus>("running");

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const look = theme();
    const term = new XTerm({ ...look, fontSize: 13, lineHeight: 1.15, cursorBlink: !readOnly, disableStdin: readOnly, scrollback: 10_000 });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new WebLinksAddon((_e, uri) => window.open(uri, "_blank", "noopener,noreferrer")));
    term.open(el);
    setStatus("running");
    const sock = openTerminalSocket(terminalId, {
      data: (b) => term.write(b),
      state: setStatus,
      reset: () => term.reset(),
      error: (m) => term.writeln(`\r\n${m}`),
    });
    const refit = () => {
      try {
        fit.fit();
        sock.resize(term.cols, term.rows);
      } catch {
        // not laid out yet
      }
    };
    const ro = new ResizeObserver(refit);
    ro.observe(el);
    refit();
    const typing = readOnly ? undefined : term.onData((d) => sock.input(d));
    return () => {
      typing?.dispose();
      ro.disconnect();
      sock.close();
      term.dispose();
    };
  }, [terminalId, readOnly]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      {status !== "running" && (
        <div className={`px-3 py-1 text-xs ${status === "unreachable" ? "text-[var(--warning)]" : "text-[var(--muted)]"}`}>
          {status === "unreachable" ? t("terminal.disconnected") : t("terminal.exited")}
        </div>
      )}
      <div ref={box} className="min-h-0 flex-1 overflow-hidden bg-[var(--code-bg)] p-2" />
    </div>
  );
}
