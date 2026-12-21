// The cup on a machine's row (and, lit, in the side column's bottom row for the hub's own computer): keeps that
// computer from sleeping, like Amphetamine. A click opens a short menu (until turned off, or for a while; off when it
// is on); while on, the cup is lit and shows the time left. The same as hub_keep_awake in the chat.

import { useEffect, useState, type MouseEvent } from "react";
import { Coffee } from "lucide-react";
import type { MachineActivity } from "@piomio/shared";
import { ContextMenu, type MenuItem } from "./ContextMenu";
import type { MenuAnchor } from "../lib/menu";
import { api, errorText } from "../lib/api";
import { toast } from "../state/toast";
import { t } from "../i18n";
import { cx } from "./ui";

/** What the menu offers, in minutes; none: until turned off. */
const CHOICES: Array<number | undefined> = [undefined, 30, 60, 120, 240, 480];

/** Time left as h:mm (0:42, 3:05). */
export function awakeLeft(until: number, now: number): string {
  const min = Math.max(0, Math.ceil((until - now) / 60_000));
  return `${Math.floor(min / 60)}:${String(min % 60).padStart(2, "0")}`;
}

function choiceLabel(m: number | undefined): string {
  if (m === undefined) return t("awake.untilOff");
  return m < 60 ? t("awake.minutes", { n: m }) : t("awake.hours", { n: m / 60 });
}

/** Re-renders every half minute while it counts down. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, [on]);
  return now;
}

/** `compact`: the cup alone, the time left in its hint (the side column's bottom row, where every button is one icon). */
export function AwakeButton({ machine, className, compact }: { machine: Pick<MachineActivity, "id" | "name" | "awake" | "canAwake">; className?: string; compact?: boolean }) {
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  const awake = machine.awake;
  const now = useNow(!!awake?.until);
  if (!machine.canAwake && !awake) return null;

  const set = (body: { minutes?: number; off?: true }) => {
    api.post(`/api/machines/${encodeURIComponent(machine.id)}/awake`, body).catch((e: unknown) => toast(errorText(e), "error"));
  };
  const items: MenuItem[] = [
    ...(awake
      ? [
          {
            id: "off",
            label: t("awake.off"),
            onSelect: () => set({ off: true }),
          },
        ]
      : []),
    ...CHOICES.map((m, i) => ({
      id: String(m ?? "on"),
      label: choiceLabel(m),
      divider: !!awake && i === 0,
      onSelect: () => set(m === undefined ? {} : { minutes: m }),
    })),
  ];
  const title = !awake
    ? t("awake.keep", { name: machine.name })
    : awake.until
      ? t("awake.onUntil", {
          name: machine.name,
          time: new Date(awake.until).toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          }),
        })
      : t("awake.onForever", { name: machine.name });
  const open = (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    setAnchor({
      box: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
    });
  };
  return (
    <>
      <button
        type="button"
        onClick={open}
        title={title}
        aria-label={title}
        aria-pressed={!!awake}
        aria-haspopup="menu"
        className={cx(
          "press flex shrink-0 items-center gap-1 rounded-lg px-1 py-0.5 text-[11px] tabular-nums transition-colors",
          awake ? "text-accent-text" : "text-muted/70 hover:text-fg",
          className,
        )}
      >
        <Coffee className="size-3.5" strokeWidth={awake ? 2.25 : 1.75} />
        {awake && !compact && <span>{awake.until ? awakeLeft(awake.until, now) : "∞"}</span>}
      </button>
      {anchor && <ContextMenu anchor={anchor} items={items} label={title} onClose={() => setAnchor(null)} />}
    </>
  );
}
