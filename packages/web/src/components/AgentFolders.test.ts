import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AgentFolder, Computer } from "@piomio/shared";
import { AgentFoldersView, folderRequest } from "./AgentFolders";

vi.mock("../state/app", () => ({ session: {}, agents: {} }));
vi.mock("../lib/api", () => ({ api: {}, errorText: String }));
vi.mock("../state/toast", () => ({ toast: () => {} }));

const computers: Computer[] = [
  { id: "mac", name: "Mac", online: true },
  { id: "mach_1", name: "vps", online: true, aliases: ["mach_old"] },
];
const render = (folders: AgentFolder[], more: Partial<Parameters<typeof AgentFoldersView>[0]> = {}) =>
  renderToStaticMarkup(createElement(AgentFoldersView, { folders, computers, hubName: "Mac", onAdd: async () => {}, onRemove: () => {}, ...more }));
/** The markup of one list: from its heading to the next list's, or the end. */
const list = (html: string, heading: string, next?: string) => html.slice(html.indexOf(heading), next ? html.indexOf(next) : undefined);

describe("an agent's folders", () => {
  it("are two lists: what it only reads, and what it reads and writes (a folder from before there were two is written)", () => {
    const html = render([
      { name: "Notes", path: "/Users/me/Documents/Notes", access: "read" },
      { name: "Site", path: "/Users/me/code/site" },
      { name: "Thesis", path: "D:/Thesis", machine: "mach_old", access: "write" },
    ]);
    const reads = list(html, "Reads", "Reads and writes");
    const writes = list(html, "Reads and writes");
    expect(reads).toContain("/Users/me/Documents/Notes");
    expect(reads).not.toContain("/Users/me/code/site");
    expect(writes).toContain("/Users/me/code/site");
    expect(writes).toContain("D:/Thesis");
    expect(writes).not.toContain("/Users/me/Documents/Notes");
    // A folder on another computer says which, by the computer's name; one on the hub's own does not.
    expect(writes).toContain("vps");
    expect(reads).not.toContain("Mac");
    // Each row can be taken off, and each list takes a new folder.
    expect(html.match(/aria-label="Remove [^"]+"/g)).toHaveLength(3);
    expect(html.match(/Add folder/g)).toHaveLength(2);
  });

  it("say so when a list is empty, and show a name only when it is not the folder's own", () => {
    const html = render([{ name: "The shop", path: "/Users/me/code/site" }, { name: "docs", path: "/Users/me/docs", access: "read" }]);
    expect(html).toContain("The shop");
    expect(html.match(/>docs</g)).toBeNull();
    expect(render([])).toContain("No folders yet");
    expect(render([]).match(/No folders yet/g)).toHaveLength(2);
  });

  it("send the folder for the list it was added to, and name a computer only when it is not the hub's own", () => {
    expect(folderRequest("  ~/code/site ", "write", "mac", computers, "Mac")).toEqual({ path: "~/code/site", access: "write" });
    expect(folderRequest("~/Documents/Notes", "read", "", computers, "Mac")).toEqual({ path: "~/Documents/Notes", access: "read" });
    expect(folderRequest("D:/Thesis", "read", "mach_1", computers, "Mac")).toEqual({ path: "D:/Thesis", access: "read", machine: "mach_1" });
    expect(folderRequest("   ", "read", "", computers, "Mac")).toBeUndefined();
  });
});
