// The computer view's stylesheet, added to the page once, on the host's theme variables. Everything is prefixed occ-.

const CSS = `
.occ{display:flex;flex-direction:column;height:100%;min-height:0;font-size:13px;color:var(--fg)}
.occ-frame{display:flex;flex-direction:column;flex:1;min-height:0;border:1px solid var(--border);border-radius:14px;overflow:hidden;background:var(--surface)}
.occ-toolbar{display:flex;align-items:center;gap:6px;padding:6px 8px;border-bottom:1px solid var(--border);flex-wrap:wrap}
.occ-spacer{flex:1;min-width:0}
.occ-chip{display:inline-flex;align-items:center;gap:6px;min-width:0;max-width:220px;height:28px;padding:0 10px;border-radius:14px;background:var(--surface-2);color:var(--fg);white-space:nowrap}
.occ-chip svg{width:14px;height:14px;flex:none;color:var(--muted)}
.occ-chip.is-muted{color:var(--muted)}
.occ-select{height:28px;max-width:240px;padding:0 8px;border:1px solid var(--border);border-radius:9px;background:var(--surface);color:var(--fg);font:inherit}
.occ-btn{display:inline-flex;align-items:center;gap:6px;flex:none;height:32px;padding:0 12px;border:1px solid var(--border);border-radius:9px;background:var(--surface);color:var(--fg);font:inherit;font-weight:500;white-space:nowrap;cursor:pointer;transition:background .12s}
.occ-btn:hover{background:var(--surface-2)}
.occ-btn:disabled{opacity:.4;cursor:default}
.occ-btn svg{width:16px;height:16px}
.occ-btn.is-on{background:var(--warning-soft);border-color:transparent;color:var(--warning)}
.occ-btn.is-danger{color:var(--danger)}
.occ-trunc{min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.occ-muted{color:var(--muted)}
.occ-body{position:relative;display:flex;flex:1;min-height:0;background:var(--surface-2)}
.occ-area{display:flex;flex:1;min-height:0;align-items:center;justify-content:center;gap:8px;padding:12px;text-align:center}
.occ-screen{position:relative;display:flex;flex:1;min-width:0;min-height:0;align-items:center;justify-content:center;outline:0;overflow:hidden;touch-action:none;user-select:none;-webkit-user-select:none}
.occ-screen.is-control{cursor:crosshair}
.occ-pic{position:relative;max-width:100%;max-height:100%;line-height:0}
.occ-pic img{display:block;max-width:100%;max-height:100%;object-fit:contain;-webkit-user-drag:none;pointer-events:none}
.occ-cursor{position:absolute;pointer-events:none;transform:translate(-7px,-7px);display:flex;align-items:center;gap:5px;transition:left .18s ease-out,top .18s ease-out}
.occ-cursor i{display:block;width:14px;height:14px;border-radius:50%;background:#f5a524;border:2px solid #fff;box-shadow:0 1px 6px rgba(0,0,0,.35);box-sizing:border-box}
.occ-cursor b{padding:2px 8px;border-radius:999px;background:#f5a524;color:#1c1300;font:600 11px/1.4 inherit;white-space:nowrap;max-width:140px;overflow:hidden;text-overflow:ellipsis}
.occ-lock{position:absolute;left:50%;bottom:12px;transform:translateX(-50%);padding:5px 12px;border-radius:999px;background:color-mix(in srgb,var(--fg) 82%,transparent);color:var(--surface);font-size:12px;white-space:nowrap;pointer-events:none}
.occ-error{padding:6px 12px;border-bottom:1px solid var(--border);background:var(--danger-soft);color:var(--danger)}
.occ-foot{display:flex;align-items:center;gap:8px;min-height:34px;padding:4px 10px;border-top:1px solid var(--border);color:var(--muted)}
.occ-kb{position:absolute;left:0;bottom:0;width:1px;height:1px;opacity:0;border:0;padding:0;font-size:16px}
.occ-mini{display:flex;flex:1;min-height:0;align-items:center;justify-content:center;background:var(--surface-2)}
.occ-mini img{max-width:100%;max-height:100%;object-fit:contain}
@media (max-width:640px){.occ-frame{border-radius:0;border-left:0;border-right:0}.occ-btn span{display:none}.occ-chip{max-width:140px}}
`;

let added = false;

export function addStyles(): void {
  if (added || typeof document === "undefined") return;
  added = true;
  const el = document.createElement("style");
  el.dataset.piomio = "computer";
  el.textContent = CSS;
  document.head.appendChild(el);
}
