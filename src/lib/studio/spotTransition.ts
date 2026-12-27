import { HIDEOUT_SPOTS, type HideoutSpotId } from '../hideoutSpots';

const DIP = 0.21;
const REVEAL = 0.24;
const SETTLE = 0.63;
const PEAK = 0.94;

interface Shot {
  spot: HideoutSpotId;
  opacity: number;
}

export type SpotTransition = Shot & (
  | { phase: 'idle' }
  | { phase: 'depart'; target: HideoutSpotId; elapsed: number; startOpacity: number; direction: number }
  | { phase: 'arrive'; elapsed: number; direction: number }
  | { phase: 'lift'; elapsed: number; startOpacity: number }
);

export function cutToSpot(spot: HideoutSpotId): SpotTransition {
  return { phase: 'idle', spot, opacity: 0 };
}

export function requestedSpot(shot: SpotTransition) {
  return shot.phase === 'depart' ? shot.target : shot.spot;
}

function direction(from: HideoutSpotId, to: HideoutSpotId) {
  const yaw = HIDEOUT_SPOTS[from].heading - HIDEOUT_SPOTS[to].heading;
  return Math.sign(Math.sin(yaw * Math.PI / 180)) || 1;
}

export function selectSpot(shot: SpotTransition, target: HideoutSpotId, animate: boolean): SpotTransition {
  if (!animate) return cutToSpot(target);
  if (requestedSpot(shot) === target) return shot;
  // Keep the outgoing camera and dip in flight, even if the new heading differs.
  if (shot.phase === 'depart') return { ...shot, target };
  return { phase: 'depart', spot: shot.spot, target, elapsed: 0, direction: direction(shot.spot, target),
    startOpacity: shot.opacity, opacity: shot.opacity };
}

/** Orbit takes ownership immediately. Only the veil can still move. */
export function interruptSpot(shot: SpotTransition): SpotTransition {
  if (shot.phase === 'idle' || shot.phase === 'lift') return shot;
  const spot = requestedSpot(shot);
  return shot.opacity ? { phase: 'lift', spot, startOpacity: shot.opacity, opacity: shot.opacity, elapsed: 0 } : cutToSpot(spot);
}

function smooth(t: number) {
  return t * t * (3 - 2 * t);
}

/** Real frame seconds, independent of the dance's playback rate, pause and loop. */
export function advanceSpot(shot: SpotTransition, delta: number, frozen = false): SpotTransition {
  if (frozen) return cutToSpot(requestedSpot(shot));
  if (shot.phase === 'idle' || !(delta > 0)) return shot;
  const elapsed = shot.elapsed + delta;
  if (shot.phase === 'depart') {
    // Always present one fully dipped frame, even after a late frame.
    if (elapsed >= DIP) return { phase: 'arrive', spot: shot.target, elapsed: 0, opacity: PEAK,
      direction: direction(shot.spot, shot.target) };
    return { ...shot, elapsed, opacity: shot.startOpacity + (PEAK - shot.startOpacity) * smooth(elapsed / DIP) };
  }
  if (elapsed >= (shot.phase === 'lift' ? REVEAL : SETTLE)) return cutToSpot(shot.spot);
  const opacity = (shot.phase === 'lift' ? shot.startOpacity : PEAK) * (1 - smooth(Math.min(1, elapsed / REVEAL)));
  return { ...shot, elapsed, opacity };
}

export interface CameraFrame {
  angle: number;
  elevation: number;
  distance: number;
  aim: number;
}

/** Distance along the outgoing or incoming arc, measured from its resting pose. */
export function sweepAmount(shot: SpotTransition) {
  if (shot.phase === 'depart') return (shot.elapsed / DIP) ** 2;
  if (shot.phase === 'arrive') return (1 - shot.elapsed / SETTLE) ** 3;
  return 0;
}

export function sweepFrame(base: CameraFrame, arriving: boolean, direction: number, amount: number): CameraFrame {
  return {
    angle: base.angle + direction * (arriving ? -0.32 : 0.075) * amount,
    distance: base.distance * (1 + (arriving ? 0.16 : 0.045) * amount),
    elevation: base.elevation + (arriving ? 0.025 : 0.009) * amount,
    aim: base.aim + base.distance * (arriving ? 0.01 : 0.004) * amount,
  };
}

// Sample more finely than a texel of the room's 32 x 32 depth faces.
const SAMPLES = 24;
type Clearance = (pose: CameraFrame) => number;

/** Fit the whole arc at once. Clamping each frame would make the camera
 * pump as it passed a column. Leave room for foreground props at the
 * edges of the lens, especially the lamps around the rink. */
export function arrivalSweep(base: CameraFrame, direction: number, clearance: Clearance) {
  function fit(sign: number) {
    let scale = 1;
    for (let i = 0; i <= SAMPLES; i++) {
      const pose = sweepFrame(base, true, sign, i / SAMPLES);
      scale = Math.min(scale, 0.82 * clearance(pose) / pose.distance);
    }
    return scale;
  }
  const preferred = fit(direction);
  const reverse = preferred < 1 ? fit(-direction) : 0;
  const zoom = Math.max(preferred, reverse);
  const home = { ...base, distance: base.distance * zoom };
  return { zoom, frame: (amount: number) => sweepFrame(home, true, reverse > preferred ? -direction : direction, amount) };
}

/** A departure starts at the user's actual orbit, including a partial
 * arrival. Shorten the move instead of shifting that starting position. */
export function departureSweep(base: CameraFrame, direction: number, clearance: Clearance) {
  let extent = 0;
  for (let i = 1; i <= SAMPLES; i++) {
    const pose = sweepFrame(base, false, direction, i / SAMPLES);
    if (pose.distance > clearance(pose)) break;
    extent = i / SAMPLES;
  }
  return (amount: number) => sweepFrame(base, false, direction, amount * extent);
}
