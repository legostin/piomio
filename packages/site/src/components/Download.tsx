// The download button: macOS by default (what the page is prerendered with), Windows once the browser says so. A phone
// can't run Piomio, so there the button sends the page's link on (the share sheet, or the clipboard) and the top bar
// points to GitHub. Each Mac architecture has its own app: Apple silicon unless the browser says the Mac is Intel (only
// Chromium tells), and the install section links the other one.

import { useEffect, useState } from "react";
import { data } from "../data";
import { useI18n } from "../i18n";
import { Apple, GitHub, Share, Windows } from "./icons";

export type Os = "mac" | "win" | "phone";

export function useOs(): Os {
  const [os, setOs] = useState<Os>("mac");
  useEffect(() => {
    const nav = navigator as Navigator & { userAgentData?: { platform?: string; mobile?: boolean } };
    const p = `${nav.userAgentData?.platform ?? ""} ${navigator.platform} ${navigator.userAgent}`;
    // An iPad asking for the desktop site says "Mac" but has a touch screen.
    if (nav.userAgentData?.mobile || /iphone|ipad|ipod|android/i.test(p) || (/mac/i.test(navigator.platform) && navigator.maxTouchPoints > 1)) setOs("phone");
    else if (/win/i.test(p)) setOs("win");
  }, []);
  return os;
}

/** Whether this Mac is an Intel one, when the browser says so (Chromium's client hints; Safari and Firefox don't). */
export function useIntelMac(): boolean {
  const [intel, setIntel] = useState(false);
  useEffect(() => {
    const nav = navigator as Navigator & { userAgentData?: { getHighEntropyValues?: (hints: string[]) => Promise<{ architecture?: string }> } };
    nav.userAgentData
      ?.getHighEntropyValues?.(["architecture"])
      .then((v) => setIntel(v.architecture === "x86"))
      .catch(() => {});
  }, []);
  return intel;
}

export function downloadHref(os: "mac" | "win", intel = false): string {
  return (os === "win" ? data.release.win : intel ? data.release.macIntel : data.release.mac) ?? data.release.page;
}

function ShareLink() {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const share = async () => {
    const url = location.href.split("#")[0];
    if (navigator.share) {
      try {
        await navigator.share({ title: document.title, url });
        return;
      } catch (e) {
        if ((e as Error).name === "AbortError") return;
      }
    }
    await navigator.clipboard?.writeText(url);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };
  return (
    <button type="button" onClick={() => void share()} className="candy inline-flex h-11 items-center gap-2.5 rounded-lg px-5 text-[15px] font-medium">
      <Share size={17} />
      {t(copied ? "hero.shared" : "hero.share")}
    </button>
  );
}

export function DownloadButton({ size = "lg" }: { size?: "sm" | "lg" }) {
  const { t } = useI18n();
  const os = useOs();
  const intel = useIntelMac();
  if (os === "phone")
    return size === "sm" ? (
      <a href={`https://github.com/${data.repo}`} data-ga="github" className="candy inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-[13.5px] font-medium">
        <GitHub size={15} />
        GitHub
      </a>
    ) : (
      <ShareLink />
    );
  const Icon = os === "mac" ? Apple : Windows;
  if (size === "sm")
    return (
      <a href={downloadHref(os, intel)} data-ga="download" className="candy inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-[13.5px] font-medium">
        <Icon size={15} />
        {t("nav.download")}
      </a>
    );
  return (
    <a href={downloadHref(os, intel)} data-ga="download" className="candy inline-flex h-11 items-center gap-2.5 rounded-lg px-5 text-[15px] font-medium">
      <Icon size={17} />
      {t(os === "mac" ? "hero.downloadMac" : "hero.downloadWin")}
    </a>
  );
}
