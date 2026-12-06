// A live terminal (xterm.js) over /api/terminal/:id. Drawn by the GPU (WebGL, the DOM renderer when it is not there),
// in palettes of its own for the light and the dark theme that follow the app's, with today's Unicode widths so
// Claude Code's symbols line up. Under it a status line: whether it runs, where (computer, branch, folder), and a way
// back when it ended. Its keys (terminal-keys.ts): find in the output, clear, text size. Scrolled up while output
// comes, a button leads back down. When its computer is out of reach it says so and starts over from the scrollback
// once it is back.
import { useEffect, useRef, useState } from "react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import "@xterm/xterm/css/xterm.css";
import { ArrowDown, ChevronDown, ChevronUp, GitBranch, Monitor, RotateCcw, Search, X } from "lucide-react";
import { t } from "../i18n";
import { desktopApp } from "../lib/desktop";
import { useStore } from "../lib/store";
import { fontSizeStep, terminalShortcut } from "../lib/terminal-keys";
import { currentMode, onModeChange, terminalTheme, type TerminalMode } from "../lib/terminal-theme";
import { setTerminalFontSize, terminalFontSize } from "../state/prefs";
import { openTerminalSocket, type TerminalStatus } from "../state/terminal-socket";
import { isMac } from "./shortcuts";
import { cx } from "./ui";

export interface TerminalPlace {
  machine?: string;
  branch?: string;
  /** The folder it runs in (shown on hover over the branch). */
  folder?: string;
}

const FONT = "Geist Mono Variable";

function look(mode: TerminalMode) {
  const th = terminalTheme(mode);
  const searchColours = {
    matchBackground: mode === "dark" ? "#5c4a12" : "#fde68a",
    matchOverviewRuler: "#d4a72c",
    activeMatchBackground: mode === "dark" ? "#a16207" : "#f59e0b",
    activeMatchColorOverviewRuler: "#f59e0b",
  };
  // Light backgrounds need the lift more: programs pick colours for a dark screen.
  return { theme: th, minimumContrastRatio: mode === "dark" ? 3 : 4.5, searchColours };
}

