// The small mark of the brain a project session thinks with, in the side column: Claude Code, Codex, Kimi, or a
// generic chip for the rest. Simple drawn marks of our own, sized like an icon.

import { Cpu } from "lucide-react";
import { brainMark } from "../../state/projects";
import { cx } from "../../components/ui";

const NAMES: Record<string, string> = { claude: "Claude Code", codex: "Codex", kimi: "Kimi" };

export function BrainMark({ brain, className }: { brain?: string; className?: string }) {
  const mark = brainMark(brain);
  const box = cx("size-3.5 shrink-0", className);
  const label = NAMES[mark] ?? brain;
  if (mark === "claude")
    return (
      <svg viewBox="0 0 16 16" className={box} role="img" aria-label={label}>
        <title>{label}</title>
        <g stroke="#D97757" strokeWidth="1.9" strokeLinecap="round">
          {[0, 45, 90, 135].map((a) => (
            <line key={a} x1="8" y1="1.6" x2="8" y2="14.4" transform={`rotate(${a} 8 8)`} />
          ))}
        </g>
      </svg>
    );
  if (mark === "codex")
    return (
      <svg viewBox="0 0 16 16" className={box} role="img" aria-label={label}>
        <title>{label}</title>
        <rect x="0.5" y="0.5" width="15" height="15" rx="4" className="fill-fg" />
        <path d="M4.2 5.2 6.8 8l-2.6 2.8M8.6 10.9h3.2" fill="none" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="stroke-bg" />
      </svg>
    );
  if (mark === "kimi")
    return (
      <svg viewBox="0 0 16 16" className={box} role="img" aria-label={label}>
        <title>{label}</title>
        <rect x="0.5" y="0.5" width="15" height="15" rx="4" className="fill-fg" />
        <path d="M5.3 4v8M10.8 4 5.6 8.3M7.4 6.9l3.6 5.1" fill="none" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className="stroke-bg" />
        <circle cx="12.4" cy="4.1" r="1.2" fill="#3B82F6" />
      </svg>
    );
  return <Cpu className={cx(box, "text-muted")} aria-label={label} />;
}
