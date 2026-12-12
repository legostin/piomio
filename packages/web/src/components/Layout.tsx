// App shell, kept minimal: on the canvas, a top strip level with the view's top bar (the mark and the search; in the
// Mac window its buttons take the mark's place and the window is dragged from here), under it a slim rail (the Inbox,
// tasks, the live views, the settings) and the team beside it (each agent with its dialog, then group chats, then the
// machines and what runs there); all of it in a drawer on phones. The current view is a sheet on the canvas, with the
// settings panel as a second sheet beside it. Views put their own slim top bar (TopBar): the view's
// own content and only the status that needs the person right now.

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { FolderGit2, Inbox, ListChecks, Menu, PanelRight, Search, Settings, X } from "lucide-react";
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
import { ConnectionBadge, VaultBadge, WaitingBadge } from "./StatusBadges";
import { AttentionDock } from "./AttentionDock";
import { useWaiting } from "../state/attention";
import { watchAttention } from "../state/attention-notify";
import { watchBanners } from "../state/banners";
import { CommandPalette, openPalette, paletteOpen } from "./CommandPalette";
import { MOD, useShortcuts } from "./shortcuts";
import { Icon } from "./icon";
import { LiveViewWindow } from "./LiveViewWindow";
import { SettingsPanel } from "./SettingsPanel";
import { NowPane } from "./NowPane";
import { ShortcutsSheet } from "./ShortcutsSheet";
import { AppUpdateButton, MachinesBlock } from "./MachinesBlock";
import { OwlMark, type OwlMood } from "./OwlMark";
import { TeamList } from "../pages/chat/TeamList";
import { ProjectsColumn } from "../pages/projects/ProjectsColumn";
import { t } from "../i18n";
import { SideContext } from "./BesidePane";
import { closeBeside } from "../state/beside";
import { AppVersion } from "./AppVersion";

interface Shell {
  openDrawer: () => void;
  pane: boolean;
  togglePane: () => void;
}
const ShellContext = createContext<Shell>({ openDrawer: () => {}, pane: false, togglePane: () => {} });

/** The mark: its eye says whether the hub answers. */
function Brand() {
  const c = useStore(connection);
  const s = useStore(session);
  const mood: OwlMood = c === "open" ? "awake" : c === "offline" ? "asleep" : "sleepy";
  return (
    <Link href="/" className="press flex size-8 shrink-0 items-center justify-center" title={s?.version ? `Piomio ${s.version}` : "Piomio"} aria-label="Piomio">
      <OwlMark size={24} mood={mood} />
    </Link>
  );
}

/** Find anything: opens the command palette (agents, sections, actions). */
function SearchRow() {
  return (
    <button
      type="button"
      onClick={openPalette}
      title={t("palette.title")}
      className="press flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border border-border bg-surface px-2.5 text-left text-[13px] text-muted shadow-card hover:border-muted/50 hover:text-fg"
    >
      <Search className="size-[15px] shrink-0" />
      <span className="min-w-0 flex-1 truncate">{t("common.search")}</span>
      <kbd className="shrink-0 font-mono text-[10.5px] text-muted/80 max-md:hidden">{MOD}K</kbd>
    </button>
  );
}

/**
 * The slim rail left of the sidebar: the Inbox and tasks on top, then the plugins' live views (the agents' browser),
 * the settings at the bottom; their names on hover. In the Mac window the mark leads it: the window's buttons sit
 * where the strip shows it elsewhere.
 */
