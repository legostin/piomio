// The card over a link the pointer rests on: the site's icon and name, the page's title, description and picture
// (GET /api/link-preview). Where the hub held the address (it could carry data from the chat to its site), the card
// names the site and the full address, and Show lets it out. Only where there is a pointer that hovers.

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Globe } from "lucide-react";
import type { LinkPreview } from "@piomio/shared";
import { api } from "../lib/api";
import { openOutside } from "../lib/native";
import { t } from "../i18n";

const OPEN_DELAY_MS = 450;
const CLOSE_DELAY_MS = 180;
const WIDTH = 320;
const GAP = 6;

const cards = new Map<string, Promise<LinkPreview>>();

/** A link's card, asked of the hub once per page load (again after Show). */
function cardOf(url: string): Promise<LinkPreview> {
  let p = cards.get(url);
  if (!p) {
    p = api.get<LinkPreview>(`/api/link-preview?url=${encodeURIComponent(url)}`).catch(() => {
      cards.delete(url);
      return { url, host: hostOf(url) };
    });
    cards.set(url, p);
  }
  return p;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** An http(s) address a card can be drawn for. */
export function previewable(href: string | undefined): href is string {
  return !!href && /^https?:\/\/[^/\s]/i.test(href) && href.length <= 2048;
}

const canHover = () => typeof window !== "undefined" && !!window.matchMedia?.("(hover: hover) and (pointer: fine)").matches;

const proxied = (src: string) => `/api/media?url=${encodeURIComponent(src)}`;

/** A link with its card. */
export function PreviewLink({ href, children }: { href: string; children: ReactNode }) {
  const anchor = useRef<HTMLAnchorElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [open, setOpen] = useState(false);
  useEffect(() => () => clearTimeout(timer.current), []);
  const later = (next: boolean, ms: number) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(next), ms);
  };
  const enter = () => canHover() && later(true, OPEN_DELAY_MS);
  const leave = () => later(false, CLOSE_DELAY_MS);
  return (
    <>
      <a
        ref={anchor}
        href={href}
        target="_blank"
        rel="noopener noreferrer nofollow"
        onClick={(e) => {
          setOpen(false);
          openOutside(e, href);
        }}
        onMouseEnter={enter}
        onMouseLeave={leave}
        onFocus={enter}
        onBlur={leave}
      >
        {children}
      </a>
      {open && anchor.current && (
        <LinkCard url={href} anchor={anchor.current} onEnter={() => clearTimeout(timer.current)} onLeave={leave} onClose={() => setOpen(false)} />
      )}
    </>
  );
}

function LinkCard({ url, anchor, onEnter, onLeave, onClose }: { url: string; anchor: HTMLElement; onEnter: () => void; onLeave: () => void; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [card, setCard] = useState<LinkPreview>();
  const [pos, setPos] = useState<{ left: number; top: number }>();
  const [imageGone, setImageGone] = useState(false);
  const [iconGone, setIconGone] = useState(false);
  useEffect(() => {
    let live = true;
    void cardOf(url).then((c) => live && setCard(c));
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onClose, true);
    return () => {
      live = false;
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onClose, true);
    };
  }, [url]);
  // Under the link, or over it when there is no room below; inside the window.
  useLayoutEffect(() => {
    const r = anchor.getBoundingClientRect();
    const h = box.current?.offsetHeight ?? 0;
    const left = Math.max(8, Math.min(r.left, window.innerWidth - WIDTH - 8));
    const below = r.bottom + GAP;
    const top = below + h > window.innerHeight - 8 && r.top - GAP - h > 8 ? r.top - GAP - h : below;
    setPos({ left, top });
  }, [anchor, card, imageGone]);
  const show = async () => {
    try {
      await api.post("/api/media/show", { url });
      cards.delete(url);
      setCard(await cardOf(url));
    } catch {
      // The hub did not take it: the card stays as it is.
    }
  };
  const host = card?.host ?? hostOf(url);
  const image = card?.image && !imageGone ? card.image : undefined;
  return createPortal(
    <div
      ref={box}
      role="tooltip"
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999, width: WIDTH }}
      className="animate-fade fixed z-50 overflow-hidden rounded-2xl border border-hairline bg-surface text-left text-[13px] shadow-pop"
    >
      <a href={url} target="_blank" rel="noopener noreferrer nofollow" onClick={(e) => openOutside(e, url)} className="block text-fg no-underline hover:no-underline">
        {image && (
          <img src={proxied(image)} alt="" onError={() => setImageGone(true)} className="block aspect-[1.91/1] w-full border-b border-hairline bg-surface-2 object-cover" />
        )}
        <div className="flex flex-col gap-1 px-3.5 py-3">
          <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted">
            {card?.icon && !iconGone ? (
              <img src={proxied(card.icon)} alt="" onError={() => setIconGone(true)} className="size-4 shrink-0 rounded-sm" />
            ) : (
              <Globe className="size-3.5 shrink-0" />
            )}
            <span className="min-w-0 truncate">{card?.site ?? host}</span>
          </div>
          {card?.title && <div className="line-clamp-2 font-medium leading-snug">{card.title}</div>}
          {card?.description && <div className="line-clamp-3 leading-snug text-muted">{card.description}</div>}
          {(!card?.title || card.held) && <div className="truncate text-xs text-muted">{url}</div>}
        </div>
      </a>
      {card?.held && (
        <div className="flex items-center justify-between gap-2 border-t border-hairline px-3.5 py-2 text-xs text-muted">
          <span className="min-w-0" title={t("link.preview.heldHint", { host })}>
            {t("link.preview.held")}
          </span>
          <button type="button" onClick={() => void show()} className="shrink-0 font-medium text-accent-text hover:underline">
            {t("link.preview.show")}
          </button>
        </div>
      )}
    </div>,
    document.body,
  );
}
