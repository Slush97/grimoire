import { describe, expect, it } from 'vitest';
import { makeParticles, parse } from './__fixtures__/operatorFixtures';
import { NO_COLLISION, type ParticleCollision } from './collision';
import { ParticleField as F } from './enums';
import { PARTICLE_BUNDLE_VERSION } from './host/bundle';
import { bundleDefinitionSource } from './host/bundleSource';
import { PositionPlaceOnGround } from './initializers/positionPlaceOnGround';
import { Vector3 } from './numerics';
import { ParticleSystemSimulation } from './simulation';
import { ParticleSystemState } from './state';

const z = (height: number) => new Vector3(0, 0, height);

const ground: ParticleCollision = {
  ...NO_COLLISION,
  hasGeometry: true,
  traceRay(start, end) {
    if (start.z <= 0 || end.z > 0) return NO_COLLISION.traceRay(start, end);
    const fraction = start.z / (start.z - end.z);
    return { hit: true, position: start.add(end.sub(start).scale(fraction)), normal: Vector3.unitZ, fraction };
  },
};

function deadlockState() {
  const source = bundleDefinitionSource({
    version: PARTICLE_BUNDLE_VERSION, hero: 'test', modelEntry: '', attachments: [], effects: [], systems: {},
    model: { name: '', bones: [], hitboxSets: [], bounds: { min: [0, 0, 0], max: [0, 0, 0] } },
    snapshots: {}, textures: {}, diagnostics: [],
  });
  return new ParticleSystemSimulation({ name: 'test', format: 'vpcf66', data: { m_nBehaviorVersion: 12 } }, source).renderState;
}

