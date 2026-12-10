// The computer view's stylesheet, added to the page once, on the host's theme variables. Everything is prefixed occ-.

const CSS = `
.occ{display:flex;flex-direction:column;height:100%;min-height:0;font-size:13px;color:var(--fg)}
.occ-frame{display:flex;flex-direction:column;flex:1;min-height:0;border:1px solid var(--border);border-radius:10px;overflow:hidden;background:var(--surface)}
.occ-toolbar{display:flex;align-items:center;gap:6px;padding:6px 8px;border-bottom:1px solid var(--border);flex-wrap:wrap}
.occ-spacer{flex:1;min-width:0}
.occ-chip{display:inline-flex;align-items:center;gap:6px;min-width:0;max-width:220px;height:28px;padding:0 10px;border-radius:10px;background:var(--surface-2);color:var(--fg);white-space:nowrap}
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
.occ-cursor{position:absolute;width:0;height:0;pointer-events:none;line-height:normal;transition:left .18s ease-out,top .18s ease-out}
.occ-cursor svg{position:absolute;left:-3px;top:-3px;width:20px;height:20px;overflow:visible;filter:drop-shadow(0 1px 2px rgba(0,0,0,.35))}
.occ-cursor svg path{fill:var(--live,#f59e0b);stroke:var(--live,#f59e0b);stroke-width:1;stroke-linejoin:round}
.occ-cursor svg path:first-child{fill:#fff;stroke:#fff;stroke-width:3.2}
.occ-cursor b{position:absolute;left:10px;top:13px;max-width:150px;padding:2px 7px;border-radius:6px;background:#18181b;color:#fff;font-size:11px;font-weight:600;line-height:16px;letter-spacing:.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;box-shadow:0 0 0 1px rgba(255,255,255,.16),0 2px 8px rgba(0,0,0,.28)}
.occ-cursor.is-left b{left:auto;right:3px}
.occ-cursor.is-up b{top:auto;bottom:6px}
.occ-lock{position:absolute;left:50%;bottom:12px;transform:translateX(-50%);padding:5px 12px;border-radius:8px;background:color-mix(in srgb,var(--fg) 82%,transparent);color:var(--surface);font-size:12px;white-space:nowrap;pointer-events:none}
.occ-error{padding:6px 12px;border-bottom:1px solid var(--border);background:var(--danger-soft);color:var(--danger)}
.occ-more{position:relative;flex:none}
.occ-menu{position:absolute;right:0;top:calc(100% + 6px);z-index:20;min-width:210px;padding:4px;border:1px solid var(--border);border-radius:12px;background:var(--surface);box-shadow:var(--shadow)}
.occ-menu button{display:flex;align-items:center;gap:10px;width:100%;padding:9px 10px;border:0;border-radius:8px;background:transparent;color:inherit;font:inherit;text-align:left;white-space:nowrap;cursor:pointer}
.occ-menu button:hover{background:var(--surface-2)}
.occ-menu svg{width:16px;height:16px;color:var(--muted)}
.occ-teach{display:flex;align-items:center;gap:8px;min-height:42px;padding:5px 8px 5px 12px;border-bottom:1px solid var(--border);background:color-mix(in srgb,var(--accent-soft) 55%,var(--surface))}
.occ-teach-text{flex:1;min-width:0;font-weight:500}
.occ-rec{flex:none;width:9px;height:9px;border-radius:50%;background:var(--danger);animation:occ-rec 1.6s ease-out infinite}
.occ-rec.is-ask{background:var(--muted);animation:none}
@keyframes occ-rec{0%{box-shadow:0 0 0 0 color-mix(in srgb,var(--danger) 55%,transparent)}70%,100%{box-shadow:0 0 0 6px transparent}}
.occ-ask{display:flex;align-items:center;gap:8px;min-height:42px;padding:5px 8px 5px 12px;border-bottom:1px solid var(--border);background:color-mix(in srgb,var(--warning-soft) 60%,var(--surface))}
.occ-ask-text{flex:1;min-width:0;font-weight:500}
.occ-ask svg{flex:none;width:16px;height:16px;color:var(--warning)}
.occ-limits{display:flex;flex-direction:column;gap:12px;font-size:14px}
.occ-limits p{margin:0}
.occ-kind{display:flex;align-items:center;gap:12px;padding:8px 0;border-top:1px solid var(--border)}
.occ-kind:first-of-type{border-top:0}
.occ-kind-text{flex:1;min-width:0}
.occ-kind-text b{display:block;font-weight:500}
.occ-mac b{font-weight:600}
.occ-kind-text span{display:block;color:var(--muted);font-size:.92em}
.occ-switch{position:relative;flex:none;width:40px;height:24px;padding:0;border:0;border-radius:12px;background:var(--border);cursor:pointer;transition:background .15s}
.occ-switch::after{content:"";position:absolute;left:3px;top:3px;width:18px;height:18px;border-radius:50%;background:var(--surface);box-shadow:0 1px 3px rgba(0,0,0,.3);transition:transform .15s}
.occ-switch[aria-checked="true"]{background:var(--accent)}
.occ-switch[aria-checked="true"]::after{transform:translateX(16px)}
.occ-switch:disabled{opacity:.45;cursor:default}
.occ-foot{display:flex;align-items:center;gap:8px;min-height:34px;padding:4px 10px;border-top:1px solid var(--border);color:var(--muted)}
.occ-kb{position:absolute;left:0;bottom:0;width:1px;height:1px;opacity:0;border:0;padding:0;font-size:16px}
.occ-mini{display:flex;flex:1;min-height:0;align-items:center;justify-content:center;background:var(--surface-2)}
.occ-mini img{max-width:100%;max-height:100%;object-fit:contain}
@media (max-width:640px){.occ-frame{border-radius:0;border-left:0;border-right:0}.occ-toolbar .occ-btn span{display:none}.occ-chip{max-width:140px}.occ-teach,.occ-ask{flex-wrap:wrap}.occ-teach-text,.occ-ask-text{flex-basis:calc(100% - 28px);white-space:normal}}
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