function Rail({ onNavigate }: { onNavigate?: () => void }) {
  const s = useStore(session);
  const p = useStore(panel);
  const taskList = useStore(tasks);
  const waitingCount = useWaiting();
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
  // Projects is a mode of the app: the side column lists the projects instead of the team.
  const [loc, navigate] = useLocation();
  const projectsMode = loc === "/projects" || loc.startsWith("/projects/");
  return (
    <nav {...dragRegion(true)} className="flex w-[48px] shrink-0 flex-col items-center gap-1 pb-2.5">
      <div className="mb-1.5 hidden titlebar:block">
        <Brand />
      </div>
      <button
        type="button"
        onClick={() => {
          navigate(projectsMode ? "/" : "/projects");
          onNavigate?.();
        }}
        aria-pressed={projectsMode}
        aria-label={t("nav.projects")}
        title={t("nav.projects")}
        className={item(projectsMode)}
      >
        <FolderGit2 className="size-[18px]" />
      </button>
      <button
        type="button"
        onClick={() => open(inboxOpen, "notifications")}
        aria-pressed={inboxOpen}
        aria-label={waitingCount > 0 ? `${t("nav.notifications")} · ${t("attention.pill", { n: waitingCount })}` : t("nav.notifications")}
        title={waitingCount > 0 ? `${t("nav.notifications")} · ${t("attention.pill", { n: waitingCount })}` : t("nav.notifications")}
        className={item(inboxOpen)}
      >
        <Inbox className="size-[18px]" />
        {/* What waits for the person comes first, in ink; with nothing waiting, what is unread, in amber. */}
        {waitingCount > 0 ? (
          <span className="candy animate-pop absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] leading-none font-semibold tabular-nums">
            {waitingCount > 99 ? "99+" : waitingCount}
          </span>
        ) : (
          !!s?.inboxUnread && (
            <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-live px-1 text-[10px] leading-none font-semibold text-live-fg tabular-nums">
              {s.inboxUnread}
            </span>
          )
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

/**
 * The left column: the strip (the mark and the search on the top bar's centre line; the Mac window's buttons instead
 * of the mark), then the rail and the team. `onClose`: it is the phones' drawer.
 */
function SideColumn({ className, onNavigate, onClose }: { className?: string; onNavigate?: () => void; onClose?: () => void }) {
  return (
    <div className={cx("flex-col", className)}>
      <div {...dragRegion(true)} className="flex h-[55px] shrink-0 items-center gap-1 pr-2.5 titlebar:pl-[84px]">
        <div className="flex w-[48px] shrink-0 justify-center titlebar:hidden">
          <Brand />
        </div>
        <SearchRow />
        {onClose && (
          <IconButton label={t("layout.closeMenu")} onClick={onClose} className="size-8">
            <X className="size-5" />
          </IconButton>
        )}
      </div>
      <div className="flex min-h-0 flex-1">
        <Rail onNavigate={onNavigate} />
        <aside className="flex min-w-0 flex-1 flex-col">
          <Sidebar onNavigate={onNavigate} />
        </aside>
      </div>
    </div>
  );
}

/** The team (agents, groups, channels), then the machines and what the plugins add. */
function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const [loc] = useLocation();
  const s = useStore(session);
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col">
        {loc === "/projects" || loc.startsWith("/projects/") ? (
          <ProjectsColumn onNavigate={onNavigate} />
        ) : (
          <TeamList activeAgentId={agentForPath(loc, s?.defaultAgent)} activeConversationId={chatForPath(loc)} activeFeedId={feedForPath(loc)} onNavigate={onNavigate} />
        )}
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
 * What the bar shows on the right: only what needs the person now (no connection, a sealed vault, what waits for them),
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
      <WaitingBadge />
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
  const side = useContext(SideContext);
  // The second page of a split window: its own content and a way to close it; the window's controls stay with the main page.
  if (side)
    return (
      <header className="glass @container/top relative z-20 flex h-12 shrink-0 items-center gap-1.5 border-b border-hairline px-2 sm:px-3">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">{children}</div>
        <IconButton label={t("beside.close")} onClick={closeBeside} className="size-8">
          <X className="size-[18px]" />
        </IconButton>
      </header>
    );
  return (
    <header {...dragRegion(true)} className="glass @container/top relative z-20 flex h-12 shrink-0 items-center gap-1.5 border-b border-hairline px-2 sm:px-3 titlebar:max-md:h-[55px] titlebar:max-md:pl-[88px] titlebar:solo:h-[55px] titlebar:solo:pl-[88px]">
      <IconButton label={t("layout.menu")} onClick={shell.openDrawer} className="size-8 md:hidden solo:hidden">
        <Menu className="size-[18px]" />
      </IconButton>
      <div className="flex min-w-0 flex-1 items-center gap-1.5">{children}</div>
      <HeaderActions />
    </header>
  );
}

export function Layout({ children, beside }: { children: ReactNode; /** The second page of a split window (BesidePane). */ beside?: ReactNode }) {
  const [loc, navigate] = useLocation();
  const [drawer, setDrawer] = useState(false);
  // A plain browser tab in the background says what started waiting with a system notification, if the person allowed it.
  useEffect(() => watchAttention(navigate), [navigate]);
  // The desktop app's hub window hands the app what waits where no hub of the app's shows it, and answers its banners.
  useEffect(() => watchBanners(navigate), [navigate]);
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
  useShortcuts();
  // Escape closes the plugins' side pane when nothing above it takes the key (a menu, a dialog, the settings panel, a
  // live view, the search): those close first, one per press.
  const paneOpen = pane && panes.length > 0;
  useEffect(() => {
    if (!paneOpen) return;
    let taken = false;
    const before = (e: KeyboardEvent) => {
      if (e.key === "Escape") taken = panel.get().open || !!liveWindow.get().expanded || paletteOpen() || !!document.querySelector("[role=dialog],[role=menu],[role=listbox]");
    };
    const after = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !taken && !e.defaultPrevented) setPane(false);
    };
    window.addEventListener("keydown", before, true);
    window.addEventListener("keydown", after);
    return () => {
      window.removeEventListener("keydown", before, true);
      window.removeEventListener("keydown", after);
    };
  }, [paneOpen]);

  return (
    <ShellContext.Provider value={{ openDrawer: () => setDrawer(true), pane, togglePane: () => setPane((v) => !v) }}>
      {/* The shell never scrolls as a whole: it holds what escapes its panels (relative) and cannot be scrolled (clip). */}
      <div {...dragRegion()} className="relative flex h-dvh overflow-clip bg-canvas">
        <SideColumn className="hidden w-[296px] shrink-0 md:flex solo:hidden!" />

        {drawer && (
          <div className="fixed inset-0 z-40 md:hidden">
            <div className="animate-fade absolute inset-0 bg-scrim" onClick={() => setDrawer(false)} />
            <SideColumn className="animate-in absolute inset-y-0 left-0 flex w-[88%] max-w-[340px] bg-canvas shadow-pop" onNavigate={() => setDrawer(false)} onClose={() => setDrawer(false)} />
          </div>
        )}

        <main className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-bg md:my-1.5 md:mr-1.5 md:rounded-xl md:shadow-sheet solo:m-0! solo:rounded-none!">
          {children}
          <AttentionDock />
        </main>
        {beside}
        <SettingsPanel />
        <NowPane />
        <RightPane open={pane && panes.length > 0} onClose={() => setPane(false)} />
        <LiveViewWindow />
        <CommandPalette />
        <ShortcutsSheet />
      </div>
    </ShellContext.Provider>
  );
}
