// The desktop app's banners from the page (lib/banners.ts has the why and the parts that only compute): in the app's
// hub window the page hands the app what starts waiting, takes it back when it goes and says how much waits, unless
// the app's own hub does that already. The hub's plain banners (an agent's message, a notification) are handed over
// as the hub says them. What the person answers on a banner comes back here and is answered with the page's own
// session. An answer that is not taken, from any banner, is said on the page, and the window comes forward on the item.

import { t } from "../i18n";
import { answerPlan, atItem, bannerEvent, bannerLinks, handsOver, keptNonce, nextHandOver, plainHandOver, SEEN_MAX, type Handed } from "../lib/banners";
import { desktopApp } from "../lib/desktop";
import { agents, hubEvents, session } from "./app";
import { answerApproval, answerReply, attention, chooseOption, refreshAttention } from "./attention";
import { toast } from "./toast";

const SEEN = "ob.banner.seen";
/** A link to the app is a navigation the app refuses: the next one waits until this one is surely decided. */
const LINK_GAP_MS = 200;

/** Where the page's mark is kept: for this hub's address, across restarts of the app. */
function keptStore(): Storage | undefined {
  try {
    return localStorage;
  } catch {
    return undefined;
  }
}

/** The plain banners handed over in this window, across a reload of its page: none is shown twice. */
function readSeen(): readonly string[] {
  try {
    const kept: unknown = JSON.parse(sessionStorage.getItem(SEEN) ?? "[]");
    return Array.isArray(kept) ? kept.filter((id): id is string => typeof id === "string").slice(-SEEN_MAX) : [];
  } catch {
    return [];
  }
}

function keepSeen(seen: readonly string[]): void {
  try {
    sessionStorage.setItem(SEEN, JSON.stringify(seen));
  } catch {
    /* no storage: remembered until the page reloads */
  }
}

/** Follow what waits and what the app says, in the app's hub window. Returns the stop. */
export function watchBanners(navigate: (path: string) => void): () => void {
  const app = desktopApp();
  if (!app || app.solo || app.pio) return () => {};
  const nonce = keptNonce(keptStore());
  let handed: Handed = { shown: new Set() };
  /** The app's own hub shows the banners: nothing is handed over until the app says otherwise. */
  let quiet = false;
  const links: string[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pump = () => {
    if (timer || !links.length) return;
    location.href = links.shift()!;
    timer = setTimeout(() => {
      timer = undefined;
      pump();
    }, LINK_GAP_MS);
  };
  const tell = (link: string) => {
    links.push(link);
    pump();
  };

  const look = () => {
    if (!handsOver(app)) return;
    const list = attention.get();
    // Signed out after a list: its banners go with it.
    if (!list && !handed.known) return;
    const next = nextHandOver(handed, list ?? [], {
      agentName: (id) => agents.get()?.find((a) => a.id === id)?.name ?? id,
      looking: (item) => document.visibilityState === "visible" && document.hasFocus() && atItem(item, location.pathname, session.get()?.defaultAgent),
    });
    handed = list ? next.now : { shown: new Set() };
    if (quiet) {
      // Nothing was handed over: nothing is up, and the count is the hub's.
      handed = { ...handed, shown: new Set(), count: undefined };
      return;
    }
    if (next.send) for (const link of bannerLinks(app, nonce, next.send)) tell(link);
  };

  /** The hub's word about a plain banner: handed on, unless the app's own hub shows it or the person is here. */
  let seen = readSeen();
  const plain = (e: { type: "banner.show"; data: unknown } | { type: "banner.clear"; data: unknown }) => {
    if (quiet || !handsOver(app)) return;
    const next = plainHandOver(seen, e, { looking: document.visibilityState === "visible" && document.hasFocus() });
    if (next.seen !== seen) keepSeen((seen = next.seen));
    // The count goes with every link: the one the app has, as the list last gave it.
    if (next.send) for (const link of bannerLinks(app, nonce, { ...next.send, count: handed.count ?? attention.get()?.length ?? 0 })) tell(link);
  };

  /** The window comes forward on the item: the person answers it there. */
  const bringForward = (path?: string) => {
    if (path) navigate(path);
    tell(`${app.scheme}://open`);
  };

  const hear = async (detail: unknown) => {
    const e = bannerEvent(detail);
    if (!e) return;
    if (e.type === "feed") {
      quiet = e.from === "hub";
      handed = { ...handed, shown: new Set(), count: undefined };
      look();
      return;
    }
    if (e.type === "failed") {
      toast(e.message ? t("banner.failed", { error: e.message }) : t("banner.unsent"), "error");
      void refreshAttention();
      return;
    }
    if (!attention.get()) await refreshAttention();
    const plan = answerPlan(e, attention.get() ?? [], nonce);
    if ("refuse" in plan) {
      toast(t(plan.refuse === "gone" ? "banner.gone" : "banner.unsent"), "error");
      bringForward(plan.path);
      return;
    }
    // A failed answer says why itself (state/attention.ts) and the item is on the list again.
    const ok = await (plan.do === "approval" ? answerApproval(plan.item, plan.decision) : plan.do === "choose" ? chooseOption(plan.item, plan.option) : answerReply(plan.item, plan.text));
    if (!ok) bringForward(plan.item.path);
  };

  const w = window as { piomioBanner?: (detail: unknown) => void };
  const handler = (detail: unknown) => void hear(detail);
  w.piomioBanner = handler;
  look();
  const off = attention.subscribe(look);
  const offPlain = hubEvents.on((e) => {
    if (e.type === "banner.show" || e.type === "banner.clear") plain(e);
  });
  return () => {
    off();
    offPlain();
    clearTimeout(timer);
    if (w.piomioBanner === handler) delete w.piomioBanner;
  };
}
