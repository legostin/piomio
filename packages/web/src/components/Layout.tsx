// App shell, kept minimal: a slim rail at the left edge (the mark, the Inbox, tasks, the live views, the settings), the
// team beside it under a search row, right on the canvas (each agent with its dialog, then group chats, then the machines and what runs
// there; both in a drawer on phones), and the current view as a sheet on the canvas, with the settings panel as a
// second sheet beside it. Views put their own slim top bar (TopBar): the view's
// own content and only the status that needs the person right now.

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { Inbox, ListChecks, Menu, PanelRight, Search, Settings, X } from "lucide-react";
import { useStore } from "../lib/store";
import { ACTIVE_STATUSES } from "../lib/format";
import { agentForPath, chatForPath } from "../lib/team";
import { feedForPath } from "../lib/feeds";
import { connection, ensureTasks, session, tasks } from "../state/app";
import { openPanel, panel, togglePanel } from "../state/panel";
import { PluginSidebarItems, PluginStatusItems, RightPane, SidebarPanels, usePluginRegistry, useSlot } from "../plugins/slots";
import { liveWindow, liveWindowActions } from "../plugins/liveview";
import { cx, IconButton } from "./ui";
import { dragRegion } from "../lib/desktop";
import { ApprovalsBadge, ConnectionBadge, VaultBadge } from "./StatusBadges";
import { CommandPalette, openPalette } from "./CommandPalette";
import { Icon } from "./icon";
import { LiveViewWindow } from "./LiveViewWindow";
import { SettingsPanel } from "./SettingsPanel";
import { AppUpdateButton, MachinesBlock } from "./MachinesBlock";
import { OwlMark, type OwlMood } from "./OwlMark";
import { TeamList } from "../pages/chat/TeamList";
import { t } from "../i18n";
import { AppVersion } from "./AppVersion";

interface Shell {
  openDrawer: () => void;
  pane: boolean;
  togglePane: () => void;
}
const ShellContext = createContext<Shell>({ openDrawer: () => {}, pane: false, togglePane: () => {} });

/** The mark at the top of the rail: its eye says whether the hub answers. */
function Brand() {
  const c = useStore(connection);
  const s = useStore(session);
  const mood: OwlMood = c === "open" ? "awake" : c === "offline" ? "asleep" : "sleepy";
  return (
    <Link href="/" className="press mb-2 flex size-8 shrink-0 items-center justify-center" title={s?.version ? `Piomio ${s.version}` : "Piomio"} aria-label="Piomio">
      <OwlMark size={24} mood={mood} />
    </Link>
  );
}

/** Find anything: opens the command palette (agents, sections, actions). */
function SearchRow() {
  const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
  return (
    <button
      type="button"
      onClick={openPalette}
      title={t("palette.title")}
      className="press flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border border-border bg-surface px-2.5 text-left text-[13px] text-muted shadow-card hover:border-muted/50 hover:text-fg"
    >
      <Search className="size-[15px] shrink-0" />
      <span className="min-w-0 flex-1 truncate">{t("common.search")}</span>
      <kbd className="shrink-0 font-mono text-[10.5px] text-muted/80 max-md:hidden">{mac ? "⌘K" : "Ctrl K"}</kbd>
    </button>
  );
}

/**
 * The slim rail left of the sidebar: the Inbox and tasks on top, then the plugins' live views (the agents' browser),
 * the settings at the bottom; their names on hover.
 */
function Rail({ onNavigate }: { onNavigate?: () => void }) {
  const s = useStore(session);
  const p = useStore(panel);
  const taskList = useStore(tasks);
  useEffect(() => ensureTasks(), []);
  const activeTasks = (taskList ?? []).filter((x) => x.kind !== "errand" && ACTIVE_STATUSES.includes(x.status)).length;
  const tasksOpen = p.open && p.section === "tasks";
  const inboxOpen = p.open && p.section === "notifications";
  const settingsOpen = p.open && !tasksOpen && !inboxOpen;
  // The live views are opened from here at any time, not only when an agent works there.
  const { liveViews } = usePluginRegistry();
  const live = useStore(liveWindow);
  const item = (on: boolean) =>
    cx("press relative flex size-8 shrink-0 items-center justify-center rounded-lg", on ? "bg-row-active text-fg" : "text-muted hover:bg-row-hover hover:text-fg");
  const open = (on: boolean, section: Parameters<typeof openPanel>[0]) => {
    if (on) togglePanel();
    else openPanel(section);
    onNavigate?.();
  };
  return (
    <nav className="flex w-[48px] shrink-0 flex-col items-center gap-1 pt-2.5 pb-2.5 titlebar:pt-[42px]">
      <Brand />
      <button type="button" onClick={() => open(inboxOpen, "notifications")} aria-pressed={inboxOpen} aria-label={t("nav.notifications")} title={t("nav.notifications")} className={item(inboxOpen)}>
        <Inbox className="size-[18px]" />
        {!!s?.inboxUnread && (
          <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-live px-1 text-[10px] leading-none font-semibold text-live-fg tabular-nums">
            {s.inboxUnread}
          </span>
        )}
      </button>
      <button
        type="button"
        onClick={() => open(tasksOpen, "tasks")}
        aria-pressed={tasksOpen}
        aria-label={t("nav.tasks")}
        title={activeTasks > 0 ? `${t("nav.tasks")} · ${t("team.activeTasks", { n: activeTasks })}` : t("nav.tasks")}
        className={item(tasksOpen)}
      >
        <ListChecks className="size-[18px]" />
        {activeTasks > 0 && <span className="live-dot absolute top-1.5 right-1.5 size-1.5 rounded-full" aria-hidden />}
      </button>
      {liveViews.length > 0 && <span className="my-1 h-px w-4 shrink-0 bg-border" aria-hidden />}
      {liveViews.map((v) => (
        <button
          key={v.key}
          type="button"
          onClick={() => {
            if (live.expanded === v.key) liveWindowActions.collapse();
            else liveWindowActions.expand(v.key);
            onNavigate?.();
          }}
          aria-pressed={live.expanded === v.key}
          aria-label={v.title}
          title={v.title}
          className={item(live.expanded === v.key)}
        >
          <Icon name={v.icon} className="size-[18px]" />
        </button>
      ))}
      <span className="min-h-0 flex-1" />
      <button type="button" onClick={() => open(settingsOpen, "home")} aria-pressed={settingsOpen} aria-label={t("nav.settings")} title={t("nav.settings")} className={item(settingsOpen)}>
        <Settings className="size-[18px]" />
      </button>
    </nav>
  );
}

