import { t } from "../i18n";

/** The small count of unread messages (or posts) on a row or a tab: a small amber count. */
export function UnreadBadge({ n, small }: { n: number; small?: boolean }) {
  return (
    <span
      className={`animate-pop flex shrink-0 items-center justify-center rounded-full bg-live font-semibold text-live-fg tabular-nums ${small ? "h-3.5 min-w-3.5 px-[3px] text-[9px]" : "h-[17px] min-w-[17px] px-1 text-[10px]"}`}
      title={t("team.unread", { n })}
      aria-label={t("team.unread", { n })}
    >
      {n > 99 ? "99+" : n}
    </span>
  );
}
