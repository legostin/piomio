// Two chats side by side in one window: which pages may stand beside the main one.

/** Two pages need this much room. */
export const BESIDE_MIN = "(min-width: 1100px)";

/**
 * A chat, a task, a project's task or a channel: pages that are a conversation or a piece of work. Not the bare
 * projects list, not a panel section's address, not a plugin's page.
 */
export function besideAllowed(path: string): boolean {
  const p = path.split(/[?#]/)[0];
  return /^\/(?:$|agent\/[^/]+$|chat\/[^/]+$|tasks\/[^/]+$|channels\/[^/]+$|projects\/[^/]+(?:\/[^/]+){0,3}$)/.test(p);
}

/** What the key (and the palette's row) does: closes the second page when one is open, else puts `loc` there. */
export function besideToggle(loc: string, open: string | undefined): { open: string } | { close: true } | undefined {
  if (open !== undefined) return { close: true };
  return besideAllowed(loc) ? { open: loc.split(/[?#]/)[0] } : undefined;
}
