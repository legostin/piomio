// The settings panel: every section that is not the conversation, opened beside the chat (docked on wide screens,
// full-screen on phones). The home view lists the sections; a section renders its page in compact form.

import { WindowTitlebar } from "./WindowTitlebar";
import { useEffect, useRef, type MouseEvent, type ReactNode } from "react";
import { ArrowLeft, ChevronRight, Eraser, ExternalLink, LogOut, MessageCircleMore, ShieldCheck, X } from "lucide-react";
import { useStore } from "../lib/store";
import { clearCacheNow, logout, session } from "../state/app";
import { closePanel, openPanel, panel, panelBack } from "../state/panel";
import { usePluginRegistry } from "../plugins/slots";
import { PluginBoundary } from "../plugins/boundary";
import { t } from "../i18n";
import { Icon } from "./icon";
import { cx, EmbeddedPage, IconButton } from "./ui";
import { FavoriteStar } from "./FavoriteStar";
import { isFavoritePanel } from "@piomio/shared/favorites";
import { GROUPS, SECTIONS, sectionDef, takenBySection, type PanelSection } from "./nav";
import { AgentsPage } from "../pages/agents/AgentsPage";
import { BrainsPage } from "../pages/Brains";
import { PluginsPage } from "../pages/Plugins";
import { MachinesPage } from "../pages/Machines";
import { DevicesPage } from "../pages/Devices";
import { McpPage } from "../pages/Mcp";
import { InboxPage } from "../pages/Inbox";
import { SkillsPage } from "../pages/Skills";
import { SettingsPage } from "../pages/Settings";
import { TasksPage } from "../pages/Tasks";
import { TriggersPage } from "../pages/Triggers";
import { SpendPage } from "../pages/Spend";
import { StreamsPage } from "../pages/Streams";

function SectionBody({ section }: { section: PanelSection }) {
  const { routes } = usePluginRegistry();
  switch (section) {
    case "agents":
      return <AgentsPage />;
    case "brains":
      return <BrainsPage />;
    case "plugins":
      return <PluginsPage />;
    case "machines":
      return <MachinesPage />;
    case "devices":
      return <DevicesPage />;
    case "mcp":
      return <McpPage />;
    case "notifications":
      return <InboxPage />;
    case "skills":
      return <SkillsPage />;
    case "triggers":
      return <TriggersPage />;
    case "streams":
      return <StreamsPage />;
    case "settings":
      return <SettingsPage />;
    case "tasks":
      return <TasksPage />;
    case "spend":
      return <SpendPage />;
  }
  const route = routes.find((r) => `plugin:${r.key}` === section);
  if (!route) return null;
  const C = route.component;
  return (
    <PluginBoundary key={route.key} pluginId={route.pluginId}>
      <C pluginId={route.pluginId} />
    </PluginBoundary>
  );
}

/** A row's glyph: plain and grey. */
function Tile({ children }: { children: ReactNode }) {
  return <span className="flex size-5 shrink-0 items-center justify-center text-muted transition-colors group-hover:text-fg">{children}</span>;
}

/** One section: its tile and name; what it holds is the row's tooltip (the list stays short). */
function Row({ icon, label, hint, onClick, href }: { icon: ReactNode; label: string; hint?: string; onClick?: () => void; href?: string }) {
  const inner = (
    <>
      <Tile>{icon}</Tile>
      <span className="min-w-0 flex-1 truncate text-[13.5px]">{label}</span>
      {href ? <ExternalLink className="size-3.5 shrink-0 text-muted/70" /> : <ChevronRight className="size-3.5 shrink-0 text-muted/50" />}
    </>
  );
  const cls = "group flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-surface-2";
  return href ? (
    <a href={href} target="_blank" rel="noopener noreferrer" className={cls} title={hint}>
      {inner}
    </a>
  ) : (
    <button type="button" onClick={onClick} className={cls} title={hint}>
      {inner}
    </button>
  );
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section>
      <div className="px-2.5 pb-1 text-[11.5px] font-medium text-muted">{label}</div>
      <div className="flex flex-col">
        {children}
      </div>
    </section>
  );
}

