// The review page's pure helpers: moving between items, its keys, and what an evidence chip says.

import type { EvidenceRef, Review, ReviewItem } from "@piomio/shared";
import { t } from "../i18n";

/** The item after (1) or before (-1) `current`, stopping at the ends; the first one when none is current. */
export function nextItem(items: ReviewItem[], current: string | undefined, dir: 1 | -1): string | undefined {
  if (!items.length) return undefined;
  const i = items.findIndex((x) => x.id === current);
  if (i < 0) return items[0].id;
  return items[Math.min(items.length - 1, Math.max(0, i + dir))].id;
}

const typing = (target: EventTarget | null): boolean => {
  const el = target as { tagName?: string; isContentEditable?: boolean } | null;
  return !!el && (el.tagName === "TEXTAREA" || el.tagName === "INPUT" || el.tagName === "SELECT" || !!el.isContentEditable);
};

/** What a key does on the page: ↓/j, ↑/k, x (tick), c (comment), ⌘⏎ / Ctrl⏎ (send); letters in a text field are its own. */
export function reviewKey(e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "target">): "next" | "prev" | "tick" | "comment" | "send" | undefined {
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) return "send";
  if (typing(e.target) || e.metaKey || e.ctrlKey) return undefined;
  if (e.key === "ArrowDown" || e.key === "j") return "next";
  if (e.key === "ArrowUp" || e.key === "k") return "prev";
  if (e.key === "x") return "tick";
  if (e.key === "c") return "comment";
  return undefined;
}

const where = (...parts: Array<string | undefined>) => parts.filter(Boolean).join("/");
const host = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** An evidence chip: a lucide icon's name and its words. */
export function evidenceChip(e: EvidenceRef): { icon: string; label: string } {
  switch (e.kind) {
    case "diff":
      return { icon: "file-diff", label: [t("review.ev.diff"), where(e.repo, e.path)].filter(Boolean).join(" ") };
    case "commits":
      return { icon: "git-commit-horizontal", label: [t("review.ev.commits"), e.repo].filter(Boolean).join(" ") };
    case "run":
      return { icon: "play", label: t("review.ev.run", { node: e.nodeId }) };
    case "ci":
      return { icon: "circle-check", label: [t("review.ev.ci"), e.repo].filter(Boolean).join(" ") };
    case "pr":
      return { icon: "git-pull-request", label: [t("review.ev.pr"), e.repo].filter(Boolean).join(" ") };
    case "file":
      return { icon: "file-text", label: where(e.repo, e.path) };
    case "attachment":
      return { icon: "paperclip", label: e.id.split("/").at(-1) || t("review.ev.attachment") };
    case "link":
      return { icon: "link", label: e.label || host(e.url) };
    case "note":
      return { icon: "sticky-note", label: t("review.ev.note") };
  }
  return { icon: "file", label: "" };
}

/** How an answered review was answered and by whom ("Accepted by you"); nothing while it is open. */
export function answeredLine(r: Pick<Review, "status" | "by">, agentName: (id: string) => string = (id) => id): string | undefined {
  if (r.status === "open") return undefined;
  if (r.status === "replaced") return t("review.answered.replaced");
  if (r.status === "closed") return t("review.answered.closed");
  if (r.status === "superseded") return t("review.answered.superseded");
  const who = !r.by || r.by === "user" ? t("review.who.you") : r.by.startsWith("agent:") ? agentName(r.by.slice(6)) : r.by;
  return t(r.status === "accepted" ? "review.answered.accepted" : "review.answered.sent_back", { who });
}

/**
 * What the comment box saves: what was typed in it (null clears the comment), or nothing when it was not edited here or
 * says what the hub has already. An untouched box never writes, so a comment saved on another device stays.
 */
export function commentToSave(value: string, edited: boolean, stored: string | undefined): string | null | undefined {
  if (!edited) return undefined;
  const text = value.trim();
  if (text === (stored ?? "").trim()) return undefined;
  return text || null;
}

/**
 * Marks still on their way to the hub. Leaving the comment box starts its save before a button's click runs: Accept and
 * Send back wait for every save already started, so a comment typed just before them goes with the answer.
 */
export function pendingSaves(): { track<T>(p: Promise<T>): Promise<T>; settled(): Promise<void> } {
  const inFlight = new Set<Promise<unknown>>();
  return {
    track(p) {
      inFlight.add(p);
      const done = () => inFlight.delete(p);
      p.then(done, done);
      return p;
    },
    async settled() {
      await Promise.allSettled([...inFlight]);
    },
  };
}
