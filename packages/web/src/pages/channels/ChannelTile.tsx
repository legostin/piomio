// A channel's picture: a tinted tile with a newspaper, in a colour of the agents' palette picked from the channel's id
// (the phone app picks the same: ChannelTile in ChannelViews.swift). Paused, it goes grey.

import type { CSSProperties } from "react";
import { Newspaper } from "lucide-react";
import { AVATAR_PALETTE, defaultAvatar } from "@piomio/shared/avatar";
import { cx } from "../../components/ui";

export function ChannelTile({ feedId, size = 36, paused, className }: { feedId: string; size?: number; running?: boolean; paused?: boolean; className?: string }) {
  const colour = AVATAR_PALETTE[defaultAvatar(feedId).color].bottom;
  const style: CSSProperties = {
    width: size,
    height: size,
    borderRadius: Math.round(size * 0.26),
    background: `color-mix(in srgb, ${colour} 14%, var(--surface))`,
    color: colour,
  };
  return (
    <span className={cx("flex shrink-0 items-center justify-center transition-[filter,opacity]", paused && "opacity-55 grayscale", className)} style={style} aria-hidden>
      <Newspaper style={{ width: size * 0.5, height: size * 0.5 }} strokeWidth={2} />
    </span>
  );
}
