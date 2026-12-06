// Piomio's mark: "io" on an ink tile, a bar and a ring. The ring is also an eye: it blinks now and then, and shows
// the connection when asked to: open when the hub answers, narrowed while connecting, closed while it is away.
// The same drawing as the app icon (packaging/assets/app-icon.svg) and the favicon.

import { cx } from "./ui";

export type OwlMood = "awake" | "sleepy" | "asleep";

/** The glyph alone in a 64×64 box (no tile), for the app icon's and the favicon's sources to copy. */
export const MARK_BAR = { x: 12.5, y: 19, width: 9, height: 26, rx: 4.5 };
export const MARK_RING = "M38.5 19a13 13 0 1 1 0 26 13 13 0 0 1 0-26zm0 8.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9z";

export function OwlMark({ size = 28, mood = "awake", className }: { size?: number; mood?: OwlMood; className?: string }) {
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} className={cx("owl-mark shrink-0", `is-${mood}`, className)} aria-hidden="true">
      <rect width="64" height="64" rx="15" fill="var(--fg)" />
      <g fill="var(--bg)">
        <rect {...MARK_BAR} />
        <path className="owl-eye" fillRule="evenodd" d={MARK_RING} />
      </g>
    </svg>
  );
}
