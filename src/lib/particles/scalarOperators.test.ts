import { describe, expect, it } from 'vitest';
import { makeParticles, parse } from './__fixtures__/operatorFixtures';
import { NO_COLLISION } from './collision';
import { ParticleField as F } from './enums';
import { InitFloatCollection } from './initializers/initFloatCollection';
import { RemapParticleCountToScalar } from './initializers/remapParticleCountToScalar';
import { Vector3 } from './numerics';
import { DistanceBetweenTransforms } from './operators/distanceBetweenTransforms';
import { EndCapDecay } from './operators/endCapDecay';
import { OscillateScalar } from './operators/oscillateScalar';
import { RampScalarLinear } from './operators/rampScalarLinear';
import { RampScalarSpline } from './operators/rampScalarSpline';
import { ParticleSystemState } from './state';
import { ParticleRandom } from './utils/random';

const window = { m_flStartTime_min: 0.25, m_flStartTime_max: 0.25, m_flEndTime_min: 0.75, m_flEndTime_max: 0.75 };
const rate = { m_RateMin: 8, m_RateMax: 8 };

describe('randomized scalar ramps', () => {
  it.each([RampScalarLinear, RampScalarSpline])('%s keeps reversed rate bounds and samples windows by id at offsets 11 and 12', (Ramp) => {
    const particles = makeParticles(5), state = new ParticleSystemState(null, null);
    state.random.start(2);
    state.random.advanceOperatorOffset();
    const ids = [6, 0, 1, 10, 6];
    particles.currentSpan.integers(F.ParticleId).set(ids);
    particles.time = 0.5;
    const op = new Ramp(parse({
      m_RateMin: 6, m_RateMax: 2, m_flStartTime_min: 0.1, m_flStartTime_max: 0.8,
      m_flEndTime_min: 0.2, m_flEndTime_max: 1,
    }));
    op.operate(particles, 0.25, state, 0.5);
    const values = particles.currentSpan.floats(F.Radius);
    expect(values.some(v => v === 0)).toBe(true);
    expect(values.some(v => v > 0)).toBe(true);
    ids.forEach((id, i) => {
      const slot = 2 + 17 + id;
      const start = 0.1 + 0.7 * ParticleRandom.forSample(slot + 11);
      const end = 0.2 + 0.8 * ParticleRandom.forSample(slot + 12);
      const fraction = Ramp === RampScalarLinear ? 1 : (0.5 - start) / (end - start + 2 ** -23);
      const delta = (6 - 4 * ParticleRandom.forSample(slot)) * 0.125 * fraction;
      expect(values[i]).toBeCloseTo(0.5 < start || 0.5 >= end ? 0 : delta, 5);
    });
    expect(state.random.next()).toBe(ParticleRandom.forSample(2));
  });

  it('uses an inclusive start, exclusive end and either seconds or normalized age', () => {
    const particles = makeParticles(5), state = new ParticleSystemState(null, null);
    particles.time = 1.5;
    particles.currentSpan.floats(F.CreationTime).set([1.25, 1, 0.75, 0.5, 0]);
    particles.currentSpan.floats(F.LifeDuration).fill(2);
    const values = particles.currentSpan.floats(F.Radius);
    new RampScalarLinear(parse({ ...rate, ...window })).operate(particles, 0.25, state, 0.5);
    expect([...values]).toEqual([0, 1, 1, 1, 0]);
    values.fill(0);
    new RampScalarLinear(parse({ ...rate, ...window, m_bProportionalOp: false })).operate(particles, 0.25, state, 0.5);
    expect([...values]).toEqual([1, 1, 0, 0, 0]);
  });

  it('skips the default linear window even past death, but excludes nonpositive lifetimes and clamps the field', () => {
    const particles = makeParticles(3), state = new ParticleSystemState(null, null);
    particles.time = 2;
    particles.currentSpan.floats(F.LifeDuration).set([1, 0, -1]);
    new RampScalarLinear(parse({ ...rate, m_nField: F.Alpha })).operate(particles, 1, state, 1);
    expect([...particles.currentSpan.floats(F.Alpha)]).toEqual([1, 0, 0]);
    particles.currentSpan.floats(F.Radius).fill(1);
    new RampScalarLinear(parse({ m_RateMin: -2, m_RateMax: -2 })).operate(particles, 1, state, 1);
    expect([...particles.currentSpan.floats(F.Radius)]).toEqual([0, 1, 1]);
  });

  it('folds ease-out around the midpoint before bias and respects the raw time window', () => {
    const particles = makeParticles(5), state = new ParticleSystemState(null, null);
    particles.time = 1;
    particles.currentSpan.floats(F.LifeDuration).fill(4);
    particles.currentSpan.floats(F.CreationTime).set([0.75, 0.625, 0.5, 0.375, 0.25]);
    const op = new RampScalarSpline(parse({ ...rate, ...window, m_bProportionalOp: false, m_bEaseOut: true, m_flBias: 0.25 }));
    op.operate(particles, 0.25, state, 0.5);
    const values = particles.currentSpan.floats(F.Radius);
    [0, 0.25, 1, 0.25, 0].forEach((v, i) => expect(values[i]).toBeCloseTo(v, 5));
    const before = values.slice();
    new RampScalarSpline(parse({ ...rate, m_flBias: 0 })).operate(particles, 1, state, 1);
    expect(values).toEqual(before);
  });

  it('divides by the actual positive lifetime for splines and floors it at 0.0001 for linear ramps', () => {
    const particles = makeParticles(3), state = new ParticleSystemState(null, null);
    particles.currentSpan.floats(F.LifeDuration).set([0.00001, 0, -1]);
    particles.time = 0.000005;
    new RampScalarLinear(parse({ ...rate, ...window })).operate(particles, 1, state, 1);
    const values = particles.currentSpan.floats(F.Radius);
    expect([...values]).toEqual([0, 0, 0]);
    new RampScalarSpline(parse({ ...rate, ...window })).operate(particles, 0.25, state, 0.5);
    expect(values[0]).toBeCloseTo(0.5, 6);
    expect([...values.slice(1)]).toEqual([0, 0]);
  });
});

