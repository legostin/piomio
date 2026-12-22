// The favorites at the top of the side column: a row of tiles, six of them, the rest behind "N more". A tile is a
// picture alone (a chat's face, a page's or panel's icon, or the one the person chose); its name shows on hover. One
// click opens it. A tile has its menu (right click, a long press): a chat's own menu, with "Change icon" in it; for
// anything else Open, Change icon, Remove. Tiles are dragged onto one another to put them in another order. Marks sit
// in a tile's corners: what waits there on the left, what is unread on the right.

import { useLayoutEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link, useLocation } from "wouter";
import { ChevronDown, ChevronUp, Crown, ExternalLink, FolderGit2, LayoutTemplate, Monitor, StarOff } from "lucide-react";
import type { Favorite, FavoritePanel } from "@piomio/shared";
import { AVATAR_PALETTE } from "@piomio/shared/avatar";
import { FAVORITES_SHOWN, favoriteId } from "@piomio/shared/favorites";
import { useStore } from "../../lib/store";
import { dropPlace, shownTiles, tileName, type FavoriteTile } from "../../lib/favorites";
import type { MenuAnchor } from "../../lib/menu";
import { mediaSrc } from "../../lib/media";
import { chatName, chatUnread, type SideChat } from "../../lib/side-list";
import { desktopApp, desktopPio } from "../../lib/desktop";
import { removeFavorite, setFavorite } from "../../state/favorites";
import { openedPage, openPage } from "../../state/page-view";
import { closePanel, openPanel, panel } from "../../state/panel";
import { favoritesOpen, setFavoritesOpen } from "../../state/prefs";
import { liveWindowActions } from "../../plugins/liveview";
import { ContextMenu, type MenuItem } from "../../components/ContextMenu";
import { Icon } from "../../components/icon";
import { iconItem, IconPicker } from "../../components/IconPicker";
import { sectionDef } from "../../components/nav";
import { QuietImg } from "../../components/picture";
import { UnreadBadge } from "../../components/UnreadBadge";
import { cx } from "../../components/ui";
import { t } from "../../i18n";
import { Face, lookOf, NO_CALLOUT, useFileDrop, useMenuTriggers, WaitingMark, type ChatProps } from "./side-parts";

/** What a dragged tile carries: its favorite's id. */
const DRAG = "application/x-piomio-favorite";

/**
 * A mouse or trackpad: names show on hover and tiles are dragged. Under a finger a long press is the tile's menu, and
 * there is no hover to end a hint.
 */
const POINTER = typeof window !== "undefined" && !!window.matchMedia?.("(hover: hover) and (pointer: fine)").matches;

const panelName = (section: FavoritePanel) => {
  const def = sectionDef(section);
  return def ? t(def.label) : section;
};

/** The picker of a favorite's own picture, opened where its menu was. */
export function useIconPicker(favorites: readonly Favorite[]): { open: (id: string, anchor: MenuAnchor) => void; element: ReactNode } {
  const [at, setAt] = useState<{ id: string; anchor: MenuAnchor } | null>(null);
  const f = at ? favorites.find((x) => favoriteId(x) === at.id) : undefined;
  return {
    open: (id, anchor) => setAt({ id, anchor }),
    element:
      at && f ? (
        <IconPicker
          anchor={at.anchor}
          icon={f.icon}
          color={f.color}
          onPick={(icon, color) => void setFavorite({ kind: f.kind, ref: f.ref, icon, color: color ?? null }, favorites)}
          onReset={() => {
            void setFavorite({ kind: f.kind, ref: f.ref, icon: null }, favorites);
            setAt(null);
          }}
          onClose={() => setAt(null)}
        />
      ) : null,
  };
}

interface Hint {
  name: string;
  /** The tile's middle and its lower edge, in the window. */
  x: number;
  y: number;
}

