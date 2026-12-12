// Presence, the part that only computes: whether somebody is at this page, and when the page says so to the hub. The
// hub sends no banner and no push for what comes into a chat the person is looking at, so the page must not claim it
// for an empty chair: a chat left open in a focused window stops counting after a few minutes without input.

/** No pointer, key, touch or scroll for this long: nobody is at the page, whatever its window says. */
export const PRESENCE_IDLE_MS = 3 * 60_000;
/** A standing claim is said again this often: the hub lets a page that went silent lapse (core attention.ts PRESENCE_TTL_MS). */
export const PRESENCE_BEAT_MS = 60_000;
/** How often the page looks whether its claim changed (it went idle) or is due again. */
export const PRESENCE_CHECK_MS = 15_000;

/** Somebody is at the page: it is visible, its window is in front, and it had input in the last PRESENCE_IDLE_MS. */
export function atThePage(s: { visible: boolean; focused: boolean; lastInput: number }, now: number): boolean {
  return s.visible && s.focused && now - s.lastInput < PRESENCE_IDLE_MS;
}

/**
 * The hub is told now: the claim changed since it was last told (`told`: undefined when nothing was said yet), or a
 * standing claim is due again. That nobody is there is said once.
 */
export function presenceDue(o: { claim: boolean; told: boolean | undefined; toldAt: number; now: number }): boolean {
  return o.claim !== o.told || (o.claim && o.now - o.toldAt >= PRESENCE_BEAT_MS);
}