describe('OscillateScalar', () => {
  it('samples frequency and amplitude in order, adding the phase offset after age scaling', () => {
    const particles = makeParticles(3), state = new ParticleSystemState(null, null);
    particles.time = 0.25;
    const ids = [2, 0, 2];
    particles.currentSpan.integers(F.ParticleId).set(ids);
    const op = new OscillateScalar(parse({
      m_nField: F.Roll, m_FrequencyMin: 1, m_FrequencyMax: 2, m_RateMin: 2, m_RateMax: 6,
      m_flOscMult: 1, m_flOscAdd: 0.25,
    }));
    op.operate(particles, 0.5, state, 0.5);
    ids.forEach((id, i) => {
      const phase = 0.25 * (1 + ParticleRandom.forSample(id)) + 0.25;
      const amplitude = 2 + 4 * ParticleRandom.forSample(id + 1);
      expect(particles.currentSpan.floats(F.Roll)[i]).toBeCloseTo(4 * phase * (1 - phase) * amplitude * 0.25, 6);
    });
  });

  it('uses system phase independently of the window, clamps only alpha and skips expired windows', () => {
    const particles = makeParticles(4), state = new ParticleSystemState(null, null);
    particles.time = 0.75;
    state.age = 0.25;
    particles.currentSpan.floats(F.CreationTime).set([0.5, 0.25, 0, 0.5]);
    particles.currentSpan.floats(F.LifeDuration).set([2, 2, 2, 0]);
    const input = { ...rate, ...window, m_bProportional: false, m_bProportionalOp: false,
      m_FrequencyMin: 2, m_FrequencyMax: 2, m_flOscMult: 1, m_flOscAdd: 0.5 };
    for (const field of [F.Alpha, F.AlphaAlternate, F.Radius]) {
      const values = particles.currentSpan.floats(field).fill(1);
      new OscillateScalar(parse({ ...input, m_nField: field })).operate(particles, 0.25, state, 1);
      const min = field === F.Radius ? -1 : 0;
      expect([...values]).toEqual([min, min, 1, 1]);
    }
  });
});

describe('DistanceBetweenTransforms', () => {
  const transforms = { m_TransformStart: { m_nControlPoint: 2 }, m_TransformEnd: { m_nControlPoint: 3 } };

  it('remaps the linear distance per particle, then applies set method and strength', () => {
    const particles = makeParticles(3), state = new ParticleSystemState(null, null);
    state.setControlPointValue(2, new Vector3(1, 2, 3));
    state.setControlPointValue(3, new Vector3(4, 6, 3));
    particles.currentSpan.floats(F.Radius).fill(2);
    particles.initialSpan.floats(F.Radius).fill(12);
    particles.currentSpan.floats(F.ScratchFloat).set([10, 5, 2]);
    const op = new DistanceBetweenTransforms(parse({ ...transforms,
      m_flInputMax: { m_nType: 'PF_TYPE_PARTICLE_FLOAT', m_nScalarAttribute: F.ScratchFloat },
      m_nSetMethod: 'PARTICLE_SET_SCALE_INITIAL_VALUE' }));
    op.operate(particles, 0, state, 0.5);
    expect([...particles.currentSpan.floats(F.Radius)]).toEqual([4, 7, 7]);
  });

  it('scales a blocked trace, preserves its original length on a miss and handles coincident inputs', () => {
    const particles = makeParticles(1), state = new ParticleSystemState(null, null);
    state.setControlPointValue(3, new Vector3(8, 0, 0));
    state.collision = { ...NO_COLLISION, hasGeometry: true, traceRay: (start, end) => {
      expect(start).toEqual(Vector3.zero);
      expect(end).toEqual(new Vector3(4, 0, 0));
      return { hit: true, fraction: 0.25, position: Vector3.unitX, normal: Vector3.unitX.negate() };
    } };
    const op = new DistanceBetweenTransforms(parse({ ...transforms, m_flInputMax: 8, m_bLOS: true, m_flMaxTraceLength: 4, m_flLOSScale: 0.5 }));
    const values = particles.currentSpan.floats(F.Radius);
    op.operate(particles, 0, state, 1);
    expect(values[0]).toBe(0.125);
    state.collision = NO_COLLISION;
    op.operate(particles, 0, state, 1);
    expect(values[0]).toBe(1);
    state.setControlPointValue(3, Vector3.zero);
    op.operate(particles, 0, state, 1);
    expect(values[0]).toBe(0);
  });
});

