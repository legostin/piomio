// The desktop app (packages/desktop) opens its window at `/#desktop=<ticket>`, a one-time sign-in ticket (see
// packages/core/src/desktop-login.ts), and connects its computer to a hub from an `piomio://pair` link. Its hub window
// announces itself as `window.piomioDesktop` and runs links of its scheme itself: `<scheme>://reset`, `<scheme>://quit`.
// `<scheme>://open?path=…` is a link to a page that works from other apps too (pageLink).

export interface DesktopApp {
  /** "piomio", or "piomio-test" in the test build. */
  scheme: string;
  /** Native app version, supplied by new desktop shells (independent of the serving hub). */
  version?: string;
  test: boolean;
  /** macOS: the window has no title bar; its buttons sit over the page's top-left corner. */
  overlayTitleBar: boolean;
  /** The app's Pio window (the always-on companion floating over every app): it shows only bare plugin routes. */
  pio: boolean;
  /** A conversation's own window: it shows that page alone, without the sidebar. */
  solo?: boolean;
  /** `<scheme>://reauth` signs this window in again (the app runs the hub): no password form when the session ran out. */
  reauth?: boolean;
  /** The app shows this hub's banners and answers `<scheme>://notifications` with what the system says about them
   * (state/attention-notify.ts). */
  notifications?: boolean;
  /** The window's key in a new enough app: with it the page hands the app what waits for the person, for banners and
   * the Dock badge, where no hub of the app's shows them (lib/banners.ts). */
  banners?: string;
}

/** The desktop app whose window shows this page, if any. */
export function desktopApp(w: unknown = globalThis): DesktopApp | undefined {
  const d = (w as { piomioDesktop?: Partial<DesktopApp> }).piomioDesktop;
  return d && typeof d.scheme === "string" && /^piomio(-test)?$/.test(d.scheme)
    ? { scheme: d.scheme, test: d.test === true, overlayTitleBar: d.overlayTitleBar === true, pio: d.pio === true, ...(d.solo === true ? { solo: true } : {}), ...(d.reauth === true ? { reauth: true } : {}), ...(d.notifications === true ? { notifications: true } : {}), ...(typeof d.banners === "string" && /^[\w-]{16,128}$/.test(d.banners) ? { banners: d.banners } : {}), ...(typeof d.version === "string" && d.version ? { version: d.version } : {}) }
    : undefined;
}

/**
 * A page shown alone, without the sidebar (the `solo:` variant, `<html class="owl-solo">`): a conversation's own window
 * of the desktop app, or a browser window opened with `?solo=1` (kept for the window's life: the page moves on to
 * other addresses without it).
 */
export function soloWindow(w: { location: { search: string }; sessionStorage?: Storage } = globalThis as never, app = desktopApp(w)): boolean {
  if (app?.solo) return true;
  try {
    if (new URLSearchParams(w.location.search).get("solo") === "1") w.sessionStorage?.setItem("ob.solo", "1");
    return w.sessionStorage?.getItem("ob.solo") === "1";
  } catch {
    return false;
  }
}

/**
 * Opens `path` (a chat, a task) in a window of its own, beside this one: the desktop app makes it (or brings the one
 * that already shows that page forward); a browser opens a small window without the sidebar.
 */