/** A tile's name under it, at once, kept inside the window. */
function HintBubble({ hint }: { hint: Hint }) {
  const box = useRef<HTMLSpanElement>(null);
  const [left, setLeft] = useState<number>();
  useLayoutEffect(() => {
    const w = box.current?.offsetWidth ?? 0;
    setLeft(Math.max(6, Math.min(window.innerWidth - w - 6, hint.x - w / 2)));
  }, [hint.name, hint.x]);
  return createPortal(
    <span
      ref={box}
      role="tooltip"
      style={{ left: left ?? 0, top: hint.y + 5, visibility: left === undefined ? "hidden" : "visible" }}
      className="pointer-events-none fixed z-50 max-w-60 truncate rounded-md bg-fg px-2 py-[3px] text-[11.5px] font-medium text-bg shadow-pop"
    >
      {hint.name}
    </span>,
    document.body,
  );
}

interface Shell {
  id: string;
  name: string;
  /** What a screen reader hears: the name, and what goes on there. */
  label?: string;
  /** A link's address; without one the tile is a button. */
  href?: string;
  onOpen?: () => void;
  active: boolean;
  /** Lit without being the open one: its menu is open, or a file is over it. */
  lit?: boolean;
  waiting?: number;
  unread?: number;
  triggers: object;
  /** Files dropped on a chat's tile. */
  files?: { onDragEnter: (e: DragEvent) => void; onDragOver: (e: DragEvent) => void; onDragLeave: () => void; onDrop: (e: DragEvent) => void };
  onHint: (hint: Hint | null) => void;
  onMove: (from: string, onto: string) => void;
  children: ReactNode;
}

function TileShell({ id, name, label, href, onOpen, active, lit, waiting = 0, unread = 0, triggers, files, onHint, onMove, children }: Shell) {
  const [target, setTarget] = useState(false);
  const carries = (e: DragEvent) => [...e.dataTransfer.types].includes(DRAG);
  const className = cx(
    "press flex h-9 w-full items-center justify-center rounded-[10px]",
    NO_CALLOUT,
    active ? "bg-row-active ring-1 ring-fg/15 ring-inset" : lit ? "bg-row-active" : "bg-row-hover hover:bg-row-active",
    (target || (lit && files)) && "ring-1 ring-fg/30 ring-inset",
  );
  const common = { "aria-label": label ?? name, "aria-current": active ? ("page" as const) : undefined, draggable: false, className, ...triggers };
  return (
    <div
      className="relative"
      draggable={POINTER}
      onMouseEnter={(e) => {
        if (!POINTER) return;
        const r = e.currentTarget.getBoundingClientRect();
        onHint({ name, x: r.left + r.width / 2, y: r.bottom });
      }}
      onMouseLeave={() => onHint(null)}
      onPointerDown={() => onHint(null)}
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG, id);
        e.dataTransfer.effectAllowed = "move";
        onHint(null);
      }}
      onDragEnter={(e) => (carries(e) ? e.preventDefault() : files?.onDragEnter(e))}
      onDragOver={(e) => {
        if (!carries(e)) return files?.onDragOver(e);
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setTarget(true);
      }}
      onDragLeave={() => {
        setTarget(false);
        files?.onDragLeave();
      }}
      onDrop={(e) => {
        const from = e.dataTransfer.getData(DRAG);
        if (!from) return files?.onDrop(e);
        e.preventDefault();
        setTarget(false);
        if (from !== id) onMove(from, id);
      }}
    >
      {href ? (
        <Link href={href} onClick={onOpen} {...common}>
          {children}
        </Link>
      ) : (
        <button type="button" onClick={onOpen} {...common}>
          {children}
        </button>
      )}
      {/* Inside the tile, a corner each: the list scrolls and cuts whatever sticks out of it. */}
      {waiting > 0 && (
        <span className="pointer-events-none absolute top-px left-px flex">
          <WaitingMark n={waiting} small />
        </span>
      )}
      {unread > 0 && (
        <span className="pointer-events-none absolute top-px right-px flex">
          <UnreadBadge n={unread} small />
        </span>
      )}
    </div>
  );
}

/** The picture the person chose for a tile. */
function OwnPicture({ favorite }: { favorite: Favorite }) {
  return (
    <span className="flex text-[19px] leading-none text-fg/75" style={favorite.color ? { color: AVATAR_PALETTE[favorite.color].top } : undefined}>
      <Icon name={favorite.icon} className="size-5" />
    </span>
  );
}

interface TileCommon {
  onHint: (hint: Hint | null) => void;
  onMove: (from: string, onto: string) => void;
  onNavigate?: () => void;
}