describe('collection inputs and count remapping', () => {
  it('draws one value for each initializer call, including a partial tail, and leaves angles in input units', () => {
    const particles = makeParticles(18), state = new ParticleSystemState(null, null);
    const op = new InitFloatCollection(parse({ m_nOutputField: F.Roll,
      m_InputValue: { m_nType: 'PF_TYPE_RANDOM_UNIFORM', m_nRandomMode: 'PF_RANDOM_MODE_VARYING', m_flRandomMax: 180 } }));
    op.initializeParticles(particles.currentSpan, particles, state);
    const values = particles.currentSpan.floats(F.Roll);
    expect([...values.slice(0, 16)]).toEqual(Array(16).fill(Math.fround(180 * ParticleRandom.forSample(0))));
    expect([...values.slice(16)]).toEqual(Array(2).fill(Math.fround(180 * ParticleRandom.forSample(1))));
    expect(state.random.next()).toBe(ParticleRandom.forSample(2));
  });

  it('continues counting across calls, wraps inclusively, scales the existing value and restarts at zero', () => {
    const particles = makeParticles(6), state = new ParticleSystemState(null, null);
    const op = new RemapParticleCountToScalar(parse({ m_nInputMax: 2, m_bWrap: true, m_bScaleInitialRange: true }));
    const values = particles.currentSpan.floats(F.Radius).fill(8);
    op.initializeParticles(particles.currentSpan.slice(0, 2), particles, state);
    op.initializeParticles(particles.currentSpan.slice(2, 3), particles, state);
    op.restart();
    op.initializeParticles(particles.currentSpan.slice(5, 1), particles, state);
    expect([...values]).toEqual([0, 4, 8, 0, 4, 0]);
  });

  it('mirrors a range about the live count, scales its endpoints and writes truncated integer bits', () => {
    const particles = makeParticles(7), state = new ParticleSystemState(null, null);
    state.setControlPointValue(5, new Vector3(0, 2, 0));
    const op = new RemapParticleCountToScalar(parse({ m_nInputMin: 3, m_nInputMax: 5, m_bInvert: true, m_bActiveRange: true,
      m_nScaleControlPoint: 5, m_nScaleControlPointField: 1, m_nFieldOutput: F.HitboxIndex, m_flOutputMin: 1, m_flOutputMax: 8 }));
    const values = particles.currentSpan.integers(F.HitboxIndex).fill(-1);
    op.initializeParticles(particles.currentSpan, particles, state);
    expect([...values]).toEqual([-1, -1, 1, 2, 4, 6, 8]);
  });

  it('clamps the endpoints of an alpha range before biasing the remapped output', () => {
    const particles = makeParticles(3), state = new ParticleSystemState(null, null);
    const op = new RemapParticleCountToScalar(parse({ m_nFieldOutput: F.Alpha, m_nInputMax: 2, m_flOutputMin: -3, m_flOutputMax: 2, m_flRemapBias: 0.25 }));
    op.initializeParticles(particles.currentSpan, particles, state);
    expect([...particles.currentSpan.floats(F.Alpha)]).toEqual([0, 0.25, 1]);
  });
});

describe('EndCapDecay', () => {
  it('only kills in the endcap and compares against elapsed endcap time minus the start age', () => {
    const particles = makeParticles(4), state = new ParticleSystemState(null, null);
    const op = new EndCapDecay(parse());
    state.age = 2.25;
    particles.currentSpan.floats(F.LifeDuration).set([0, 0.25, 0.5, -1]);
    op.operate(particles, 0, state);
    expect(particles.hasKills).toBe(false);
    state.inEndCap = true;
    state.endCapStartAge = 1;
    op.operate(particles, 0, state);
    expect(particles.sortKills()).toEqual([0, 1, 3]);
  });
});
