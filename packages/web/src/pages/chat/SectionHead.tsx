// A section's quiet heading in the side column ("Chats", "Projects").

import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { useSelector } from "../../state/app";
import { setSidebarFolded, sidebarFolded } from "../../state/prefs";
import { cx } from "../../components/ui";

/**
 * A section's quiet heading: a click folds the section (kept for this browser), `mark` stands beside the name while it
 * is folded, `action` at the row's end.
 */
export function SectionHead({ id, label, mark, action }: { id: string; label: string; mark?: ReactNode; action?: ReactNode }) {
  const folded = useSelector(sidebarFolded, (list) => list.includes(id));
  return (
    <div className="flex h-8 items-center gap-1 pr-0.5 pl-2">
      <button type="button" aria-expanded={!folded} onClick={() => setSidebarFolded(id, !folded)} className="press flex min-w-0 flex-1 items-center gap-1 rounded-md text-left text-[12px] font-medium text-muted hover:text-fg">
        <span className="truncate">{label}</span>
        <ChevronDown className={cx("size-3.5 shrink-0 transition-transform", folded && "-rotate-90")} />
        {folded && mark}
      </button>
      {action}
    </div>
  );
}
