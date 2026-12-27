// Ported from ValveResourceFormat (MIT): ValveResourceFormat/Particles/Operators/RampScalarLinear.cs.

import type { ParticleCollection } from '../collection';
import { ParticleField } from '../enums';
import { isScalarField, setFloatRange } from '../fields';
import { clamp, f32 } from '../numerics';
import type { ParticleDefinitionParser } from '../parser';
import type { ParticleSystemState } from '../state';
import { normalizedAge } from '../utils/particleMath';
import { RandomizedScalar } from './randomizedScalar';

export class RampScalarLinear extends RandomizedScalar {
  constructor(parse: ParticleDefinitionParser) {
    super(parse, ParticleField.Radius);
  }

  operate(particles: ParticleCollection, frameTime: number, state: ParticleSystemState, strength: number): void {
    if (!isScalarField(this.outputField)) return;

    const [min, max] = setFloatRange(this.outputField);
    const current = particles.currentSpan;
    const ages = current.readAges();
    const lifetimes = current.readFloats(ParticleField.LifeDuration);
    const ids = current.readIntegers(ParticleField.ParticleId);
    const output = current.floats(this.outputField);
    for (let i = 0; i < output.length; i++) {
      if (lifetimes[i] <= 0) continue;

      // VRF skips the default window test entirely, even past the end of a particle's life.
      if (!this.spansLifetime) {
        const time = this.proportionalWindow ? normalizedAge(ages[i], lifetimes[i]) : ages[i];
        if (time < this.startTime(state.random, ids[i]) || time >= this.endTime(state.random, ids[i])) continue;
      }

      const rate = this.rate(state.random, ids[i], 0);
      const delta = f32(f32(rate * frameTime) * strength);
      output[i] = clamp(f32(output[i] + delta), min, max);
    }
  }
}
