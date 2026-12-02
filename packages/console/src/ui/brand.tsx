import { ShieldCheck } from "lucide-react";
import { cx } from "./kit.tsx";

/** Piomio's mark ("io" on an ink tile: a bar and a ring, the same drawing as the app's and the favicon) with a shield: the security console. */
export function Logo({ size = "md" }: { size?: "md" | "lg" }) {
  return (
    <span className={cx("relative inline-flex shrink-0", size === "lg" ? "size-12" : "size-8")} aria-hidden>
      <svg viewBox="0 0 64 64" className="size-full">
        <rect width="64" height="64" rx="15" fill="var(--owl-fg)" />
        <g fill="var(--owl-bg)">
          <rect x="12.5" y="19" width="9" height="26" rx="4.5" />
          <path fillRule="evenodd" d="M38.5 19a13 13 0 1 1 0 26 13 13 0 0 1 0-26zm0 8.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9z" />
        </g>
      </svg>
      <span className={cx("absolute -right-1 -bottom-1 inline-flex items-center justify-center rounded-full bg-surface text-fg ring-1 ring-line-strong", size === "lg" ? "size-5" : "size-4")}>
        <ShieldCheck className={size === "lg" ? "size-3.5" : "size-3"} strokeWidth={2.4} />
      </span>
    </span>
  );
}

/** Thin ink strip on top of every screen: a constant visual cue that this is the security console. */
export function AccentStrip() {
  return <div className="fixed inset-x-0 top-0 z-50 h-[3px] bg-brand" aria-hidden />;
}
