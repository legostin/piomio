import { describe, expect, it } from "vitest";
import { desktopApp, desktopInvoke, desktopTicketFrom, dragRegion, guardFileDrops, onAnotherComputer, pageLink, pairLink, soloWindow } from "./desktop";

describe("desktop app links", () => {
  it("reads a sign-in ticket from the address fragment", () => {
    const t = "A1_-".repeat(11);
    expect(desktopTicketFrom(`#desktop=${t}`)).toBe(t);
    expect(desktopTicketFrom("#desktop=short")).toBeUndefined();
    expect(desktopTicketFrom("#setup=abcdefgh")).toBeUndefined();
    expect(desktopTicketFrom("")).toBeUndefined();
  });

  it("builds the pairing link the app opens", () => {
    expect(pairLink("https://bot.example.com", "AB12CD34")).toBe("piomio://pair?hub=https%3A%2F%2Fbot.example.com&code=AB12CD34");
    expect(pairLink("http://localhost:41790", "x", "piomio-test")).toBe("piomio-test://pair?hub=http%3A%2F%2Flocalhost%3A41790&code=x");
  });

  it("gives a page the link that opens it: the app's own in the app, its address in a browser", () => {
    const app = { scheme: "piomio", test: false, overlayTitleBar: true, pio: false };
    expect(pageLink("/tasks/t_123", app, "http://127.0.0.1:41780")).toBe("piomio://open?path=%2Ftasks%2Ft_123");
    expect(pageLink("/chat/c_1", { ...app, scheme: "piomio-test", test: true }, "http://127.0.0.1:41790")).toBe("piomio-test://open?path=%2Fchat%2Fc_1");
    // An agent's id keeps its own escapes: the app reads the path back as the page has it.
    expect(pageLink("/agent/my%20agent", app, "http://127.0.0.1:41780")).toBe("piomio://open?path=%2Fagent%2Fmy%2520agent");
    expect(new URL(pageLink("/agent/my%20agent", app, "http://127.0.0.1:41780")).searchParams.get("path")).toBe("/agent/my%20agent");
    expect(pageLink("/tasks/t_123", undefined, "https://bot.example.com")).toBe("https://bot.example.com/tasks/t_123");
    expect(pageLink("/", undefined, "https://bot.example.com")).toBe("https://bot.example.com/");
    // The page alone: not the window it was in, nor a sign-in ticket.
    expect(pageLink("/chat/c_1?solo=1#desktop=abc", app, "http://127.0.0.1:41780")).toBe("piomio://open?path=%2Fchat%2Fc_1");
    expect(pageLink("/chat/c_1?solo=1", undefined, "https://bot.example.com")).toBe("https://bot.example.com/chat/c_1");
  });

  it("knows the app window it runs in", () => {
    expect(desktopApp({})).toBeUndefined();
    expect(desktopApp({ piomioDesktop: { scheme: "piomio", version: "0.2.25" } })?.version).toBe("0.2.25");
    expect(desktopApp({ piomioDesktop: { scheme: "piomio", version: 25 } })?.version).toBeUndefined();
    expect(desktopApp({ piomioDesktop: { scheme: "piomio", test: false } })).toEqual({ scheme: "piomio", test: false, overlayTitleBar: false, pio: false });
    expect(desktopApp({ piomioDesktop: { scheme: "piomio-test", test: true } })).toEqual({ scheme: "piomio-test", test: true, overlayTitleBar: false, pio: false });
    expect(desktopApp({ piomioDesktop: { scheme: "piomio", pio: true } })?.pio).toBe(true);
    expect(desktopApp({ piomioDesktop: { scheme: "piomio", overlayTitleBar: true } })?.overlayTitleBar).toBe(true);
    expect(desktopApp({ piomioDesktop: { scheme: "piomio", notifications: true } })?.notifications).toBe(true);
    // The window's key for handing banners over: a token, or nothing.
    expect(desktopApp({ piomioDesktop: { scheme: "piomio", banners: "k".repeat(43) } })?.banners).toBe("k".repeat(43));
    expect(desktopApp({ piomioDesktop: { scheme: "piomio", banners: "short" } })?.banners).toBeUndefined();
    expect(desktopApp({ piomioDesktop: { scheme: "piomio", banners: true } })?.banners).toBeUndefined();
    expect(desktopApp({ piomioDesktop: { scheme: "piomio", banners: `${"k".repeat(20)}&x=1` } })?.banners).toBeUndefined();
    expect(desktopApp({ piomioDesktop: { scheme: "piomio", notifications: "yes" } })?.notifications).toBeUndefined();
    expect(desktopApp({ piomioDesktop: { scheme: "javascript" } })).toBeUndefined();
  });

  it("marks where a window without a title bar is dragged from", () => {
    const mac = { scheme: "piomio", test: false, overlayTitleBar: true, pio: false };
    expect(dragRegion(false, mac)).toEqual({ "data-tauri-drag-region": "" });
    expect(dragRegion(true, mac)).toEqual({ "data-tauri-drag-region": "deep" });
    expect(dragRegion(true, { ...mac, overlayTitleBar: false })).toEqual({});
    expect(dragRegion(true, undefined)).toEqual({});
  });

  it("offers to connect the computer the web UI is open on, unless it is the hub's own or a phone", () => {
    const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) AppleWebKit/605.1.15";
    expect(onAnotherComputer("piomio.tail1234.ts.net", mac, {})).toBe(true);
    expect(onAnotherComputer("192.168.1.2", mac, {})).toBe(true);
    expect(onAnotherComputer("localhost", mac, {})).toBe(false);
    expect(onAnotherComputer("127.0.0.1", mac, {})).toBe(false);
    expect(onAnotherComputer("piomio.tail1234.ts.net", "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)", {})).toBe(false);
    expect(onAnotherComputer("piomio.tail1234.ts.net", mac, { piomioDesktop: { scheme: "piomio" } })).toBe(false);
  });
});

