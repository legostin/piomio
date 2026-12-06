// The app window's still picture: what shows until the live demo is up (and in place of it where it cannot run). Drawn
// in the app's own colours, so the swap to the real app is a quiet one: the sidebar on the canvas, the conversation on
// its sheet, flat faces, a grey block for your message and ink for the button.

import { AgentFace, FACE_COLORS } from "../components/icons";

const TEAM = [FACE_COLORS.teal, FACE_COLORS.pink, FACE_COLORS.violet, FACE_COLORS.blue];

export function Poster() {
  return (
    <div className="absolute inset-0 flex bg-canvas" aria-hidden="true">
      <div className="hidden w-[27%] min-w-[180px] flex-col gap-1 p-3 @[600px]:flex">
        <div className="mb-2 h-5 w-24 rounded-md bg-surface-3/70" />
        {TEAM.map((c, i) => (
          <div key={i} className={`flex items-center gap-2.5 rounded-lg p-2 ${i === 1 ? "bg-surface-3/70" : ""}`}>
            <AgentFace color={c} />
            <div className="flex flex-1 flex-col gap-1.5">
              <div className="h-2.5 w-14 rounded bg-surface-3" />
              <div className="h-2 w-[80%] rounded bg-surface-3/60" />
            </div>
          </div>
        ))}
      </div>
      <div className="m-0 flex flex-1 flex-col bg-bg @[600px]:mt-2 @[600px]:rounded-tl-xl @[600px]:shadow-[0_0_0_1px_var(--hairline)]">
        <div className="flex items-center gap-2 px-5 py-3">
          <AgentFace color={TEAM[0]} size={22} />
          <div className="h-3 w-16 rounded bg-surface-3" />
        </div>
        <div className="flex flex-1 flex-col gap-4 px-5 py-3">
          <div className="flex gap-2.5">
            <AgentFace color={TEAM[0]} />
            <div className="shimmer h-16 w-[62%] rounded-lg" />
          </div>
          <div className="ml-auto h-9 w-[44%] rounded-xl bg-user-bubble" />
          <div className="flex gap-2.5">
            <AgentFace color={TEAM[0]} />
            <div className="flex w-[70%] flex-col gap-2">
              <div className="shimmer h-24 rounded-lg" />
              <div className="flex gap-2">
                <div className="h-7 w-24 rounded-lg bg-fg" />
                <div className="h-7 w-16 rounded-lg bg-surface-2" />
              </div>
            </div>
          </div>
        </div>
        <div className="mx-4 mb-4 h-11 rounded-xl bg-surface edge" />
      </div>
    </div>
  );
}
