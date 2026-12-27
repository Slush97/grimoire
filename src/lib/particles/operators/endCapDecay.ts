// Ported from ValveResourceFormat (MIT): ValveResourceFormat/Particles/Operators/EndCapDecay.cs.

import type { ParticleCollection } from '../collection';
import { ParticleField } from '../enums';
import { ParticleFunctionOperator } from '../functions';
import { f32 } from '../numerics';
import type { ParticleSystemState } from '../state';

export class EndCapDecay extends ParticleFunctionOperator {
  operate(particles: ParticleCollection, _frameTime: number, state: ParticleSystemState): void {
    if (!state.inEndCap) return;

    // VRF subtracts the start age again from the elapsed endcap time.
    const threshold = f32(state.endCapAge - state.endCapStartAge);
    const lifetimes = particles.currentSpan.readFloats(ParticleField.LifeDuration);
    for (let i = 0; i < lifetimes.length; i++) {
      if (lifetimes[i] <= 0 || lifetimes[i] <= threshold) particles.kill(i);
    }
  }
}