export function Terminal({
  terminalId,
  readOnly = false,
  place,
  exitedHint,
  onReopen,
}: {
  terminalId: string;
  readOnly?: boolean;
  place?: TerminalPlace;
  /** What to do once it ended (an agent's CLI: write to it in the chat). */
  exitedHint?: string;
  /** Start it again once it ended (a shell tab). */
  onReopen?: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const termRef = useRef<XTerm>(undefined);
  const searchRef = useRef<SearchAddon>(undefined);
  const findInput = useRef<HTMLInputElement>(null);
  const fontSize = useStore(terminalFontSize);
  const [status, setStatus] = useState<TerminalStatus>("running");
  const [finding, setFinding] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ index: number; count: number }>();
  const [away, setAway] = useState(false);
  const [fresh, setFresh] = useState(false);
  const awayRef = useRef(false);
  const refitRef = useRef<() => void>(undefined);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let mode = currentMode();
    const first = look(mode);
    const css = getComputedStyle(document.documentElement);
    const family = css.getPropertyValue("--font-mono").trim() || "ui-monospace, monospace";
    const term = new XTerm({
      fontFamily: family,
      fontSize: terminalFontSize.get(),
      fontWeight: "400",
      fontWeightBold: "600",
      lineHeight: 1.22,
      letterSpacing: 0,
      theme: first.theme,
      minimumContrastRatio: first.minimumContrastRatio,
      cursorBlink: !readOnly,
      cursorStyle: "block",
      cursorInactiveStyle: "outline",
      disableStdin: readOnly,
      scrollback: 10_000,
      drawBoldTextInBrightColors: false,
      macOptionIsMeta: true,
      macOptionClickForcesSelection: true,
      rightClickSelectsWord: true,
      allowProposedApi: true,
    });
    termRef.current = term;
    const fit = new FitAddon();
    term.loadAddon(fit);
    const unicode = new Unicode11Addon();
    term.loadAddon(unicode);
    term.unicode.activeVersion = "11";
    const search = new SearchAddon();
    term.loadAddon(search);
    searchRef.current = search;
    const results = search.onDidChangeResults((r) => setFound(r.resultCount > 0 ? { index: r.resultIndex, count: r.resultCount } : { index: -1, count: 0 }));
    term.loadAddon(new WebLinksAddon((_e, uri) => window.open(uri, "_blank", "noopener,noreferrer")));
    term.open(el);
    try {
      const gl = new WebglAddon();
      gl.onContextLoss(() => gl.dispose());
      term.loadAddon(gl);
    } catch {
      // no WebGL here: the DOM renderer draws it
    }
    setStatus("running");

    const sock = openTerminalSocket(terminalId, {
      data: (b) => term.write(b),
      state: setStatus,
      reset: () => term.reset(),
      error: (m) => term.writeln(`\r\n\x1b[2m${m}\x1b[0m`),
    });
    const refit = () => {
      try {
        fit.fit();
        sock.resize(term.cols, term.rows);
      } catch {
        // not laid out yet
      }
    };
    refitRef.current = refit;
    const ro = new ResizeObserver(refit);
    ro.observe(el);
    refit();
    // The web font may come after the first layout: measure the cells again once it is here.
    document.fonts?.load(`13px "${FONT}"`).then(() => {
      if (termRef.current !== term) return;
      term.options.fontFamily = `${family} `;
      term.options.fontFamily = family;
      refit();
    }, () => {});

    // Scrolled up from the latest line? Asked on every scroll and every write: xterm does not report a wheel scroll
    // while output arrives as a scroll of its own.
    const where = (wrote: boolean) => {
      const b = term.buffer.active;
      const off = b.viewportY < b.baseY;
      if (off !== awayRef.current) {
        awayRef.current = off;
        setAway(off);
      }
      if (!off) setFresh(false);
      else if (wrote) setFresh(true);
    };
    const scrolled = term.onScroll(() => where(false));
    const parsed = term.onWriteParsed(() => where(true));
    const wheel = () => requestAnimationFrame(() => where(false));
    el.addEventListener("wheel", wheel, { passive: true });
    const offMode = onModeChange((m) => {
      mode = m;
      const l = look(mode);
      term.options.theme = l.theme;
      term.options.minimumContrastRatio = l.minimumContrastRatio;
    });

    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown") return true;
      const a = terminalShortcut(e, { mac: isMac, desktop: !!desktopApp() });
      if (a !== "search" && a !== "clear" && a !== "bigger" && a !== "smaller" && a !== "resetSize") return true;
      e.preventDefault();
      e.stopPropagation();
      if (a === "search") {
        setFinding(true);
        requestAnimationFrame(() => findInput.current?.select());
      } else if (a === "clear") term.clear();
      else setTerminalFontSize(fontSizeStep(terminalFontSize.get(), a));
      return false;
    });

    const typing = readOnly ? undefined : term.onData((d) => sock.input(d));
    if (!readOnly) term.focus();
    return () => {
      typing?.dispose();
      scrolled.dispose();
      parsed.dispose();
      el.removeEventListener("wheel", wheel);
      results.dispose();
      offMode();
      ro.disconnect();
      sock.close();
      termRef.current = undefined;
      searchRef.current = undefined;
      refitRef.current = undefined;
      term.dispose();
    };
  }, [terminalId, readOnly]);

  useEffect(() => {
    const term = termRef.current;
    if (!term || term.options.fontSize === fontSize) return;
    term.options.fontSize = fontSize;
    // The box keeps its size, so its ResizeObserver stays quiet: fit the new cells by hand.
    requestAnimationFrame(() => refitRef.current?.());
  }, [fontSize]);

  const find = (dir: "next" | "prev", q = query) => {
    const s = searchRef.current;
    if (!s) return;
    if (!q) {
      s.clearDecorations();
      setFound(undefined);
      return;
    }
    const opts = { incremental: dir === "next", decorations: look(currentMode()).searchColours };
    if (dir === "next") s.findNext(q, opts);
    else s.findPrevious(q, opts);
  };
  const closeFind = () => {
    setFinding(false);
    searchRef.current?.clearDecorations();
    setFound(undefined);
    termRef.current?.focus();
  };

  const dot = status === "running" ? "bg-[var(--success,#22a559)]" : status === "unreachable" ? "bg-[var(--warning)] animate-pulse" : "bg-[var(--muted)]/60";
  const said = status === "running" ? t("terminal.running") : status === "unreachable" ? t("terminal.disconnected") : t("terminal.exited");

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--code-bg)]">
      <div className="relative min-h-0 flex-1">
        <div ref={box} className="terminal-box absolute inset-0 overflow-hidden py-3 pr-1 pl-4" />
        {finding && (
          <div role="search" className="animate-in absolute top-2.5 right-4 z-10 flex h-9 items-center gap-0.5 rounded-lg border border-border bg-surface pr-1 pl-2.5 shadow-pop">
            <Search className="size-3.5 shrink-0 text-muted" />
            <input
              ref={findInput}
              value={query}
              autoFocus
              spellCheck={false}
              placeholder={t("terminal.search")}
              aria-label={t("terminal.search")}
              onChange={(e) => {
                setQuery(e.target.value);
                find("next", e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") closeFind();
                else if (e.key === "Enter") find(e.shiftKey ? "prev" : "next");
                else if (terminalShortcut(e.nativeEvent, { mac: isMac, desktop: false }) === "search") {
                  e.preventDefault();
                  findInput.current?.select();
                }
              }}
              className="h-7 w-44 bg-transparent px-1.5 font-mono text-[12.5px] outline-none placeholder:text-muted"
            />
            <span className="min-w-12 px-1 text-right text-[11.5px] text-muted tabular-nums">
              {query && found ? (found.count ? t("terminal.searchCount", { n: found.index + 1, total: found.count }) : t("terminal.searchNone")) : ""}
            </span>
            <button type="button" aria-label={t("terminal.prev")} title={t("terminal.prev")} onClick={() => find("prev")} className="press flex size-6 items-center justify-center rounded-md text-muted hover:bg-row-hover hover:text-fg">
              <ChevronUp className="size-4" />
            </button>
            <button type="button" aria-label={t("terminal.next")} title={t("terminal.next")} onClick={() => find("next")} className="press flex size-6 items-center justify-center rounded-md text-muted hover:bg-row-hover hover:text-fg">
              <ChevronDown className="size-4" />
            </button>
            <button type="button" aria-label={t("terminal.closeSearch")} title={t("terminal.closeSearch")} onClick={closeFind} className="press flex size-6 items-center justify-center rounded-md text-muted hover:bg-row-hover hover:text-fg">
              <X className="size-3.5" />
            </button>
          </div>
        )}
        {away && (
          <button
            type="button"
            onClick={() => {
              termRef.current?.scrollToBottom();
              termRef.current?.focus();
            }}
            className={cx(
              "animate-in press absolute right-5 bottom-3 z-10 flex h-8 items-center gap-1.5 rounded-full border border-border bg-surface px-3 text-[12px] shadow-pop hover:bg-row-hover",
              fresh ? "font-medium text-fg" : "text-muted",
            )}
            aria-label={t("terminal.toBottom")}
            title={t("terminal.toBottom")}
          >
            <ArrowDown className="size-3.5" />
            {fresh && <span>{t("terminal.newOutput")}</span>}
          </button>
        )}
      </div>
      <div className="flex h-8 shrink-0 items-center gap-3 border-t border-hairline px-4 text-[11.5px] text-muted">
        <span className="flex shrink-0 items-center gap-1.5" role="status">
          <span className={cx("size-1.5 rounded-full", dot)} />
          {said}
        </span>
        {place?.machine && (
          <span className="flex min-w-0 shrink items-center gap-1 truncate max-sm:hidden">
            <Monitor className="size-3 shrink-0" />
            <span className="truncate">{place.machine}</span>
          </span>
        )}
        {place?.branch && (
          <span title={place.folder} className="flex min-w-0 shrink items-center gap-1 truncate font-mono max-sm:hidden">
            <GitBranch className="size-3 shrink-0" />
            <span className="truncate">{place.branch}</span>
          </span>
        )}
        <span className="flex-1" />
        {status === "exited" && exitedHint && <span className="truncate">{exitedHint}</span>}
        {status === "exited" && onReopen && (
          <button type="button" onClick={onReopen} className="press flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 font-medium text-fg hover:bg-row-hover">
            <RotateCcw className="size-3" />
            {t("terminal.reopen")}
          </button>
        )}
        {status !== "exited" && !finding && (
          <button
            type="button"
            onClick={() => {
              setFinding(true);
              requestAnimationFrame(() => findInput.current?.select());
            }}
            className="press flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-row-hover hover:text-fg max-sm:hidden"
            title={`${t("terminal.search")} (${isMac ? "⌘F" : "Ctrl+Shift+F"})`}
          >
            <Search className="size-3" />
          </button>
        )}
      </div>
    </div>
  );
}