/** The team (agents, groups, channels), then the machines and what the plugins add. */
function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const [loc] = useLocation();
  const s = useStore(session);
  return (
    <>
      <div className="min-h-0 flex-1">
        <TeamList activeAgentId={agentForPath(loc, s?.defaultAgent)} activeConversationId={chatForPath(loc)} activeFeedId={feedForPath(loc)} onNavigate={onNavigate} />
      </div>
      <div className="shrink-0 px-5 py-1"><AppVersion /></div>
      <MachinesBlock onNavigate={onNavigate} />
      <div className="flex flex-col gap-2 px-3 empty:hidden">
        <PluginSidebarItems />
        <SidebarPanels />
      </div>
      <AppUpdateButton />
      <div className="h-1.5 shrink-0" />
    </>
  );
}

/**
 * What the bar shows on the right: only what needs the person now (no connection, a sealed vault, approvals waiting),
 * plugin status items when the bar is wide enough, and the plugin side pane's toggle when a plugin has one. Settings
 * live in the sidebar.
 */
export function HeaderActions() {
  const shell = useContext(ShellContext);
  const panes = useSlot("pane.right");
  return (
    <div className="flex shrink-0 items-center gap-1 empty:hidden">
      <div className="hidden items-center gap-2 empty:hidden @3xl/top:flex">
        <PluginStatusItems />
      </div>
      <div className="md:hidden"><AppVersion /></div>
      <ConnectionBadge />
      <VaultBadge />
      <ApprovalsBadge />
      {panes.length > 0 && (
        <IconButton label={t("layout.sidePanel")} onClick={shell.togglePane} active={shell.pane} className="size-8">
          <PanelRight className="size-[18px]" />
        </IconButton>
      )}
    </div>
  );
}

/** The slim bar at the top of a view: menu (phones), the view's own content, what needs attention. */
export function TopBar({ children }: { children?: ReactNode }) {
  const shell = useContext(ShellContext);
  return (
    <header {...dragRegion(true)} className="glass @container/top relative z-20 flex h-12 shrink-0 items-center gap-1.5 border-b border-hairline px-2 sm:px-3 titlebar:max-md:h-14 titlebar:max-md:pt-2 titlebar:max-md:pl-24">
      <IconButton label={t("layout.menu")} onClick={shell.openDrawer} className="size-8 md:hidden">
        <Menu className="size-[18px]" />
      </IconButton>
      <div className="flex min-w-0 flex-1 items-center gap-1.5">{children}</div>
      <HeaderActions />
    </header>
  );
}

export function Layout({ children }: { children: ReactNode }) {
  const [loc] = useLocation();
  const [drawer, setDrawer] = useState(false);
  const [pane, setPane] = useState<boolean>(() => {
    try {
      return localStorage.getItem("ob.pane") === "1";
    } catch {
      return false;
    }
  });
  const panes = useSlot("pane.right");
  useEffect(() => {
    try {
      localStorage.setItem("ob.pane", pane ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, [pane]);
  useEffect(() => setDrawer(false), [loc]);

  return (
    <ShellContext.Provider value={{ openDrawer: () => setDrawer(true), pane, togglePane: () => setPane((v) => !v) }}>
      {/* The shell never scrolls as a whole: it holds what escapes its panels (relative) and cannot be scrolled (clip). */}
      <div {...dragRegion()} className="relative flex h-dvh overflow-clip bg-canvas">
        <div className="hidden shrink-0 md:flex">
          <Rail />
          <aside className="flex w-[248px] flex-col">
            <div className="flex px-2.5 pt-2.5 pb-2 titlebar:pt-[42px]">
              <SearchRow />
            </div>
            <Sidebar />
          </aside>
        </div>

        {drawer && (
          <div className="fixed inset-0 z-40 md:hidden">
            <div className="animate-fade absolute inset-0 bg-scrim" onClick={() => setDrawer(false)} />
            <div className="animate-in absolute inset-y-0 left-0 flex w-[88%] max-w-[340px] bg-canvas shadow-pop">
              <Rail onNavigate={() => setDrawer(false)} />
              <aside className="flex min-w-0 flex-1 flex-col">
                <div className="flex items-center gap-1 px-2.5 pt-2.5 pb-2 titlebar:pt-[42px]">
                  <SearchRow />
                  <IconButton label={t("layout.closeMenu")} onClick={() => setDrawer(false)} className="size-8">
                    <X className="size-5" />
                  </IconButton>
                </div>
                <Sidebar onNavigate={() => setDrawer(false)} />
              </aside>
            </div>
          </div>
        )}

        <main className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-bg md:my-1.5 md:mr-1.5 md:rounded-xl md:shadow-sheet">{children}</main>
        <SettingsPanel />
        <RightPane open={pane && panes.length > 0} onClose={() => setPane(false)} />
        <LiveViewWindow />
        <CommandPalette />
      </div>
    </ShellContext.Provider>
  );
}
