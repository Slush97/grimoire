import { describe, expect, it } from 'vitest';
import { makeParticles, parse } from './__fixtures__/operatorFixtures';
import { BoxConstraint } from './constraints/boxConstraint';
import { ConstrainDistanceToPath } from './constraints/constrainDistanceToPath';
import { ParticleField as F } from './enums';
import { fieldMask } from './fields';
import { CreateAlongPath } from './initializers/createAlongPath';
import type { KVObject } from './kv';
import { Vector3 } from './numerics';
import { ParticleSystemSimulation } from './simulation';
import { ParticleSystemState } from './state';
import { ParticleRandom } from './utils/random';

const x = (n: number) => new Vector3(n, 0, 0);
const path = { m_nStartControlPointNumber: 2, m_nEndControlPointNumber: 4 };
const through = { ...path, m_nMidControlPointNumber: 3 };

function pathState() {
  const state = new ParticleSystemState(null, null);
  state.setControlPointValue(2, x(2));
  state.setControlPointValue(3, new Vector3(6, 8, 0));
  state.setControlPointValue(4, x(10));
  return state;
}

describe('CreateAlongPath', () => {
  it('passes through the midpoint CP, saves the path and reads sequential parameters by collection index', () => {
    const sim = new ParticleSystemSimulation({ name: 'path', format: 'vpcf66', data: { m_nBehaviorVersion: 12 } }, { loadSystem: () => null });
    const state = sim.renderState, particles = makeParticles(3);
    state.particleCount = 3;
    state.setControlPointValue(2, x(2));
    state.setControlPointValue(3, new Vector3(6, 8, 0));
    state.setControlPointValue(4, x(10));
    const op = new CreateAlongPath(parse({ m_PathParams: through, m_bSaveOffset: true, m_fT: { m_nType: 'PF_TYPE_PARTICLE_NUMBER_NORMALIZED' } }));
    op.initializeParticles(particles.currentSpan.slice(1, 2), particles, state);
    const current = particles.currentSpan;
    expect([...current.vectors(F.Position)]).toEqual([0, 0, 0, 6, 8, 0, 10, 0, 0]);
    expect(current.vectors(F.PositionPrevious)).toEqual(current.vectors(F.Position));
    expect([...current.vectors(F.HitboxOffsetPosition)]).toEqual([0, 0, 0, 0.5, 2, 4, 1, 2, 4]);
  });

  it('samples moving endpoints at spawn time without overwriting a previous-position initializer', () => {
    const particles = makeParticles(3), state = pathState();
    state.age = 1;
    state.currentStep = 0.5;
    state.updatePreviousControlPoints(0.5);
    state.setControlPointValue(4, x(18));
    state.initializedFields = fieldMask(F.PositionPrevious);
    particles.currentSpan.floats(F.CreationTime).set([0.5, 0.75, 1]);
    new CreateAlongPath(parse({ m_PathParams: path, m_fT: 0.5 })).initializeParticles(particles.currentSpan, particles, state);
    expect([...particles.currentSpan.vectors(F.Position)]).toEqual([6, 0, 0, 8, 0, 0, 10, 0, 0]);
    expect([...particles.currentSpan.vectors(F.PositionPrevious)]).toEqual(Array(9).fill(0));
  });

  it('uses an untyped or missing parameter as a uniform draw per block, before the component jitter draws', () => {
    for (const authored of [false, true]) {
      const particles = makeParticles(6), state = pathState();
      state.random.start(17);
      const config: KVObject = authored ? { m_fT: { m_flRandomMin: 0.25, m_flRandomMax: 0.75 } } : {};
      const op = new CreateAlongPath(parse({ m_PathParams: path, m_bSaveOffset: true, ...config }));
      op.initializeParticles(particles.currentSpan, particles, state);
      for (let i = 0; i < 6; i++) {
        const draw = ParticleRandom.forSample(i < 4 ? 17 : 18);
        const t = authored ? 0.25 + 0.5 * draw : draw;
        expect(particles.currentSpan.readVector(F.HitboxOffsetPosition, i).x).toBeCloseTo(t, 6);
        expect(particles.currentSpan.readVector(F.Position, i).x).toBeCloseTo(2 + 8 * t, 5);
      }
      expect(state.random.next()).toBe(ParticleRandom.forSample(17 + 2 + 6 * 3));
    }
  });

  it('selects adjacent control points before drawing independent jitter, with the modern distance taking precedence', () => {
    const state = pathState(), particles = makeParticles(3);
    state.setControlPointValue(3, x(6));
    const op = new CreateAlongPath(parse({ m_PathParams: path, m_fT: 0.5, m_bSaveOffset: true,
      m_bUseRandomCPs: true, m_flMaxDistance: 100, m_fMaxDistance: 2 }));
    op.initializeParticles(particles.currentSpan, particles, state);
    for (let i = 0; i < 3; i++) {
      const start = 2 + Math.trunc(2 * ParticleRandom.forSample(4 * i));
      const jitter = (axis: number) => 4 * ParticleRandom.forSample(4 * i + axis + 1) - 2;
      const pos = particles.currentSpan.readVector(F.Position, i);
      expect(particles.currentSpan.readVector(F.HitboxOffsetPosition, i)).toEqual(new Vector3(0.5, start, start + 1));
      expect(pos.x).toBeCloseTo(4 * (start - 1) + jitter(0), 5);
      expect(pos.y).toBeCloseTo(jitter(1), 6);
      expect(pos.z).toBeCloseTo(jitter(2), 6);
    }
  });

  it('applies authored midpoint bulge and the legacy maximum distance', () => {
    const particles = makeParticles(1), state = pathState();
    state.setControlPointOrientation(2, Vector3.unitZ);
    const op = new CreateAlongPath(parse({ m_PathParams: { ...path, m_flMidPoint: 0.25, m_nBulgeControl: 1, m_flBulge: 0.5 },
      m_flMaxDistance: 1, m_fT: 0.5 }));
    op.initializeParticles(particles.currentSpan, particles, state);
    const pos = particles.currentSpan.readVector(F.Position, 0);
    expect(pos.x).toBeCloseTo(5 + 2 * ParticleRandom.forSample(0) - 1, 5);
    expect(pos.y).toBeCloseTo(2 * ParticleRandom.forSample(1) - 1, 6);
    expect(pos.z).toBeCloseTo(2 + 2 * ParticleRandom.forSample(2) - 1, 6);
  });
});

