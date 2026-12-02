// A command to copy: the code on the code block (the app's --code-bg) with a Copy button (the install section and the server guide).

import { useState } from "react";
import { useI18n } from "../i18n";
import { Check, Copy } from "./icons";

export function CopyBlock({ code }: { code: string }) {
  const { t } = useI18n();
  const [done, setDone] = useState(false);
  return (
    <div className="relative">
      {/* Long commands wrap rather than scroll under the button (above the code on a phone); copying takes the code as it is. */}
      <pre className="rounded-lg bg-code-bg pt-12 pr-4 pb-3.5 pl-4 font-mono text-[13px] leading-relaxed whitespace-pre-wrap text-code-fg edge [overflow-wrap:anywhere] sm:pt-3.5 sm:pr-28">{code}</pre>
      <button
        type="button"
        onClick={() => {
          void navigator.clipboard?.writeText(code).then(() => {
            setDone(true);
            setTimeout(() => setDone(false), 1600);
          });
        }}
        className="absolute top-2 right-2 inline-flex items-center gap-1.5 rounded-md bg-surface px-2.5 py-1.5 text-[12px] font-medium text-fg-2 edge transition-colors hover:text-fg"
      >
        {done ? <Check size={13} /> : <Copy size={13} />}
        {done ? t("install.copied") : t("install.copy")}
      </button>
    </div>
  );
}
