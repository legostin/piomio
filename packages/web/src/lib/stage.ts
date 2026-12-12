// The stage is what the window shows beside the sidebar: a chat, a task, a project, a channel. The settings panel
// opens over it, and a panel section's own address ("/tasks", "/skills") is only a way to open that section: the stage
// stays where the person was. This remembers where that is. The second page of a split window is a stage of its own.

import { createContext } from "react";

export interface Stage {
  /** The page the stage shows now (not a panel section's address). */
  remember(path: string): void;
  /** Where the stage goes when a panel section's address is opened: back where it was, the start page on a cold start. */
  path(search?: string): string;
}

export function createStage(start = "/"): Stage {
  let last: string | undefined;
  return {
    remember: (path) => void (last = path),
    path: (search = "") => {
      const path = last ?? start;
      return search ? `${path}?${search}` : path;
    },
  };
}

/** The stage of the routes below: the window's own by default. */
export const StageContext = createContext<Stage>(createStage());