export function openOwnWindow(path: string, app = desktopApp()): void {
  const clean = path.split(/[?#]/)[0];
  if (app) location.href = `${app.scheme}://window?path=${encodeURIComponent(clean)}`;
  else window.open(`${clean}?solo=1`, "_blank", "popup=yes,width=560,height=780");
}

/**
 * The link to `path` (a chat, a task) for the clipboard. In the desktop app it is the app's own `<scheme>://open?path=…`,
 * which brings its window forward on that page from anywhere on this computer (its hub's address is the computer's
 * alone, and a browser there would ask for the password); in a browser it is the page's address.
 */
export function pageLink(path: string, app = desktopApp(), origin = location.origin): string {
  const clean = path.split(/[?#]/)[0];
  return app ? `${app.scheme}://open?path=${encodeURIComponent(clean)}` : `${origin}${clean}`;
}

/** The session ran out in the desktop app's own window: asks the app to sign the page in again. At most once a minute
 * (the app may be unable to: the sign-in form then stays). True when asked. */
export function desktopReauth(app = desktopApp(), now = Date.now()): boolean {
  if (!app?.reauth) return false;
  try {
    const last = Number(sessionStorage.getItem("ob.reauth") ?? 0);
    if (now - last < 60_000) return false;
    sessionStorage.setItem("ob.reauth", String(now));
  } catch {
    return false;
  }
  location.href = `${app.scheme}://reauth`;
  return true;
}

/** In a window without a title bar: `<html class="owl-titlebar">` (the `titlebar:` variant) while the window's buttons
 * show, that is, not in full screen. */
export function applyDesktopDocument(app = desktopApp()): void {
  if (soloWindow()) document.documentElement.classList.add("owl-solo");
  if (!app?.overlayTitleBar) return;
  const update = () => document.documentElement.classList.toggle("owl-titlebar", outerWidth < screen.width || outerHeight < screen.height);
  update();
  addEventListener("resize", update);
}

/** A file dropped where nothing takes it (the sidebar, the kanban board) is ignored. Otherwise the browser opens it in
 * place of the hub, and the desktop app's window in the app it belongs to. Where a page takes files (the chat), it
 * accepts the drag first and this leaves it be. */
export function guardFileDrops(target: EventTarget = globalThis): void {
  const files = (e: Event) => [...((e as DragEvent).dataTransfer?.types ?? [])].includes("Files");
  target.addEventListener("dragover", (e) => {
    if (e.defaultPrevented || !files(e)) return;
    e.preventDefault();
    (e as DragEvent).dataTransfer!.dropEffect = "none";
  });
  target.addEventListener("drop", (e) => {
    if (!e.defaultPrevented && files(e)) e.preventDefault();
  });
}

/** Where the window is dragged from when it has no title bar: the element itself, or ("deep") all of it but its
 * buttons, links and fields. */
export function dragRegion(deep = false, app = desktopApp()): { "data-tauri-drag-region"?: string } {
  return app?.overlayTitleBar ? { "data-tauri-drag-region": deep ? "deep" : "" } : {};
}

/** The sign-in ticket in an address fragment, if any. */
export function desktopTicketFrom(hash: string): string | undefined {
  return /^#desktop=([\w-]{32,128})$/.exec(hash)?.[1];
}

/** The link that makes the desktop app connect its computer to this hub as a machine. */
export function pairLink(hubUrl: string, code: string, scheme = desktopApp()?.scheme ?? "piomio"): string {
  return `${scheme}://pair?${new URLSearchParams({ hub: hubUrl, code })}`;
}

/** The web UI is open on a computer other than the hub's (not its own window, not a phone): that computer's desktop
 * app can be connected right here. */
export function onAnotherComputer(hostname: string, userAgent: string, w: unknown = globalThis): boolean {
  if (desktopApp(w)) return false;
  if (/iPhone|iPad|iPod|Android/i.test(userAgent)) return false;
  return !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(hostname);
}

/** Asks the desktop app to show its Pio window (the companion over every app) or to put it away. */
export function desktopPio(app: DesktopApp, show: boolean): void {
  location.href = `${app.scheme}://pio?show=${show ? 1 : 0}`;
}

/**
 * A command of the desktop app, from its Pio window only (the app grants them to that window and the hub's origin):
 * rejects elsewhere.
 */
export function desktopInvoke<T = unknown>(cmd: string, args?: Record<string, unknown>, w: unknown = globalThis): Promise<T> {
  const ipc = (w as { __TAURI_INTERNALS__?: { invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<T> } }).__TAURI_INTERNALS__;
  if (!ipc?.invoke) return Promise.reject(new Error("not in the desktop app's Pio window"));
  return ipc.invoke(cmd, args);
}

/** Asks the desktop app around this page to quit, or to reset (it confirms that in its own window first). */
export function desktopAction(app: DesktopApp, what: "reset" | "quit"): void {
  // The window's key says the link comes from the app's own page, not from a page an agent made inside it.
  location.href = `${app.scheme}://${what}${app.banners ? `?key=${encodeURIComponent(app.banners)}` : ""}`;
}