describe("the Pio window's commands", () => {
  it("go to the app's IPC, and fail outside its window", async () => {
    const calls: unknown[] = [];
    const w = { __TAURI_INTERNALS__: { invoke: async (cmd: string, args?: unknown) => (calls.push([cmd, args]), { ok: true }) } };
    await expect(desktopInvoke("pio_frontmost", undefined, w)).resolves.toEqual({ ok: true });
    await desktopInvoke("pio_frame", { expanded: true }, w);
    expect(calls).toEqual([["pio_frontmost", undefined], ["pio_frame", { expanded: true }]]);
    await expect(desktopInvoke("pio_frontmost", undefined, {})).rejects.toThrow(/Pio window/);
  });
});

describe("files dropped where nothing takes them", () => {
  // A drag event as the page hears it on its way up to the window; `taken`: a drop zone under it accepted it.
  const drag = (type: string, types: string[], taken = false) => {
    const e = Object.assign(new Event(type, { cancelable: true }), { dataTransfer: { types, dropEffect: "move" } });
    if (taken) e.preventDefault();
    return e;
  };

  it("are refused instead of opening in place of the hub", () => {
    const w = new EventTarget();
    guardFileDrops(w);
    const over = drag("dragover", ["Files"]);
    w.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(true);
    expect(over.dataTransfer.dropEffect).toBe("none");
    const drop = drag("drop", ["Files"]);
    w.dispatchEvent(drop);
    expect(drop.defaultPrevented).toBe(true);
  });

  it("leave the chat's drop zone and the board's cards be", () => {
    const w = new EventTarget();
    guardFileDrops(w);
    const chat = drag("dragover", ["Files"], true);
    chat.dataTransfer.dropEffect = "copy";
    w.dispatchEvent(chat);
    expect(chat.dataTransfer.dropEffect).toBe("copy");
    const card = drag("dragover", ["text/plain"]);
    w.dispatchEvent(card);
    expect(card.defaultPrevented).toBe(false);
    expect(card.dataTransfer.dropEffect).toBe("move");
  });
});

describe("a page in a window of its own", () => {
  const storage = () => {
    const kept = new Map<string, string>();
    return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) } as unknown as Storage;
  };

  it("the desktop app says so; the app's flags are read only when they are set", () => {
    expect(desktopApp({ piomioDesktop: { scheme: "piomio", solo: true, reauth: true } })).toMatchObject({ solo: true, reauth: true });
    expect(desktopApp({ piomioDesktop: { scheme: "piomio" } })).not.toHaveProperty("solo");
    expect(soloWindow({ location: { search: "" }, piomioDesktop: { scheme: "piomio", solo: true } } as never)).toBe(true);
  });

  it("a browser window opened with ?solo=1 stays alone as the page moves on", () => {
    const sessionStorage = storage();
    expect(soloWindow({ location: { search: "" }, sessionStorage })).toBe(false);
    expect(soloWindow({ location: { search: "?solo=1" }, sessionStorage })).toBe(true);
    expect(soloWindow({ location: { search: "" }, sessionStorage })).toBe(true);
  });
});
