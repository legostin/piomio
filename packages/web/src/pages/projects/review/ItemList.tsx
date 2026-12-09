// The review's items on the left: a tick each, the title, a mark when it has a comment, its evidence chips, and the
// previous round's comment with the agent's answer as a quiet line.

import { MessageSquare } from "lucide-react";
import type { ReviewItem } from "@piomio/shared";
import { evidenceChip } from "../../../lib/review";
import { Icon } from "../../../components/icon";
import { cx } from "../../../components/ui";
import { t } from "../../../i18n";

export function ItemList({ items, selected, readOnly, onSelect, onTick }: { items: ReviewItem[]; selected?: string; readOnly: boolean; onSelect: (id: string) => void; onTick: (it: ReviewItem) => void }) {
  return (
    <ul role="listbox" aria-label={t("review.tab.review")} className="flex flex-col gap-1">
      {items.map((it) => (
        <li key={it.id} role="option" aria-selected={it.id === selected}>
          <div
            onClick={() => onSelect(it.id)}
            data-item={it.id}
            className={cx("flex cursor-pointer gap-2.5 rounded-xl px-2.5 py-2", it.id === selected ? "bg-row-active" : "hover:bg-row-hover")}
          >
            <input
              type="checkbox"
              checked={!!it.ok}
              disabled={readOnly}
              aria-label={t("review.accept")}
              onClick={(e) => e.stopPropagation()}
              onChange={() => onTick(it)}
              className="mt-0.5 size-4 shrink-0 accent-[var(--color-fg)]"
            />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <span className={cx("text-[13.5px] leading-snug", it.ok && "text-muted")}>
                {it.title}
                {it.comment?.trim() && <MessageSquare className="ml-1.5 inline size-3.5 align-[-2px] text-accent" aria-label={t("review.comment")} />}
              </span>
              {it.evidence.length > 0 && (
                <span className="flex flex-wrap gap-1">
                  {it.evidence.map((e, i) => {
                    const chip = evidenceChip(e);
                    return (
                      <span key={i} className="inline-flex max-w-full items-center gap-1 rounded-md bg-surface-2 px-1.5 py-0.5 text-[11.5px] text-muted">
                        <Icon name={chip.icon} className="size-3 shrink-0" />
                        <span className="truncate">{chip.label}</span>
                      </span>
                    );
                  })}
                </span>
              )}
              {it.prev && (
                <span className="text-[12px] leading-snug text-muted">
                  {t("review.prev", { comment: it.prev.comment })}
                  {it.prev.answer && <> · {t("review.prevAnswer", { answer: it.prev.answer })}</>}
                </span>
              )}
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}
