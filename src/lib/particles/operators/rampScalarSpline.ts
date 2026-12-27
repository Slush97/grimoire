// Ported from ValveResourceFormat (MIT): ValveResourceFormat/Particles/Operators/RampScalarSpline.cs.

import type { ParticleCollection } from '../collection';
import { ParticleField } from '../enums';
import { isScalarField, setFloatRange } from '../fields';
import { clamp, f32, saturate } from '../numerics';
import type { ParticleDefinitionParser } from '../parser';
import type { ParticleSystemState } from '../state';
import { FLOAT_EPSILON, bias } from '../utils/particleMath';
import { RandomizedScalar } from './randomizedScalar';

export class RampScalarSpline extends RandomizedScalar {
  private readonly bias: number;
  private readonly easeOut: boolean;

  constructor(parse: ParticleDefinitionParser) {
    super(parse, ParticleField.Radius);
    this.bias = parse.float('m_flBias', 0.5);
    this.easeOut = parse.boolean('m_bEaseOut');
  }

  operate(particles: ParticleCollection, frameTime: number, state: ParticleSystemState, strength: number): void {
    if (this.bias <= 0 || !isScalarField(this.outputField)) return;

    const step = f32(strength * frameTime);
    const [min, max] = setFloatRange(this.outputField);
    const current = particles.currentSpan;
    const ages = current.readAges();
    const lifetimes = current.readFloats(ParticleField.LifeDuration);
    const ids = current.readIntegers(ParticleField.ParticleId);
    const output = current.floats(this.outputField);
    for (let i = 0; i < output.length; i++) {
      if (lifetimes[i] <= 0) continue;
      const time = this.proportionalWindow ? f32(ages[i] / lifetimes[i]) : ages[i];
      const start = this.startTime(state.random, ids[i]);
      const end = this.endTime(state.random, ids[i]);
      if (time < start || time >= end) continue;

      const rate = this.rate(state.random, ids[i], 0);
      let fraction = saturate(f32(f32(time - start) / f32(f32(end - start) + FLOAT_EPSILON)));
      if (this.easeOut) fraction = f32((fraction > 0.5 ? f32(1 - fraction) : fraction) * 2);
      const delta = f32(f32(bias(fraction, this.bias) * step) * rate);
      output[i] = clamp(f32(output[i] + delta), min, max);
    }
  }
}