function Home() {
  const s = useStore(session);
  const { routes } = usePluginRegistry();
  // A plugin page at a section's address (the old Triggers page) is the section's now.
  const pluginPages = routes.filter((r) => r.nav && !r.path.includes(":") && !takenBySection(r.path));
  return (
    <div className="flex flex-col gap-4 px-2.5 pt-1 pb-6">
      <div className="flex items-start gap-2.5 px-2.5 text-[12.5px] leading-relaxed text-muted">
        <MessageCircleMore className="mt-0.5 size-4 shrink-0" />
        <span>{t("panel.askHint")}</span>
      </div>
      {GROUPS.map((g) => {
        const items = SECTIONS.filter((x) => x.group === g.id);
        const extra = g.id === "assistant" ? pluginPages : [];
        return (
          <Group key={g.id} label={t(g.label)}>
            {items.map((x) => (
              <Row key={x.id} icon={<x.icon className="size-4" />} label={t(x.label)} hint={t(x.hint)} onClick={() => openPanel(x.id)} />
            ))}
            {extra.map((r) => (
              <Row
                key={r.key}
                icon={<Icon name={r.icon} className="size-4" />}
                label={r.title}
                hint={t("panel.hint.plugin", { plugin: s?.uiPlugins.find((p) => p.id === r.pluginId)?.name ?? r.pluginId })}
                onClick={() => openPanel(`plugin:${r.key}`)}
              />
            ))}
            {g.id === "general" && s && (
              <>
                <Row icon={<ShieldCheck className="size-4" />} label={t("common.securityConsole")} hint={t("panel.hint.console")} href={s.consoleUrl} />
                <button type="button" onClick={() => void clearCacheNow()} title={t("panel.hint.clearCache")} className="group flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13.5px] transition-colors hover:bg-surface-2">
                  <Tile>
                    <Eraser className="size-4" />
                  </Tile>
                  {t("common.clearCache")}
                </button>
                <button type="button" onClick={() => void logout()} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13.5px] text-danger transition-colors hover:bg-danger-soft">
                  <span className="flex size-5 shrink-0 items-center justify-center">
                    <LogOut className="size-4" />
                  </span>
                  {t("common.logout")}
                </button>
              </>
            )}
          </Group>
        );
      })}
    </div>
  );
}

export function SettingsPanel() {
  const p = useStore(panel);
  const { routes } = usePluginRegistry();
  const body = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!p.open) return;
    const onKey = (e: KeyboardEvent) => {
      // A key something else took (a reply cancelled in the composer, a menu or the search closing) is not the panel's.
      if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector("[role=dialog][aria-modal=true]")) closePanel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [p.open]);
  useEffect(() => {
    body.current?.scrollTo({ top: 0 });
  }, [p.section, p.item]);

  if (!p.open) return null;
  const home = p.section === "home";
  const def = p.section === "home" ? undefined : sectionDef(p.section);
  const route = !home && !def ? routes.find((r) => `plugin:${r.key}` === p.section) : undefined;
  const title = home ? t("nav.settings") : def ? t(def.label) : (route?.title ?? t("nav.settings"));

  // A link inside a section that leads to a conversation or task closes the panel while it covers the chat: a full
  // screen on phones, a sheet over the chat on mid-size windows. Next to the chat only from 1280px, where both fit.
  const onClick = (e: MouseEvent) => {
    const a = (e.target as HTMLElement).closest("a[href^='/']");
    if (a && window.matchMedia("(max-width: 1279px)").matches) closePanel();
  };

  return (
    <>
      <div className="animate-fade fixed inset-0 z-30 hidden bg-scrim md:block xl:hidden" onClick={closePanel} aria-hidden />
      <aside
        aria-label={t("nav.settings")}
        className="window-overlay animate-slide fixed inset-0 z-40 flex flex-col overflow-hidden bg-bg md:inset-y-1.5 md:right-1.5 md:left-auto md:w-[540px] md:max-w-[calc(100vw-5rem)] md:rounded-xl md:shadow-pop xl:relative xl:inset-auto xl:z-auto xl:my-1.5 xl:mr-1.5 xl:max-w-none xl:shrink-0 xl:shadow-sheet 2xl:w-[600px]"
        onClick={onClick}
      >
        <WindowTitlebar className="md:hidden" />
        <div className="glass flex h-12 shrink-0 items-center gap-1 px-2">
          {!home && (
            <IconButton label={t("common.back")} onClick={panelBack} className="size-8">
              <ArrowLeft className="size-[18px]" />
            </IconButton>
          )}
          <h2 key={title} className={cx("animate-fade min-w-0 flex-1 truncate text-[13.5px] font-semibold", home && "pl-2")}>
            {title}
          </h2>
          <FavoriteStar of={def && isFavoritePanel(def.id) ? { kind: "panel", ref: def.id } : route ? { kind: "plugin", ref: `${route.pluginId}:${route.path}` } : undefined} />
          <IconButton label={t("layout.closePanel")} onClick={closePanel} className="size-8">
            <X className="size-[18px]" />
          </IconButton>
        </div>
        <div ref={body} className="min-h-0 flex-1 overflow-y-auto">
          <EmbeddedPage.Provider value={true}>{home ? <Home /> : <SectionBody section={p.section as PanelSection} />}</EmbeddedPage.Provider>
        </div>
      </aside>
    </>
  );
}
