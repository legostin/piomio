// The request's {{names}}: a value for this send, and the default and the description saved with the request (what an
// agent reads before it calls the request by name with only these values).

import type { Environment, Param } from "../../server/types.ts";
import { t } from "./shared.tsx";

const clip = (s: string): string => (s.length > 60 ? `${s.slice(0, 60)}…` : s);

export function VariablesEditor({
  names,
  params,
  values,
  environment,
  onParams,
  onValues,
}: {
  names: string[];
  params: Param[];
  values: Record<string, string>;
  environment?: Environment;
  onParams: (params: Param[]) => void;
  onValues: (values: Record<string, string>) => void;
}) {
  const byName = new Map(params.map((p) => [p.name, p]));

  const setParam = (name: string, field: "default" | "description", text: string) => {
    const next: Param = { ...byName.get(name), name };
    // An empty field is no default, no description.
    if (text) next[field] = text;
    else delete next[field];
    const rest = params.filter((p) => p.name !== name);
    onParams(next.default !== undefined || next.description ? [...rest, next] : rest);
  };

  const setValue = (name: string, text: string) => {
    const next = { ...values };
    if (text) next[name] = text;
    else delete next[name];
    onValues(next);
  };

  const hint = (name: string): string => {
    if (environment && Object.hasOwn(environment.vars, name)) return t("ui.vars.fromEnv", { value: clip(environment.vars[name]) });
    const d = byName.get(name)?.default;
    return d !== undefined ? t("ui.vars.byDefault", { value: clip(d) }) : t("ui.vars.required");
  };

  return (
    <>
      <div className="hc-vars hc-vars-head hc-muted">
        <span />
        <span>{t("ui.vars.value")}</span>
        <span>{t("ui.vars.default")}</span>
        <span>{t("ui.vars.description")}</span>
      </div>
      {names.map((name) => (
        <div key={name} className="hc-vars">
          <span className="hc-mono hc-vars-name" title={name}>
            {name}
          </span>
          <input className="hc-input hc-mono" value={values[name] ?? ""} onChange={(e) => setValue(name, e.target.value)} placeholder={hint(name)} aria-label={t("ui.vars.value.of", { name })} spellCheck={false} autoCapitalize="off" />
          <input className="hc-input hc-mono" value={byName.get(name)?.default ?? ""} onChange={(e) => setParam(name, "default", e.target.value)} placeholder={t("ui.vars.default")} aria-label={t("ui.vars.default.of", { name })} spellCheck={false} autoCapitalize="off" />
          <input className="hc-input" value={byName.get(name)?.description ?? ""} onChange={(e) => setParam(name, "description", e.target.value)} placeholder={t("ui.vars.description.placeholder")} aria-label={t("ui.vars.description.of", { name })} />
        </div>
      ))}
      <span className="hc-muted">{t("ui.vars.hint")}</span>
    </>
  );
}
