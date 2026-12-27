import { ConstantValues, writeVector } from '../buffer';
import { ParticleCollection } from '../collection';
import { ParticleDiagnostics } from '../diagnostics';
import { ParticleField } from '../enums';
import { VALUE_FIELD_MASK } from '../fields';
import type { KVObject } from '../kv';
import { Vector3 } from '../numerics';
import { ParticleDefinitionParser } from '../parser';

export function parse(data: KVObject = {}) {
  return new ParticleDefinitionParser(data, new ParticleDiagnostics(), { value: 0n }, 12);
}

/** A live collection with independent spawn-time values, including both ends of the velocity step. */
export function makeParticles(input: number | Vector3[]) {
  const positions = typeof input === 'number' ? Array<Vector3>(input).fill(Vector3.zero) : input;
  const particles = new ParticleCollection(new ConstantValues(), positions.length);
  particles.setStorage(VALUE_FIELD_MASK, VALUE_FIELD_MASK, 0n);
  for (let i = 0; i < positions.length; i++) particles.add();
  for (const span of [particles.initialSpan, particles.currentSpan]) {
    span.floats(ParticleField.LifeDuration).fill(1);
    span.floats(ParticleField.ForceScale).fill(1);
    const ids = span.integers(ParticleField.ParticleId);
    for (const [i, position] of positions.entries()) {
      ids[i] = i;
      writeVector(span.vectors(ParticleField.Position), i, position);
      writeVector(span.vectors(ParticleField.PositionPrevious), i, position);
    }
  }
  return particles;
}