describe('PositionPlaceOnGround', () => {
  it('backs the ray off by 0.1, pulls back from a surface and preserves velocity and normal', () => {
    const particles = makeParticles([z(10)]), state = new ParticleSystemState(null, null);
    const current = particles.currentSpan;
    current.vectors(F.PositionPrevious).set([1, 2, 8]);
    current.floats(F.Radius)[0] = 4;
    state.collision = { ...ground, traceRay(start, end) {
      expect(start.z).toBeCloseTo(10.1, 5);
      expect(end.z).toBeCloseTo(-9.9, 5);
      return ground.traceRay(start, end);
    } };
    const op = new PositionPlaceOnGround(parse({ m_flMaxTraceLength: 20, m_flOffset: 1, m_flOffsetByRadiusFactor: 0.5, m_bSetNormal: true }));
    op.initializeParticles(current, particles, state);
    expect(current.readVector(F.Position, 0).z).toBeCloseTo(3, 5);
    expect(current.readVector(F.PositionPrevious, 0).z).toBeCloseTo(1, 5);
    expect(current.readVector(F.Position, 0).sub(current.readVector(F.PositionPrevious, 0))).toEqual(new Vector3(-1, -2, 2));
    expect(current.readVector(F.Normal, 0)).toEqual(Vector3.unitZ);
  });

  it.each([
    ['NONE', 10, 1, 1], ['KILL', 10, -1, 0], ['TRACE_END', -7.9, 1, 0],
  ] as const)('uses the %s miss behavior when no stage geometry is bound', (mode, height, life, normal) => {
    const particles = makeParticles([z(10)]), state = new ParticleSystemState(null, null);
    const current = particles.currentSpan;
    current.vectors(F.Normal).fill(1);
    const op = new PositionPlaceOnGround(parse({ m_flMaxTraceLength: 20, m_flOffset: 2, m_bSetNormal: true,
      m_nTraceMissBehavior: 'PARTICLE_TRACE_MISS_BEHAVIOR_' + mode }));
    op.initializeParticles(current, particles, state);
    expect(current.readVector(F.Position, 0).z).toBeCloseTo(height, 5);
    expect(current.readVector(F.PositionPrevious, 0)).toEqual(current.readVector(F.Position, 0));
    expect(current.floats(F.LifeDuration)[0]).toBe(life);
    expect(current.readVector(F.Normal, 0)).toEqual(Vector3.splat(normal));
  });

  it('reads direction from the first live particle and preserves height relative to the CP on a subspan', () => {
    const state = new ParticleSystemState(null, null), particles = makeParticles([z(1), z(9)]);
    state.collision = ground;
    state.setControlPointValue(3, z(6));
    const current = particles.currentSpan;
    current.vectors(F.ScratchVector).set([0, 0, -4, 1, 0, 0]);
    const op = new PositionPlaceOnGround(parse({
      m_vecTraceDir: { m_nType: 'PVEC_TYPE_PARTICLE_VECTOR', m_nVectorAttribute: F.ScratchVector },
      m_nPreserveOffsetCP: 3, m_bSetPXYZOnly: true,
    }));
    op.initializeParticles(current.slice(1, 1), particles, state);
    expect(current.readVector(F.Position, 1)).toEqual(z(9));
    expect(current.readVector(F.PositionPrevious, 0)).toEqual(z(1));
    expect(current.readVector(F.PositionPrevious, 1).z).toBeCloseTo(3.1, 5);
  });

  it.each([false, true])('uses Deadlock radius push-off and checks for a blocked exit (%s)', (blocked) => {
    const state = deadlockState(), particles = makeParticles([z(10)]);
    const current = particles.currentSpan;
    current.floats(F.Radius)[0] = 4;
    let rays = 0;
    state.collision = { ...ground, traceRay(start, end) {
      if (++rays === 1) return ground.traceRay(start, end);
      expect(start.z).toBeCloseTo(0, 5);
      expect(end.z).toBeCloseTo(1, 5);
      return { hit: blocked, normal: Vector3.zero, position: end, fraction: blocked ? 0.5 : 1 };
    } };
    const op = new PositionPlaceOnGround(parse({ m_flMaxTraceLength: 20, m_flOffsetByRadiusFactor: 0.5 }));
    op.initializeParticles(current, particles, state);
    expect(rays).toBe(2);
    // Half the radius short of the hit, plus a pull-back of two and an upward push of two.
    expect(current.readVector(F.Position, 0).z).toBeCloseTo(6, 5);
    expect(current.floats(F.LifeDuration)[0]).toBe(blocked ? -1 : 1);
  });

  it('omits the radius on a collision-only miss and handles zero trace direction', () => {
    const state = deadlockState(), particles = makeParticles([z(10)]);
    const current = particles.currentSpan;
    current.floats(F.Radius)[0] = 10;
    new PositionPlaceOnGround(parse({ m_flMaxTraceLength: 4, m_flOffsetByRadiusFactor: 3, m_bOffsetonColOnly: true }))
      .initializeParticles(current, particles, state);
    expect(current.readVector(F.Position, 0).z).toBeCloseTo(6.1, 5);
    const before = current.readVector(F.Position, 0);
    new PositionPlaceOnGround(parse({ m_vecTraceDir: [0, 0, 0], m_flOffset: 4 }))
      .initializeParticles(current, particles, state);
    expect(current.readVector(F.Position, 0)).toEqual(before);
  });

  it('can trace a vector other than position and write the normal to a separate field', () => {
    const particles = makeParticles([z(3)]), state = new ParticleSystemState(null, null);
    state.collision = ground;
    const current = particles.currentSpan;
    current.vectors(F.ScratchVector).set([2, 3, 5]);
    new PositionPlaceOnGround(parse({ m_nAttribute: F.ScratchVector, m_bSetNormal: true, m_nGroundNormalAttribute: F.ScratchVector2 }))
      .initializeParticles(current, particles, state);
    expect(current.readVector(F.ScratchVector, 0)).toEqual(new Vector3(2, 3, 0));
    expect(current.readVector(F.ScratchVector2, 0)).toEqual(Vector3.unitZ);
    expect(current.readVector(F.PositionPrevious, 0)).toEqual(z(3));
  });
});
