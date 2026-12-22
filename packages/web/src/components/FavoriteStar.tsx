// The star in the header of a page, a panel or a plugin's view: adds it to the favorites (the tiles of the side
// column), or takes it away. It shows once the favorites are read; on a hub from before them there is none.

import { useEffect } from "react";
import { Star } from "lucide-react";
import type { FavoriteKind } from "@piomio/shared";
import { useStore } from "../lib/store";
import { ensureFavorites, favorites, isFavorite, removeFavorite, setFavorite } from "../state/favorites";
import { cx } from "./ui";
import { t } from "../i18n";

/** Whether the thing is a favorite and the way to change that; undefined until the favorites are read. */
export function useFavorite(of: { kind: FavoriteKind; ref: string } | undefined): { on: boolean; label: string; toggle: () => void } | undefined {
  const list = useStore(favorites);
  useEffect(ensureFavorites, []);
  if (!list || !of) return undefined;
  const on = isFavorite(list, of);
  return {
    on,
    label: t(on ? "favorites.remove" : "favorites.add"),
    toggle: () => void (on ? removeFavorite(of, list) : setFavorite(of, list)),
  };
}

export function FavoriteStar({ of, className }: { of: { kind: FavoriteKind; ref: string } | undefined; className?: string }) {
  const f = useFavorite(of);
  if (!f) return null;
  return (
    <button
      type="button"
      aria-label={f.label}
      title={f.label}
      aria-pressed={f.on}
      onClick={f.toggle}
      className={cx("press inline-flex size-8 shrink-0 items-center justify-center rounded-lg hover:bg-surface-2", f.on ? "text-fg" : "text-muted hover:text-fg", className)}
    >
      <Star className={cx("size-[17px]", f.on && "fill-current")} />
    </button>
  );
}
