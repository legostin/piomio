// Bodies in colour. A response is read-only; the request's body is a textarea whose own text is transparent over a
// coloured copy of it, both in one grid cell, so the copy sets the height and the field grows with what is written.

import { useMemo } from "react";
import { HIGHLIGHT_MAX, highlightJson, highlightPlain, isJson } from "./highlight.ts";

/** A body to read: JSON in colour, anything else as it came. */
export function Code({ text, contentType = "", className }: { text: string; contentType?: string; className: string }) {
  const html = useMemo(() => (text.length <= HIGHLIGHT_MAX && isJson(text, contentType) ? highlightJson(text, false) : null), [text, contentType]);
  return html === null ? <pre className={className}>{text}</pre> : <pre className={className} dangerouslySetInnerHTML={{ __html: html }} />;
}

/** The request's body as it is typed: JSON in colour, {{variables}} and vault references marked in any body. */
export function BodyEditor({ value, onChange, json, placeholder, label }: { value: string; onChange: (value: string) => void; json: boolean; placeholder: string; label: string }) {
  const big = value.length > HIGHLIGHT_MAX;
  const html = useMemo(() => (big ? "" : json ? highlightJson(value) : highlightPlain(value)), [value, json, big]);
  const field = (className: string) => (
    <textarea className={className} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={label} spellCheck={false} autoCapitalize="off" autoCorrect="off" />
  );
  if (big) return field("hc-input hc-body");
  return (
    <div className="hc-code-edit">
      {/* A last empty line has a height only with something after it. */}
      <pre className="hc-input hc-body hc-code-layer" aria-hidden="true" dangerouslySetInnerHTML={{ __html: `${html}\n ` }} />
      {field("hc-input hc-body hc-code-text")}
    </div>
  );
}
