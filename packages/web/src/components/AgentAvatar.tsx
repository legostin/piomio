// Agent avatar: a flat shape in the agent's colour with two eyes. The shape and colour are picked when the agent is
// created; the face comes from its id (@piomio/shared/avatar), so every agent, old ones too, has one and keeps it. The
// phone app draws its own (AgentAvatarView.swift). An agent at work looks around and blinks; pointed at, it blinks.
// The face in a dialog's header also looks at what the person types (`look`) and blinks when its reply lands (`blink`).

import type { AgentAvatar as Avatar, AvatarColor, AvatarShape } from "@piomio/shared";
import { AVATAR_EYES, AVATAR_PALETTE, avatarFace, defaultAvatar, type AvatarFace } from "@piomio/shared/avatar";
import { cx } from "./ui";

/** Each colour as one flat colour. */
export const AVATAR_HEX: Record<AvatarColor, string> = Object.fromEntries(Object.entries(AVATAR_PALETTE).map(([k, v]) => [k, v.bottom])) as Record<AvatarColor, string>;

function starPoints(points: number, outer: number, inner: number): string {
  const out: string[] = [];
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 ? inner : outer;
    const a = (Math.PI / points) * i - Math.PI / 2;
    out.push(`${(20 + r * Math.cos(a)).toFixed(2)},${(21 + r * Math.sin(a)).toFixed(2)}`);
  }
  return out.join(" ");
}

const STAR = starPoints(5, 19.5, 9.5);
const PETALS = Array.from({ length: 8 }, (_, i) => {
  const a = (Math.PI / 4) * i;
  return { cx: 20 + 11 * Math.cos(a), cy: 20 + 11 * Math.sin(a) };
});

/** The shape in a 40×40 box, filled with `fill`. Polygons get a same-fill stroke to round their corners. */
export function AvatarShapeSvg({ shape, fill }: { shape: AvatarShape; fill: string }) {
  const round = { stroke: fill, strokeWidth: 3, strokeLinejoin: "round" as const };
  switch (shape) {
    case "circle":
      return <circle cx="20" cy="20" r="19" fill={fill} />;
    case "square":
      return <rect x="1.5" y="1.5" width="37" height="37" rx="10" fill={fill} />;
    case "hexagon":
      return <polygon points="20,2.5 35.5,11.25 35.5,28.75 20,37.5 4.5,28.75 4.5,11.25" fill={fill} {...round} />;
    case "diamond":
      return <polygon points="20,2.5 37.5,20 20,37.5 2.5,20" fill={fill} {...round} />;
    case "triangle":
      return <polygon points="20,3.5 37,35 3,35" fill={fill} {...round} />;
    case "star":
      return <polygon points={STAR} fill={fill} {...round} />;
    case "flower":
      return (
        <g fill={fill}>
          {PETALS.map((p, i) => (
            <circle key={i} cx={p.cx} cy={p.cy} r="8" />
          ))}
          <circle cx="20" cy="20" r="12" />
        </g>
      );
    case "drop":
      return <path d="M20 2 C26 10 34 17 34 25 A14 14 0 0 1 6 25 C6 17 14 10 20 2 Z" fill={fill} />;
  }
}

/** Where each face looks: how far the eyes sit from their place, as a share of the eye's radius. */
const LOOK: Record<AvatarFace, { x: number; y: number }> = {
  look: { x: 0, y: 0 },
  glance: { x: 0.42, y: 0 },
  up: { x: 0.2, y: -0.34 },
  wide: { x: 0, y: 0 },
  happy: { x: 0, y: 0 },
  wink: { x: 0, y: 0 },
};

/**
 * The eyes: two white capsules, no pupils ("wide" is two round ones; "happy" and the wink are closed, smiling arcs).
 * They sit in one group, which is what looks around while the agent works.
 */
function Eyes({ shape, face, size }: { shape: AvatarShape; face: AvatarFace; size: number }) {
  const tiny = size <= 20;
  const e = AVATAR_EYES[shape];
  const r = e.r * (tiny ? 1.12 : 1);
  const w = face === "wide" ? r * 1.7 : r * 1.12;
  const h = face === "wide" ? r * 1.7 : r * 2.05;
  const look = LOOK[face];
  const y = e.y + look.y * r;
  const arc = (cx: number) => (
    <path
      key={cx}
      className="owl-smile"
      d={`M${cx - r * 0.78} ${e.y + r * 0.34} Q${cx} ${e.y - r * 0.9} ${cx + r * 0.78} ${e.y + r * 0.34}`}
      fill="none"
      stroke="#fff"
      strokeWidth={r * (tiny ? 0.66 : 0.56)}
      strokeLinecap="round"
    />
  );
  const eye = (cx: number) => <rect key={cx} className="owl-eye" x={cx + look.x * r - w / 2} y={y - h / 2} width={w} height={h} rx={w / 2} fill="#fff" />;
  const left = 20 - e.dx;
  const right = 20 + e.dx;
  const pair = face === "happy" ? [arc(left), arc(right)] : face === "wink" ? [eye(left), arc(right)] : [eye(left), eye(right)];
  return (
    <g className="owl-face">
      <g className="owl-pupil">{pair}</g>
    </g>
  );
}

