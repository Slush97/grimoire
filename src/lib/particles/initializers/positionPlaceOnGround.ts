// Ported from ValveResourceFormat (MIT): ValveResourceFormat/Particles/Initializers/PositionPlaceOnGround.cs.

import { readVector, writeVector } from '../buffer';
import type { ParticleCollection } from '../collection';
import { ParticleField, ParticleTraceMissBehavior } from '../enums';
import { fieldMask, isVectorField } from '../fields';
import { ParticleFunctionInitializer } from '../functions';
import { Vector3, f32, safeNormalize } from '../numerics';
import { LiteralNumberProvider, type NumberProvider } from '../numberProviders';
import type { ParticleDefinitionParser } from '../parser';
import type { ParticleSpan } from '../span';
import type { ParticleSystemState } from '../state';
import { LiteralVectorProvider, type VectorProvider } from '../vectorProviders';

const START_BACKOFF = f32(0.1);

export class PositionPlaceOnGround extends ParticleFunctionInitializer {
  private readonly offset: NumberProvider;
  private readonly maxTraceLength: NumberProvider;
  private readonly traceDirection: VectorProvider;
  private readonly missBehavior: number;
  private readonly attribute: number;
  private readonly setPreviousOnly: boolean;
  private readonly setNormal: boolean;
  private readonly groundNormalAttribute: number;
  private readonly offsetByRadiusFactor: number;
  private readonly offsetOnCollisionOnly: boolean;
  private readonly preserveOffsetCP: number;

  constructor(parse: ParticleDefinitionParser) {
    super(parse);
    this.offset = parse.numberProvider('m_flOffset', new LiteralNumberProvider(0));
    this.maxTraceLength = parse.numberProvider('m_flMaxTraceLength', new LiteralNumberProvider(128));
    this.traceDirection = parse.vectorProvider('m_vecTraceDir', new LiteralVectorProvider(Vector3.unitZ.negate()));
    this.missBehavior = parse.enum('m_nTraceMissBehavior', ParticleTraceMissBehavior, ParticleTraceMissBehavior.PARTICLE_TRACE_MISS_BEHAVIOR_TRACE_END);
    this.attribute = parse.particleField('m_nAttribute', ParticleField.Position);
    this.setPreviousOnly = parse.boolean('m_bSetPXYZOnly');
    this.setNormal = parse.boolean('m_bSetNormal');
    this.groundNormalAttribute = parse.particleField('m_nGroundNormalAttribute', ParticleField.Normal);
    this.offsetByRadiusFactor = parse.float('m_flOffsetByRadiusFactor');
    this.offsetOnCollisionOnly = parse.boolean('m_bOffsetonColOnly');
    this.preserveOffsetCP = parse.int32('m_nPreserveOffsetCP', -1);
  }

  get writtenFields(): bigint {
    return fieldMask(this.attribute) | fieldMask(ParticleField.LifeDuration)
      | (this.attribute === ParticleField.Position ? fieldMask(ParticleField.PositionPrevious) : 0n)
      | (this.setNormal ? fieldMask(this.groundNormalAttribute) : 0n);
  }

  protected initializeCall(run: ParticleSpan, particles: ParticleCollection, state: ParticleSystemState): void {
    const pullBacks = this.offset.fillNew(run, state);
    const lengths = this.maxTraceLength.fillNew(run, state);
    // The first live particle supplies the direction for the entire call, even for a later run.
    const direction = safeNormalize(this.traceDirection.nextVectorAt(particles.currentSpan, 0, state));
    const collision = state.collision;
    const lifetimes = run.floats(ParticleField.LifeDuration);
    const radii = this.offsetByRadiusFactor !== 0 ? run.readFloats(ParticleField.Radius) : null;
    const writable = isVectorField(this.attribute) ? run.vectors(this.attribute) : null;
    const values = writable ?? run.readVectors(this.attribute);
    const previous = this.attribute === ParticleField.Position ? run.vectors(ParticleField.PositionPrevious) : null;
    const normals = this.setNormal && isVectorField(this.groundNormalAttribute) ? run.vectors(this.groundNormalAttribute) : null;
    const preservedHeight = this.preserveOffsetCP >= 0 ? state.getControlPoint(this.preserveOffsetCP).position.z : null;
    const offsetOnlyHit = state.data?.particleTraceOffsetOnlyHit;

    for (let i = 0; i < run.length; i++) {
      const value = readVector(values, i);
      let pullBack = pullBacks[i];
      const length = lengths[i];
      const start = value.sub(direction.scale(START_BACKOFF));
      const trace = collision.traceRay(start, start.add(direction.scale(length)));
      if (!trace.hit) {
        if (this.missBehavior === ParticleTraceMissBehavior.PARTICLE_TRACE_MISS_BEHAVIOR_NONE) continue;
        if (this.missBehavior === ParticleTraceMissBehavior.PARTICLE_TRACE_MISS_BEHAVIOR_KILL) {
          lifetimes[i] = -1;
          if (normals) writeVector(normals, i, trace.normal);
          continue;
        }
      }

      let fraction = trace.fraction;
      let pushOff = Vector3.zero;
      if (radii && !(offsetOnlyHit && this.offsetOnCollisionOnly && fraction === 1)) {
        const radius = radii[i];
        if (offsetOnlyHit) {
          ({ fraction, pushOff } = this.pushOffSurface(direction, length, fraction, trace.normal, radius));
          if (collision.traceRay(trace.position, trace.position.add(pushOff.scale(0.5))).hit) lifetimes[i] = -1;
        }
        pullBack = f32(pullBack + f32(this.offsetByRadiusFactor * radius));
      }
      if (preservedHeight !== null) pullBack = f32(pullBack + f32(start.z - preservedHeight));

      const delta = direction.scale(f32(f32(f32(length * fraction) - START_BACKOFF) - pullBack)).add(pushOff);
      if (writable && !this.setPreviousOnly) writeVector(writable, i, value.add(delta));
      if (previous) writeVector(previous, i, readVector(previous, i).add(delta));
      if (normals) writeVector(normals, i, trace.normal);
    }
  }

  private pushOffSurface(direction: Vector3, length: number, fraction: number, normal: Vector3, radius: number) {
    const along = normal.dot(direction);
    const reflected = direction.sub(normal.scale(f32(along + along)));
    const reach = Math.max(f32(-along * length), radius);
    const halfRadius = f32(radius * 0.5);
    const shortened = f32(reach * fraction) <= halfRadius ? 0 : f32(fraction - f32(halfRadius / reach));
    const away = safeNormalize(safeNormalize(reflected).scale(0.5).add(normal));
    return { fraction: shortened, pushOff: away.scale(radius).scale(this.offsetByRadiusFactor) };
  }
}
