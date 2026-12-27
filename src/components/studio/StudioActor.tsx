import { useEffect, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { CLOTH_TIMESTEP, useClothSim } from '../../lib/useClothSim';
import type { StudioClock } from '../../lib/studio/clock';
import type { ViewerAmbientProbe } from '../../lib/viewerAmbientLight';
import { HideoutHeroLighting } from '../locker/HideoutScene';
import { animateActor, SETTLE_STEPS, type Actor } from './stageRuntime';

// Sweep from bind, then follow the preceding steps into the scrubbed pose.
const LIVE_PREROLL = SETTLE_STEPS + 8;

export function StudioActor({ actor, partner, clock, probe, exposure }: {
  actor: Actor; partner: boolean; clock: StudioClock; probe: ViewerAmbientProbe; exposure: number;
}) {
  const { model, player, x, cloth } = actor;
  const { scene, slot, clothModel } = model;
  const revision = useRef(-1);
  const previous = useRef(0);
  const accumulated = useRef(0);
  // FE fits to the skin's bind frame. Re-enabling it halfway through a dance
  // must not calibrate to a bent knee, dragged wrist or simulated coat.
  useEffect(() => {
    model.restore();
    revision.current = -1;
  }, [model, cloth, player.take]);
  const clothStep = useClothSim(scene, cloth ? clothModel : null);
  useEffect(() => model.materials.lighting(probe, exposure), [model, probe, exposure]);

  useFrame(({ camera }, elapsed) => {
    if (clock.frozen) return;
    const seek = revision.current !== clock.revision;
    const now = clock.actorTime(partner);
    if (seek) {
      accumulated.current = 0;
      revision.current = clock.revision;
      player.resetHistory();
      if (cloth && clothModel) {
        clothStep(1, () => {});
        for (let step = 0; step < LIVE_PREROLL; step++) {
          const time = now - (LIVE_PREROLL - step - 1) * CLOTH_TIMESTEP * clock.rate;
          clothStep(CLOTH_TIMESTEP, () => animateActor(actor, camera, time, false, step));
        }
      }
    }
    // Feed whole steps so the last pre-target callback always samples 'now'.
    // Four is the FE hook's catch-up limit. Discard excess time on slow frames.
    accumulated.current += Math.min(elapsed, 4 * CLOTH_TIMESTEP);
    const steps = Math.floor((accumulated.current + 1e-10) / CLOTH_TIMESTEP);
    if (!steps && !seek && cloth && clothModel) return;
    accumulated.current = Math.max(0, accumulated.current - steps * CLOTH_TIMESTEP);
    const dt = Math.max(steps, 1) * CLOTH_TIMESTEP;
    const advance = !seek && clock.playing ? dt * clock.rate : 0;
    let remaining = advance;
    clothStep(dt, step => {
      remaining = Math.max(0, remaining - step * clock.rate);
      const time = now - remaining;
      animateActor(actor, camera, time, true);
      const z = player.pose.travel.z;
      const speed = seek || !advance || Math.abs(z - previous.current) > model.rig.legLength * 0.5 ? 0 : (z - previous.current) / (step * 0.0254);
      previous.current = z;
      return { forwardVelocity: speed };
    });
  }, -0.5);

  return <>
    <primitive object={slot} position={[x, 0, 0]} dispose={null} />
    <HideoutHeroLighting model={scene} probe={probe} revision={model.name} />
  </>;
}
