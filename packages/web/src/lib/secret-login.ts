// A login the assistant asked for on a card (hub_secret_request): whose it is. A site's is typed by the browser on that
// site only; an app's (a Mac app, its bundle id and name from that Mac) by computer use in that app only.

import type { SecretRequest } from "@piomio/shared";
import type { MessageKey } from "../i18n";

type Login = NonNullable<SecretRequest["login"]>;

/** The line under the login's fields that says where it is kept for and who types it: the catalog key and its values. */
export function loginPrivacy(login: Login): { key: MessageKey; params: Record<string, string> } {
  // The app's name as its Mac gave it; its id when the name did not come.
  if (login.app) return { key: "secret.login.privacyApp", params: { app: login.app.name.trim() || login.app.id } };
  return { key: "secret.login.privacy", params: { domain: login.domain ?? "" } };
}
