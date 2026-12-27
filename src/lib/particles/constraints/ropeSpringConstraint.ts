// Ported from ValveResourceFormat (MIT): ValveResourceFormat/Particles/Constraints/RopeSpringConstraint.cs.

import { readVector, writeVector } from '../buffer';
import type { ParticleCollection } from '../collection';
import { ParticleField } from '../enums';
import { fieldMask } from '../fields';
import { ParticleFunctionConstraint } from '../functions';
import { distance, f32 } from '../numerics';
import { LiteralNumberProvider, type NumberProvider } from '../numberProviders';
import type { ParticleDefinitionParser } from '../parser';
import type { ParticleSystemState } from '../state';
import { FLOAT_EPSILON } from '../utils/particleMath';

export class RopeSpringConstraint extends ParticleFunctionConstraint {
  private readonly restLength: NumberProvider;
  private readonly minDistance: NumberProvider;
  private readonly maxDistance: NumberProvider;
  private readonly initialRestingLength: NumberProvider;
  private readonly adjustmentScale: number;
  private baseLength: number | null = null;

  constructor(parse: ParticleDefinitionParser) {
    super(parse);
    this.restLength = parse.numberProvider('m_flRestLength', new LiteralNumberProvider(1));
    this.minDistance = parse.numberProvider('m_flMinDistance', new LiteralNumberProvider(0.9));
    this.maxDistance = parse.numberProvider('m_flMaxDistance', new LiteralNumberProvider(1.1));
    this.initialRestingLength = parse.numberProvider('m_flInitialRestingLength', new LiteralNumberProvider(-1));
    this.adjustmentScale = parse.float('m_flAdjustmentScale', 15);
    parse.addInitialRead(ParticleField.Position);
  }

  get storedFields(): bigint { return fieldMask(ParticleField.Position); }

  reset(): void { this.baseLength = null; }
  restart(): void { this.reset(); }

  applyConstraint(particles: ParticleCollection, frameTime: number, state: ParticleSystemState): boolean {
    // Lock in the initial geometry even when the step is too large to solve.
    const rest = f32(this.resolveBaseLength(particles, state) * this.restLength.nextNumber(state));
    if (frameTime > f32(0.1)) return true;

    const min = f32(this.minDistance.nextNumber(state) * rest);
    const max = f32(this.maxDistance.nextNumber(state) * rest);
    const scale = f32(frameTime * this.adjustmentScale);
    const current = particles.currentSpan;
    const positions = current.vectors(ParticleField.Position);
    const forces = current.readFloats(ParticleField.ForceScale);
    for (let i = 1; i < current.length; i++) {
      const a = readVector(positions, i - 1);
      const b = readVector(positions, i);
      const delta = b.sub(a);
      const length = delta.length();
      let target: number;
      if (length > max) target = max;
      else if (length < min) target = min;
      else continue;

      const error = f32(f32(target - length) / Math.max(length, FLOAT_EPSILON));
      const correction = delta.scale(f32(error * scale));
      const aPinned = forces[i - 1] === 0;
      const bPinned = forces[i] === 0;
      const shift = aPinned || bPinned ? correction : correction.scale(0.5);
      if (!aPinned) writeVector(positions, i - 1, a.sub(shift));
      if (!bPinned) writeVector(positions, i, b.add(shift));
    }
    return true;
  }

  private resolveBaseLength(particles: ParticleCollection, state: ParticleSystemState): number {
    const initial = this.initialRestingLength.nextNumber(state);
    if (initial >= 0) this.baseLength = initial;
    if (this.baseLength !== null) return this.baseLength;

    const spawned = particles.initialSpan;
    if (spawned.isEmpty) return 0;
    const positions = spawned.readVectors(ParticleField.Position);
    let total = 0;
    for (let i = 1; i < spawned.length; i++) {
      total = f32(total + distance(readVector(positions, i), readVector(positions, i - 1)));
    }

    // VRF divides the chain length by the particle count, including both endpoints.
    this.baseLength = f32(total / spawned.length);
    return this.baseLength;
  }
}
