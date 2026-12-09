import { describe, expect, it } from "vitest";
import { translator } from "@piomio/shared/i18n";
import en from "../i18n/en";
import ru from "../i18n/ru";
import { loginPrivacy } from "./secret-login";

describe("a login's card", () => {
  it("names the site a site's login is kept for", () => {
    expect(loginPrivacy({ domain: "x.com", username: "lena" })).toEqual({ key: "secret.login.privacy", params: { domain: "x.com" } });
  });

  it("names the app an app's login is kept for: its name, or its id when no name came", () => {
    expect(loginPrivacy({ app: { id: "com.spotify.client", name: "Spotify" } })).toEqual({ key: "secret.login.privacyApp", params: { app: "Spotify" } });
    expect(loginPrivacy({ app: { id: "com.spotify.client", name: " " } }).params).toEqual({ app: "com.spotify.client" });
  });

  it("says so in both languages, with the app's name where the site's stands", () => {
    const said = (["en", "ru"] as const).map((locale) => {
      const t = translator({ en, ru }, locale);
      const { key, params } = loginPrivacy({ app: { id: "com.spotify.client", name: "Spotify" } });
      expect(t(key, params)).toContain("Spotify");
      expect(t(key, params)).not.toContain("{");
      const site = loginPrivacy({ domain: "x.com" });
      expect(t(site.key, site.params)).toContain("x.com");
      expect(t(site.key, site.params)).not.toContain("Spotify");
      return t(key, params);
    });
    expect(said[0]).toMatch(/for Spotify only/);
    expect(said[1]).not.toBe(said[0]);
  });
});