/** No letter on a face any more; kept so callers that pass it still compile. */
export function initialOf(name: string | undefined): string {
  const first = [...(name ?? "").trim()][0];
  return first ? first.toLocaleUpperCase() : "";
}

export function AgentAvatar({
  avatar,
  id,
  name,
  size = 28,
  className,
  running = false,
  look,
  blink = false,
}: {
  avatar?: Avatar;
  /** The agent's id: its face, and a stable avatar when it has none. */
  id?: string;
  name?: string;
  size?: number;
  className?: string;
  /** Faces have no letter; ignored (kept for callers). */
  initial?: boolean;
  /** At work: it looks around and blinks. */
  running?: boolean;
  /** Where the eyes turn, in the face's own 40-unit box (state/typing.ts: lookToward). */
  look?: { x: number; y: number };
  /** It blinks twice, once (the reply has come). */
  blink?: boolean;
}) {
  const key = id ?? name ?? "agent";
  const a = avatar ?? defaultAvatar(key);
  const face = avatarFace(key);
  const pal = AVATAR_PALETTE[a.color] ?? AVATAR_PALETTE.slate;
  return (
    <svg viewBox="0 0 40 40" width={size} height={size} className={cx("owl-avatar shrink-0 overflow-visible", running && "owl-alive", blink && "owl-blinks", className)} role="img" aria-label={name}>
      <AvatarShapeSvg shape={a.shape} fill={pal.bottom} />
      <g className="owl-gaze" style={look && (look.x || look.y) ? { transform: `translate(${look.x}px, ${look.y}px)` } : undefined}>
        <Eyes shape={a.shape} face={face} size={size} />
      </g>
    </svg>
  );
}

type AvatarAgent = { id: string; name?: string; avatar?: Avatar };

/** A group's members side by side, overlapping (the lead first); "+N" for the rest. `ring`: the background colour (ring and fill classes). */
export function AvatarStack({ agents, size = 28, max = 3, className, ring = "bg-surface ring-surface" }: { agents: AvatarAgent[]; size?: number; max?: number; className?: string; ring?: string }) {
  const shown = agents.slice(0, agents.length > max ? max - 1 : max);
  const rest = agents.length - shown.length;
  const overlap = Math.round(size * 0.3);
  return (
    <span className={cx("flex shrink-0 items-center", className)} aria-hidden="true">
      {shown.map((a, i) => (
        <span key={a.id} className={cx("flex rounded-full ring-2", ring)} style={{ marginLeft: i ? -overlap : 0, zIndex: shown.length - i }}>
          <AgentAvatar avatar={a.avatar} id={a.id} name={a.name} size={size} />
        </span>
      ))}
      {rest > 0 && (
        <span className={cx("flex rounded-full ring-2", ring)} style={{ marginLeft: -overlap }}>
          <span
            className="flex items-center justify-center rounded-full bg-surface-3 font-semibold text-muted"
            style={{ width: size, height: size, fontSize: Math.max(9, Math.round(size * 0.36)) }}
          >
            +{rest}
          </span>
        </span>
      )}
    </span>
  );
}

/** A group's picture in a square of `size`: the first two members, one behind the other. `ring`: the background colour (ring and fill classes). */
export function AvatarPair({ agents, size = 36, className, ring = "bg-surface ring-surface", running }: { agents: AvatarAgent[]; size?: number; className?: string; ring?: string; running?: boolean }) {
  const [a, b] = agents;
  if (!b) return <AgentAvatar avatar={a?.avatar} id={a?.id} name={a?.name} size={size} className={className} running={running} />;
  const inner = Math.round(size * 0.7);
  return (
    <span className={cx("relative block shrink-0", className)} style={{ width: size, height: size }} aria-hidden="true">
      <span className="absolute top-0 left-0 flex">
        <AgentAvatar avatar={a.avatar} id={a.id} name={a.name} size={inner} running={running} />
      </span>
      <span className={cx("absolute right-0 bottom-0 flex rounded-full ring-2", ring)}>
        <AgentAvatar avatar={b.avatar} id={b.id} name={b.name} size={inner} running={running} />
      </span>
    </span>
  );
}
