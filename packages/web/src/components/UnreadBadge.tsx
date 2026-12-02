import { t } from "../i18n";

/** The small count of unread messages (or posts) on a row or a tab: a small amber count. */
export function UnreadBadge({ n }: { n: number }) {
  return (
    <span
      className="animate-pop flex h-[17px] min-w-[17px] shrink-0 items-center justify-center rounded-full bg-live px-1 text-[10px] font-semibold text-live-fg tabular-nums"
      title={t("team.unread", { n })}
      aria-label={t("team.unread", { n })}
    >
      {n > 99 ? "99+" : n}
    </span>
  );
}
