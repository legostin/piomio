// Two pages in one window: the second one stands beside the main page with its own address, so a chat can stay open
// while the person works in another. It follows its own links (a task's card opens the task there), keeps its place
// across reloads, and closes from its top bar, the palette or the key. Only where the window is wide enough for two.

import { createContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Router, useLocation } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { useStore } from "../lib/store";
import { BESIDE_MIN, besideAllowed } from "../lib/beside";
import { soloWindow } from "../lib/desktop";
import { createStage, StageContext } from "../lib/stage";
import { beside, openBeside } from "../state/beside";

/** True for everything rendered in the second page: its top bar offers to close it instead of the window's own controls. */
export const SideContext = createContext(false);

export function useWideEnough(): boolean {
  const [wide, setWide] = useState(() => typeof window !== "undefined" && !!window.matchMedia?.(BESIDE_MIN).matches);
  useEffect(() => {
    const q = window.matchMedia?.(BESIDE_MIN);
    if (!q) return;
    const on = () => setWide(q.matches);
    on();
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, []);
  return wide;
}

/** The pane and the store follow each other: a page asked to stand beside goes there, a link followed inside is kept. */
function Follow({ path }: { path: string }) {
  const [loc, navigate] = useLocation();
  useEffect(() => {
    if (path !== loc) navigate(path, { replace: true });
  }, [path]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (loc !== beside.get() && besideAllowed(loc)) openBeside(loc);
  }, [loc]);
  return null;
}

function Pane({ path, children }: { path: string; children: ReactNode }) {
  // One address bar of its own for as long as the pane is open.
  const [mem] = useState(() => memoryLocation({ path }));
  const stage = useRef(createStage(path));
  return (
    <section className="relative flex w-[42%] max-w-[760px] min-w-[400px] shrink-0 flex-col overflow-hidden bg-bg md:my-1.5 md:mr-1.5 md:rounded-xl md:shadow-sheet">
      <Router hook={mem.hook} searchHook={mem.searchHook}>
        <SideContext.Provider value={true}>
          <StageContext.Provider value={stage.current}>
            <Follow path={path} />
            {children}
          </StageContext.Provider>
        </SideContext.Provider>
      </Router>
    </section>
  );
}

export function BesidePane({ children }: { children: ReactNode }) {
  const path = useStore(beside);
  const wide = useWideEnough();
  if (!path || !wide || soloWindow()) return null;
  return <Pane path={path}>{children}</Pane>;
}
