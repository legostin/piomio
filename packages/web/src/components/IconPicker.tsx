// The picture of a favorite's tile, chosen by the person: an icon from a short set (any other by its name), or an
// emoji typed in, in one of the avatars' colours. It opens where the tile's menu was and changes the tile at once;
// "Its own picture" gives back what the thing shows by itself.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { AvatarColor } from "@piomio/shared";
import { AVATAR_COLORS, AVATAR_PALETTE } from "@piomio/shared/avatar";
import { iconChoices } from "../lib/favorite-icons";
import { placeMenu, type MenuAnchor } from "../lib/menu";
import { SmilePlus } from "lucide-react";
import type { MenuItem } from "./ContextMenu";
import { Icon } from "./icon";
import { cx } from "./ui";
import { t, type MessageKey } from "../i18n";

/** "Change icon" in a favorite's menu. */
export function iconItem(onSelect: () => void): MenuItem {
  return { id: "icon", label: t("favorites.changeIcon"), icon: <SmilePlus className="size-4" />, onSelect };
}

/** A chat's own menu with "Change icon" after "Remove from favorites" (the chat is a favorite then). */
export function withIconItem(items: MenuItem[], onIcon: (() => void) | undefined): MenuItem[] {
  const at = items.findIndex((i) => i.id === "unpin");
  return at < 0 || !onIcon ? items : [...items.slice(0, at + 1), iconItem(onIcon), ...items.slice(at + 1)];
}

export function IconPicker({
  anchor,
  icon,
  color,
  onPick,
  onReset,
  onClose,
}: {
  anchor: MenuAnchor;
  icon?: string;
  color?: AvatarColor;
  /** An icon was chosen, or the colour of the one there. */
  onPick: (icon: string, color?: AvatarColor) => void;
  onReset: () => void;
  onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [query, setQuery] = useState("");
  const close = useRef(onClose);
  close.current = onClose;

  useLayoutEffect(() => {
    const el = box.current;
    if (el) setPos(placeMenu(anchor, { width: el.offsetWidth, height: el.offsetHeight }, { width: window.innerWidth, height: window.innerHeight }));
  }, [anchor]);

  useEffect(() => {
    const outside = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) close.current();
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      close.current();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape, true);
    };
  }, []);

  const choices = iconChoices(query);
  return createPortal(
    <div
      ref={box}
      role="dialog"
      aria-label={t("favorites.icon")}
      style={{ left: pos?.left ?? 0, top: pos?.top ?? 0, visibility: pos ? "visible" : "hidden" }}
      className="animate-zoom fixed z-50 w-[272px] rounded-2xl border border-hairline bg-surface p-2 shadow-pop"
    >
      <input
        autoFocus
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && choices.length === 1) onPick(choices[0], color);
        }}
        placeholder={t("favorites.iconSearch")}
        aria-label={t("favorites.iconSearch")}
        className="mb-1.5 h-8 w-full rounded-lg bg-surface-2 px-2.5 text-[13px] outline-none placeholder:text-muted"
      />
      <div className="grid max-h-[168px] grid-cols-8 gap-0.5 overflow-y-auto">
        {choices.map((name) => (
          <button
            key={name}
            type="button"
            title={name}
            aria-label={name}
            aria-pressed={name === icon}
            onClick={() => onPick(name, color)}
            className={cx("press flex size-8 items-center justify-center rounded-lg text-[17px] text-muted hover:bg-surface-2 hover:text-fg", name === icon && "bg-surface-2 text-fg")}
            style={name === icon && color ? { color: AVATAR_PALETTE[color].top } : undefined}
          >
            <Icon name={name} className="size-[18px]" fallback={Blank} />
          </button>
        ))}
        {choices.length === 0 && <p className="col-span-8 px-1 py-3 text-xs text-muted">{t("favorites.iconNone")}</p>}
      </div>
      <div className="mt-2 flex items-center gap-1.5 border-t border-hairline pt-2">
        {AVATAR_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            disabled={!icon}
            aria-label={t(`avatar.color.${c}` as MessageKey)}
            title={t(`avatar.color.${c}` as MessageKey)}
            aria-pressed={c === color}
            onClick={() => icon && onPick(icon, c)}
            className={cx("press size-4 shrink-0 rounded-full disabled:opacity-35", c === color && "ring-2 ring-fg/40 ring-offset-1 ring-offset-surface")}
            style={{ background: AVATAR_PALETTE[c].top }}
          />
        ))}
        <span className="flex-1" />
        {icon && (
          <button type="button" onClick={onReset} className="press shrink-0 rounded-md px-1.5 py-0.5 text-[11.5px] text-muted hover:bg-surface-2 hover:text-fg">
            {t("favorites.iconReset")}
          </button>
        )}
      </div>
    </div>,
    document.body,
  );
}

/** A name the icon set does not have draws nothing, so the person sees the name was not found. */
function Blank() {
  return <span className="size-[18px]" />;
}