describe('ConstrainDistanceToPath', () => {
  it('advances along the path with scaled travel time, including a zero scale, and only moves the current position', () => {
    const particles = makeParticles(4), state = pathState();
    state.age = 4;
    particles.currentSpan.floats(F.CreationTime).set([4, 3, 2, 1]);
    particles.currentSpan.floats(F.ScratchFloat).set([1, 0.5, 1, 0]);
    const op = new ConstrainDistanceToPath(parse({ m_PathParameters: path, m_flTravelTime: 4,
      m_nFieldScale: F.ScratchFloat, m_flMaxDistance0: 0 }));
    expect(op.applyConstraint(particles, 0, state)).toBe(true);
    expect([...particles.currentSpan.vectors(F.Position)]).toEqual([2, 0, 0, 6, 0, 0, 6, 0, 0, 10, 0, 0]);
    expect([...particles.currentSpan.vectors(F.PositionPrevious)]).toEqual(Array(12).fill(0));
    expect(op.applyConstraint(particles, 0, state)).toBe(false);
  });

  it('samples a manual parameter without clamping it, ignoring age and scale', () => {
    const particles = makeParticles(3), state = pathState();
    particles.currentSpan.floats(F.ScratchFloat).set([0, 0.5, 1.5]);
    const op = new ConstrainDistanceToPath(parse({ m_PathParameters: through, m_nManualTField: F.ScratchFloat,
      m_nFieldScale: F.Radius, m_flMaxDistance0: 0 }));
    op.applyConstraint(particles, 0, state);
    expect([...particles.currentSpan.vectors(F.Position)]).toEqual([2, 0, 0, 6, 8, 0, 14, -24, 0]);
  });

  it('interpolates the distance band quadratically and reuses lane limits when a later block exceeds the global maximum', () => {
    const particles = makeParticles([x(7), x(7), x(7), x(7), x(10), x(5), x(11)]);
    const state = new ParticleSystemState(null, null);
    particles.currentSpan.floats(F.ScratchFloat).set([0, 0.5, 1, 0.25, 1, 0, 0]);
    const op = new ConstrainDistanceToPath(parse({ m_nManualTField: F.ScratchFloat, m_flMaxDistance0: 2,
      m_flMaxDistanceMid: 4, m_flMaxDistance1: 8 }));
    op.applyConstraint(particles, 0, state);
    const xs = Array.from({ length: particles.count }, (_, i) => particles.currentSpan.readVector(F.Position, i).x);
    expect(xs).toEqual([2, 4.5, 7, 3.125, 2, 5, 8]);
  });

  it('applies the minimum before resolving default limits and guards zero separation', () => {
    const particles = makeParticles([x(5), x(1), x(0), x(-4)]);
    particles.currentSpan.floats(F.ScratchFloat).set([1, 0, 1, 1]);
    const op = new ConstrainDistanceToPath(parse({ m_nManualTField: F.ScratchFloat, m_fMinDistance: 2, m_flMaxDistance0: 8 }));
    expect(op.applyConstraint(particles, 0, new ParticleSystemState(null, null))).toBe(true);
    expect([...particles.currentSpan.vectors(F.Position)]).toEqual([2, 0, 0, 2, 0, 0, 0, 0, 0, -2, 0, 0]);
  });
});

describe('BoxConstraint', () => {
  it('clamps in the translated, rotated CP frame with radius, preserving previous positions', () => {
    const particles = makeParticles([new Vector3(30, 20, 3)]), state = pathState();
    state.setControlPointOrientation(4, Vector3.unitY);
    particles.currentSpan.floats(F.Radius)[0] = 1;
    const op = new BoxConstraint(parse({ m_nCP: 4, m_bLocalSpace: true, m_bAccountForRadius: true,
      m_vecMin: [-5, -3, -2], m_vecMax: [5, 3, 2] }));
    expect(op.applyConstraint(particles, 0, state)).toBe(true);
    expect(particles.currentSpan.readVector(F.Position, 0)).toEqual(new Vector3(12, 4, 1));
    expect(particles.currentSpan.readVector(F.PositionPrevious, 0)).toEqual(new Vector3(30, 20, 3));
    expect(op.applyConstraint(particles, 0, state)).toBe(false);
  });

  it.each([[false, 1], [true, 4]] as const)('resolves inverted world bounds with radius mode %s', (radius, expected) => {
    const particles = makeParticles(1), state = pathState();
    state.setControlPointValue(0, Vector3.one);
    particles.currentSpan.floats(F.Radius)[0] = 2;
    const op = new BoxConstraint(parse({ m_nCP: -1, m_bAccountForRadius: radius, m_vecMin: [2, 2, 2], m_vecMax: [1, 1, 1] }));
    op.applyConstraint(particles, 0, state);
    expect(particles.currentSpan.readVector(F.Position, 0)).toEqual(Vector3.splat(expected));
  });
});