function ChatTile({ tile, chat, onHint, onMove }: { tile: FavoriteTile; chat: ChatProps } & TileCommon) {
  const { c, active, waiting = 0, menu, byId, onNavigate } = chat;
  const look = lookOf(c, byId);
  const triggers = useMenuTriggers(look.menuId, menu);
  const drop = useFileDrop(look.dropTo, c.path, onNavigate);
  const name = chatName(c);
  const companion = c.kind === "agent" && !!c.agent.companion;
  const open = () => {
    // The companion's face comes back onto the screen with its chat (the face's ✕ puts it away).
    const app = companion ? desktopApp() : undefined;
    if (app && !app.pio) desktopPio(app, true);
    onNavigate?.();
  };
  return (
    <TileShell
      id={tile.id}
      name={drop.over ? t("team.dropFile") : name}
      label={look.running ? `${name} · ${look.running}` : name}
      href={c.path}
      onOpen={open}
      active={active}
      lit={menu.openFor === look.menuId || drop.over}
      waiting={waiting}
      unread={chatUnread(c)}
      triggers={triggers}
      files={drop.handlers}
      onHint={onHint}
      onMove={onMove}
    >
      <span className="relative flex">
        {tile.favorite.icon ? <OwnPicture favorite={tile.favorite} /> : <Face c={c} size={24} byId={byId} ring={active ? "bg-row-active ring-row-active" : "bg-row-hover ring-row-hover"} running={!!look.running} />}
        {c.kind === "agent" && c.lead && <Crown className="absolute -right-1.5 -bottom-1 size-2.5 fill-muted/70 text-transparent" role="img" aria-label={t("team.defaultAgent")} />}
        {(companion ? !!c.member?.presence : !!tile.favorite.icon && !!look.running) && <span className="live-dot absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-row-hover" aria-hidden />}
      </span>
    </TileShell>
  );
}

/** Anything that is not a chat: a page, a project, a panel of the app, a plugin's page or live view. */
function ThingTile({ tile, onMenu, menuOpen, onHint, onMove, onNavigate }: { tile: Exclude<FavoriteTile, { kind: "chat" }>; onMenu: (anchor: MenuAnchor) => void; menuOpen: boolean } & TileCommon) {
  const [loc] = useLocation();
  const p = useStore(panel);
  const page = useStore(openedPage);
  const triggers = useMenuTriggers(tile.id, { open: (_id, anchor) => onMenu(anchor) });
  const look = tileLook(tile);
  const active =
    tile.kind === "project"
      ? loc === look.href || loc.startsWith(`${look.href}/`)
      : tile.kind === "panel"
        ? p.open && p.section === tile.section
        : tile.kind === "plugin"
          ? (p.open && p.section === `plugin:${tile.route.key}`) || loc === tile.route.path
          : tile.kind === "page" && page === tile.page.id;
  return (
    <TileShell
      id={tile.id}
      name={tileName(tile, panelName)}
      href={look.href}
      onOpen={() => {
        openTile(tile, active);
        onNavigate?.();
      }}
      active={active}
      lit={menuOpen}
      triggers={triggers}
      onHint={onHint}
      onMove={onMove}
    >
      {tile.favorite.icon ? <OwnPicture favorite={tile.favorite} /> : <span className="flex text-muted">{look.picture}</span>}
    </TileShell>
  );
}

/** A page's cover, small; the page icon without one (or when it does not load). */
function PageCover({ cover }: { cover?: string }) {
  const [failed, setFailed] = useState(false);
  if (!cover || failed) return <LayoutTemplate className="size-5" />;
  return <QuietImg src={mediaSrc(cover)} alt="" loading="lazy" onFail={() => setFailed(true)} className="size-6 rounded-md object-cover" />;
}

/** A thing's own picture, and its address when it has one. */
function tileLook(tile: Exclude<FavoriteTile, { kind: "chat" }>): { picture: ReactNode; href?: string } {
  switch (tile.kind) {
    case "page":
      return { picture: <PageCover cover={tile.page.cover} /> };
    case "project":
      return { picture: <FolderGit2 className="size-5" />, href: `/projects/${encodeURIComponent(tile.project.id)}` };
    case "panel": {
      const C = sectionDef(tile.section)?.icon;
      return { picture: C ? <C className="size-5" /> : null };
    }
    case "plugin":
      // A page of its own (not one of the panel's) lives at its address.
      return { picture: <Icon name={tile.route.icon} className="size-5" />, ...(tile.route.nav ? {} : { href: tile.route.path }) };
    case "live":
      return { picture: <Icon name={tile.view.icon} className="size-5" fallback={Monitor} /> };
  }
}

