// Ported from ValveResourceFormat (MIT): ValveResourceFormat/Particles/Operators/OscillateScalar.cs.

import type { ParticleCollection } from '../collection';
import { ParticleField } from '../enums';
import { isAlphaField, isScalarField } from '../fields';
import { f32, saturate } from '../numerics';
import type { ParticleDefinitionParser } from '../parser';
import type { ParticleSystemState } from '../state';
import { normalizedAge, sinPi } from '../utils/particleMath';
import { RandomizedScalar } from './randomizedScalar';

export class OscillateScalar extends RandomizedScalar {
  private readonly frequencyMin: number;
  private readonly frequencyMax: number;
  private readonly multiplier: number;
  private readonly offset: number;
  private readonly proportional: boolean;

  constructor(parse: ParticleDefinitionParser) {
    super(parse, ParticleField.Alpha);
    this.frequencyMin = parse.float('m_FrequencyMin', 1);
    this.frequencyMax = parse.float('m_FrequencyMax', 1);
    this.multiplier = parse.float('m_flOscMult', 2);
    this.offset = parse.float('m_flOscAdd', 0.5);
    this.proportional = parse.boolean('m_bProportional', true);
  }

  operate(particles: ParticleCollection, frameTime: number, state: ParticleSystemState, strength: number): void {
    if (!isScalarField(this.outputField)) return;

    const systemPhase = f32(f32(this.multiplier * state.age) + this.offset);
    const step = f32(strength * frameTime);
    const clampToUnit = isAlphaField(this.outputField);
    const current = particles.currentSpan;
    const values = current.floats(this.outputField);
    const lifetimes = current.readFloats(ParticleField.LifeDuration);
    const ids = current.readIntegers(ParticleField.ParticleId);
    const ages = current.readAges();
    for (let i = 0; i < values.length; i++) {
      if (lifetimes[i] <= 0) continue;
      const id = ids[i];
      const age = normalizedAge(ages[i], lifetimes[i]);
      const time = this.proportionalWindow ? age : ages[i];
      if (time < this.startTime(state.random, id) || time >= this.endTime(state.random, id)) continue;

      const frequency = state.random.forParticleBetween(id, 0, this.frequencyMin, this.frequencyMax);
      const rate = this.rate(state.random, id, 1);
      // Only system-time oscillations scale the phase offset by the frequency.
      const phase = this.proportional
        ? f32(f32(f32(age * frequency) * this.multiplier) + this.offset)
        : f32(frequency * systemPhase);
      const value = f32(values[i] + f32(sinPi(phase) * f32(rate * step)));
      values[i] = clampToUnit ? saturate(value) : value;
    }
  }
}
