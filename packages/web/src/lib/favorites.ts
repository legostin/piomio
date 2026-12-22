// The favorites as the side column's tiles: each one with the thing it names, found among what the page has loaded.
// A favorite whose thing is not there (a page not read yet, a plugin that is off, an archived chat) has no tile.

import type { Favorite, FavoritePanel, PageView, Project } from "@piomio/shared";
import { favoriteId, FAVORITE_PANELS } from "@piomio/shared/favorites";
import type { SideChat } from "./side-list";
import { chatName } from "./side-list";

/** A plugin's page or live view, as the registry has it (plugins/registry.ts). */
export interface PluginThing {
  pluginId: string;
  key: string;
  title: string;
  icon?: string;
}

export type FavoriteTile = { id: string; favorite: Favorite } & (
  | { kind: "chat"; chat: SideChat }
  | { kind: "page"; page: PageView }
  | { kind: "project"; project: Project }
  | { kind: "panel"; section: FavoritePanel }
  | { kind: "plugin"; route: PluginThing & { path: string; nav: boolean } }
  | { kind: "live"; view: PluginThing & { id: string } }
);

export interface FavoriteThings {
  chats: ReadonlyMap<string, SideChat>;
  pages: readonly PageView[] | null;
  projects: readonly Project[] | null;
  routes: readonly (PluginThing & { path: string; nav: boolean })[];
  liveViews: readonly (PluginThing & { id: string })[];
}

/** What a plugin favorite's ref names: the plugin and, after the first colon, its page's path or its view's id. */
export function pluginRef(ref: string): { pluginId: string; rest: string } {
  const at = ref.indexOf(":");
  return at < 0 ? { pluginId: ref, rest: "" } : { pluginId: ref.slice(0, at), rest: ref.slice(at + 1) };
}

export function favoriteTiles(favorites: readonly Favorite[], things: FavoriteThings): FavoriteTile[] {
  const out: FavoriteTile[] = [];
  for (const favorite of favorites) {
    const id = favoriteId(favorite);
    const base = { id, favorite };
    switch (favorite.kind) {
      case "agent":
      case "group":
      case "channel": {
        const chat = things.chats.get(id);
        if (chat) out.push({ ...base, kind: "chat", chat });
        break;
      }
      case "page": {
        const page = things.pages?.find((p) => p.id === favorite.ref);
        if (page) out.push({ ...base, kind: "page", page });
        break;
      }
      case "project": {
        const project = things.projects?.find((p) => p.id === favorite.ref);
        if (project) out.push({ ...base, kind: "project", project });
        break;
      }
      case "panel":
        if ((FAVORITE_PANELS as readonly string[]).includes(favorite.ref)) out.push({ ...base, kind: "panel", section: favorite.ref as FavoritePanel });
        break;
      case "plugin": {
        const { pluginId, rest } = pluginRef(favorite.ref);
        const route = things.routes.find((r) => r.pluginId === pluginId && r.path === rest);
        if (route) out.push({ ...base, kind: "plugin", route });
        break;
      }
      case "live": {
        const { pluginId, rest } = pluginRef(favorite.ref);
        const view = things.liveViews.find((v) => v.pluginId === pluginId && v.id === rest);
        if (view) out.push({ ...base, kind: "live", view });
        break;
      }
    }
  }
  return out;
}

/** The tile's name: all its hint says. A panel's name is the app's own (`panelName`). */
export function tileName(tile: FavoriteTile, panelName: (section: FavoritePanel) => string): string {
  switch (tile.kind) {
    case "chat":
      return chatName(tile.chat);
    case "page":
      return tile.page.title;
    case "project":
      return tile.project.name;
    case "panel":
      return panelName(tile.section);
    case "plugin":
      return tile.route.title;
    case "live":
      return tile.view.title;
  }
}

/** The tiles the column shows before "N more", and the rest behind it. */
export function shownTiles<T>(tiles: readonly T[], shown: number, open: boolean): { first: T[]; more: T[] } {
  return { first: tiles.slice(0, shown), more: open ? tiles.slice(shown) : [] };
}

/**
 * Where a dragged favorite goes when it is dropped on another: that one's place in the whole list (the favorites
 * without tiles keep theirs).
 */
export function dropPlace(favorites: readonly Favorite[], onto: string): number | undefined {
  const at = favorites.findIndex((f) => favoriteId(f) === onto);
  return at < 0 ? undefined : at;
}
