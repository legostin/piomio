// A yes on an approval card. In a browser and in the desktop app it is one request to the hub. Inside the iPhone app
// the person may have turned "Ask Face ID for approvals" on: the app says so (a `piomio-native` event, on every page
// ready and when the switch changes), and from then on the yes goes to the app, which asks Face ID and signs it with
// the phone's key, as its own lists do. A no is always one request (the cards post it themselves).

import type { NativeBridge } from "@piomio/ui";
import { api } from "./api";
import { native } from "./native";

export interface Approvals {
  /**
   * Yes: once, or `remember` (allow such things from now on); `readWeb`: and let the card's task read any site.
   * False when the person backed out of Face ID: nothing was answered.
   */
  approve(approvalId: string, remember?: boolean, readWeb?: boolean): Promise<boolean>;
}

export function createApprovals(
  bridge: NativeBridge | undefined,
  post: (approvalId: string, remember: boolean, readWeb: boolean) => Promise<unknown>,
  /** After the app's signed yes: the task's grant, which the app's request does not carry. */
  grantReadWeb: (approvalId: string) => Promise<unknown> = async () => {},
): Approvals {
  let viaApp = false;
  bridge?.onEvent((ev) => {
    if (ev.type === "approvals") viaApp = ev.faceID === true;
  });
  return {
    async approve(approvalId, remember = false, readWeb = false) {
      if (!bridge || !viaApp) {
        await post(approvalId, remember, readWeb);
        return true;
      }
      const ok = (await bridge.approve(approvalId, remember)).ok === true;
      if (ok && readWeb) await grantReadWeb(approvalId);
      return ok;
    },
  };
}

/** This page's approvals. */
export const approvals: Approvals = createApprovals(
  native,
  (id, remember, readWeb) => api.post(`/api/approvals/${encodeURIComponent(id)}`, { decision: "approve", remember, ...(readWeb ? { readWeb } : {}) }),
  (id) => api.post(`/api/approvals/${encodeURIComponent(id)}/read-web`, {}),
);