/** One click on a tile without an address: the page over everything, the panel beside the chat, the live window. */
function openTile(tile: Exclude<FavoriteTile, { kind: "chat" }>, active: boolean): void {
  if (tile.kind === "page") openPage(tile.page.id);
  else if (tile.kind === "panel") active ? closePanel() : openPanel(tile.section);
  else if (tile.kind === "plugin" && tile.route.nav) active ? closePanel() : openPanel(`plugin:${tile.route.key}`);
  else if (tile.kind === "live") liveWindowActions.expand(tile.view.key);
}

export function FavoriteTiles({
  tiles,
  favorites,
  chatProps,
  onIcon,
  onNavigate,
}: {
  tiles: FavoriteTile[];
  /** The whole list, the ones without a tile too: a tile's place is counted in it. */
  favorites: readonly Favorite[];
  chatProps: (c: SideChat) => ChatProps;
  /** Opens the icon picker for a favorite. */
  onIcon: (id: string, anchor: MenuAnchor) => void;
  onNavigate?: () => void;
}) {
  const open = useStore(favoritesOpen);
  const [hint, setHint] = useState<Hint | null>(null);
  const [menu, setMenu] = useState<{ id: string; anchor: MenuAnchor } | null>(null);
  const [, navigate] = useLocation();
  if (!tiles.length) return null;

  const { first, more } = shownTiles(tiles, FAVORITES_SHOWN, open);
  const hidden = tiles.length - first.length;
  const move = (from: string, onto: string) => {
    const f = favorites.find((x) => favoriteId(x) === from);
    const at = dropPlace(favorites, onto);
    if (f && at !== undefined) void setFavorite({ kind: f.kind, ref: f.ref, at }, favorites);
  };
  const common = { onHint: setHint, onMove: move, onNavigate };
  const draw = (tile: FavoriteTile) =>
    tile.kind === "chat" ? (
      <ChatTile key={tile.id} tile={tile} chat={chatProps(tile.chat)} {...common} />
    ) : (
      <ThingTile key={tile.id} tile={tile} menuOpen={menu?.id === tile.id} onMenu={(anchor) => setMenu({ id: tile.id, anchor })} {...common} />
    );

  const menuTile = menu ? tiles.find((x) => x.id === menu.id) : undefined;
  const items: MenuItem[] =
    menu && menuTile && menuTile.kind !== "chat"
      ? [
          {
            id: "open",
            label: t("favorites.open"),
            icon: <ExternalLink className="size-4" />,
            onSelect: () => {
              const href = tileLook(menuTile).href;
              if (href) navigate(href);
              else openTile(menuTile, false);
              onNavigate?.();
            },
          },
          iconItem(() => onIcon(menu.id, menu.anchor)),
          { id: "remove", label: t("favorites.remove"), icon: <StarOff className="size-4" />, divider: true, onSelect: () => void removeFavorite(menuTile.favorite, favorites) },
        ]
      : [];

  return (
    <nav aria-label={t("favorites.title")} className="px-0.5 pt-0.5 pb-1">
      <div className="grid grid-cols-6 gap-1">
        {first.map(draw)}
        {more.map(draw)}
      </div>
      {hidden > 0 && (
        <button
          type="button"
          onClick={() => setFavoritesOpen(!open)}
          aria-expanded={open}
          className="press mt-0.5 flex h-5 items-center gap-0.5 rounded-md px-1 text-[11.5px] text-muted hover:text-fg"
        >
          {open ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
          {open ? t("favorites.fold") : t("favorites.more", { n: hidden })}
        </button>
      )}
      {hint && <HintBubble hint={hint} />}
      {menu && items.length > 0 && <ContextMenu anchor={menu.anchor} items={items} label={menuTile ? tileName(menuTile, panelName) : undefined} onClose={() => setMenu(null)} />}
    </nav>
  );
}
