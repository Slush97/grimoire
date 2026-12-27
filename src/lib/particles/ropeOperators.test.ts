import { describe, expect, it } from 'vitest';
import { makeParticles, parse } from './__fixtures__/operatorFixtures';
import { writeVector } from './buffer';
import { RopeSpringConstraint } from './constraints/ropeSpringConstraint';
import { ParticleField as F } from './enums';
import { Vector3 } from './numerics';
import { PinParticleToCP } from './operators/pinParticleToCP';
import { ParticleSystemSimulation } from './simulation';
import { ParticleSystemState } from './state';

const x = (n: number) => new Vector3(n, 0, 0);
const cpInput = { m_nType: 'PF_TYPE_CONTROL_POINT_COMPONENT', m_nControlPoint: 2 };

describe('PinParticleToCP', () => {
  it('pins the selected particle to a moving local offset, interpolating by its own field and cancelling velocity', () => {
    const particles = makeParticles([x(9), Vector3.zero]), state = new ParticleSystemState(null, null);
    const current = particles.currentSpan;
    current.floats(F.ScratchFloat).set([0, 0.5]);
    const op = new PinParticleToCP(parse({ m_nControlPointNumber: 3, m_nParticleNumber: 8, m_vecOffset: [2, 0, 0],
      m_flInterpolation: { m_nType: 'PF_TYPE_PARTICLE_FLOAT', m_nScalarAttribute: F.ScratchFloat } }));
    state.setControlPointOrientation(3, Vector3.unitY);
    state.setControlPointValue(3, x(4));
    op.operate(particles, 0.1, state);
    expect(current.readVector(F.Position, 1)).toEqual(new Vector3(2, 1, 0));
    state.setControlPointValue(3, new Vector3(8, 3, 0));
    op.operate(particles, 0.1, state);
    expect(current.readVector(F.Position, 1)).toEqual(new Vector3(5, 3, 0));
    expect(current.readVector(F.PositionPrevious, 1)).toEqual(current.readVector(F.Position, 1));
    expect(current.readVector(F.Position, 0)).toEqual(x(9));
    expect([...current.floats(F.ForceScale)]).toEqual([1, 0]);
  });

  it('releases a numbered particle when its index changes or becomes -1 and supports world-space offsets', () => {
    const particles = makeParticles(2), state = new ParticleSystemState(null, null);
    state.setControlPointOrientation(0, Vector3.unitY);
    const op = new PinParticleToCP(parse({ m_nParticleSelection: 'PARTICLE_SELECTION_NUMBER',
      m_nParticleNumber: cpInput, m_vecOffset: [2, 0, 0], m_bOffsetLocal: false }));
    const forces = particles.currentSpan.floats(F.ForceScale);
    op.operate(particles, 0.1, state);
    expect([...forces]).toEqual([0, 1]);
    expect(particles.currentSpan.readVector(F.Position, 0)).toEqual(x(2));
    state.setControlPointValue(2, x(1));
    op.operate(particles, 0.1, state);
    expect([...forces]).toEqual([1, 0]);
    state.setControlPointValue(2, x(-1));
    op.operate(particles, 0.1, state);
    expect([...forces]).toEqual([1, 1]);
    op.operate(makeParticles(0), 0, state);
  });

  it('finds the old last particle by id after compaction and restores its initial velocity in the rotated frame', () => {
    const state = new ParticleSystemState(null, null), particles = makeParticles([x(3), x(4), x(2)]);
    state.previousStep = 0.25;
    writeVector(particles.initialSpan.vectors(F.PositionPrevious), 2, x(1));
    state.setControlPointValue(0, x(10));
    const op = new PinParticleToCP(parse({ m_nParticleSelection: 'PARTICLE_SELECTION_LAST', m_bRetainInitialVelocity: true }));
    op.operate(particles, 0.125, state);
    particles.kill(0);
    particles.pruneExpired();
    state.setControlPointOrientation(0, Vector3.unitY);
    op.operate(particles, 0.125, state);
    const current = particles.currentSpan;
    expect([...current.integers(F.ParticleId)]).toEqual([2, 1]);
    expect([...current.floats(F.ForceScale)]).toEqual([1, 0]);
    expect(current.readVector(F.PositionPrevious, 0)).toEqual(new Vector3(10, -0.5, 0));
    expect(current.readVector(F.PositionPrevious, 1)).toEqual(x(10));
  });

  it.each([
    ['NEIGHBOR', 'FIRST', 0, 1], ['NEIGHBOR', 'LAST', 3, 2],
    ['FARTHEST', 'FIRST', 0, 3], ['FARTHEST', 'LAST', 3, 0],
    ['FIRST', 'LAST', 3, 0], ['LAST', 'FIRST', 0, 3],
  ] as const)('breaks on %s stretch for %s only above the captured ratio', (mode, selection, pinned, reference) => {
    const state = new ParticleSystemState(null, null), particles = makeParticles([x(0), x(1), x(2), x(3)]);
    state.setControlPointValue(0, x(pinned));
    const op = new PinParticleToCP(parse({ m_nParticleSelection: 'PARTICLE_SELECTION_' + selection,
      m_nPinBreakType: 'PARTICLE_PIN_DISTANCE_' + mode, m_flBreakDistance: 2 }));
    const forces = particles.currentSpan.floats(F.ForceScale);
    const stretch = (ratio: number) => {
      writeVector(particles.currentSpan.vectors(F.Position), reference, x(pinned + ratio * (reference - pinned)));
      op.operate(particles, 0.1, state);
      return forces[pinned];
    };
    expect(stretch(2)).toBe(0);
    expect(stretch(2.01)).toBe(1);
    expect(stretch(1)).toBe(1);
    op.restart();
    expect(stretch(1)).toBe(0);
  });

  it.each([['CP', 1], ['CP_PAIR_EITHER', 1], ['CP_PAIR_BOTH', 0]] as const)('evaluates %s from its original CP separations', (mode, firstBreak) => {
    const particles = makeParticles(1), state = new ParticleSystemState(null, null);
    state.setControlPointValue(1, x(2));
    state.setControlPointValue(2, x(-2));
    const op = new PinParticleToCP(parse({ m_nPinBreakType: 'PARTICLE_PIN_DISTANCE_' + mode,
      m_nBreakControlPointNumber: 1, m_nBreakControlPointNumber2: 2, m_flBreakDistance: 1.5 }));
    op.operate(particles, 0.1, state);
    state.setControlPointValue(1, x(4));
    op.operate(particles, 0.1, state);
    expect(particles.currentSpan.floats(F.ForceScale)[0]).toBe(firstBreak);
    state.setControlPointValue(2, x(-4));
    op.operate(particles, 0.1, state);
    expect(particles.currentSpan.floats(F.ForceScale)[0]).toBe(1);
  });

  it('keeps zero separation pinned until it grows and disables stretch tests at -1', () => {
    for (const limit of [-1, 2]) {
      const state = new ParticleSystemState(null, null), particles = makeParticles(2);
      const op = new PinParticleToCP(parse({ m_nPinBreakType: 'PARTICLE_PIN_DISTANCE_NEIGHBOR', m_flBreakDistance: limit }));
      op.operate(particles, 0, state);
      expect(particles.currentSpan.floats(F.ForceScale)[0]).toBe(0);
      writeVector(particles.currentSpan.vectors(F.Position), 1, x(1));
      op.operate(particles, 0, state);
      expect(particles.currentSpan.floats(F.ForceScale)[0]).toBe(limit === -1 ? 0 : 1);
    }
  });

  it('breaks on movement speed, including a move during a zero-length step', () => {
    const state = new ParticleSystemState(null, null), particles = makeParticles(1);
    const op = new PinParticleToCP(parse({ m_nPinBreakType: 'PARTICLE_PIN_SPEED', m_flBreakSpeed: 8 }));
    state.setControlPointValue(0, x(3));
    state.updatePreviousControlPoints(0.125);
    op.operate(particles, 0, state);
    state.setControlPointValue(0, x(4));
    op.operate(particles, 0.125, state);
    expect(particles.currentSpan.readVector(F.Position, 0)).toEqual(x(4));
    op.operate(particles, 0, state);
    expect(particles.currentSpan.floats(F.ForceScale)[0]).toBe(1);
  });

  it.each([
    ['PARTICLE_PIN_COLLECTION_AGE', 1, 1.1],
    ['PARTICLE_PIN_FLOAT_VALUE', 0.99, 1],
    ['PARTICLE_PIN_DISTANCE_CENTER', 1, 2],
  ] as const)('respects the break boundary of %s', (mode, before, after) => {
    const particles = makeParticles([x(1)]), state = new ParticleSystemState(null, null);
    const op = new PinParticleToCP(parse({ m_nPinBreakType: mode, m_flAge: 1, m_flBreakValue: cpInput }));
    const step = (value: number) => {
      state.age = value;
      state.setControlPointValue(2, x(value));
      writeVector(particles.currentSpan.vectors(F.Position), 0, x(value));
      op.operate(particles, 0.1, state);
      return particles.currentSpan.floats(F.ForceScale)[0];
    };
    expect(step(before)).toBe(0);
    expect(step(after)).toBe(1);
  });
});

describe('RopeSpringConstraint', () => {
  const tight = { m_flMinDistance: 1, m_flMaxDistance: 1, m_flAdjustmentScale: 16 };

  it('keeps moving endpoints pinned during gravity and repeated relaxation passes in the registered simulation', () => {
    const sim = new ParticleSystemSimulation({
      name: 'rope', format: 'vpcf66', data: {
        _class: 'CParticleSystemDefinition', m_nBehaviorVersion: 12, m_nInitialParticles: 3, m_nMaxParticles: 3,
        m_PreEmissionOperators: [{ _class: 'C_OP_SetCPOrientationToPointAtCP' }],
        m_Initializers: [{ _class: 'C_INIT_CreateAlongPath', m_PathParams: { m_nEndControlPointNumber: 1 },
          m_fT: { m_nType: 'PF_TYPE_PARTICLE_NUMBER_NORMALIZED' } }],
        m_Operators: [
          { _class: 'C_OP_PinParticleToCP' },
          { _class: 'C_OP_PinParticleToCP', m_nControlPointNumber: 1, m_nParticleSelection: 'PARTICLE_SELECTION_LAST' },
          { _class: 'C_OP_BasicMovement', m_Gravity: [0, 0, -256], m_fDrag: 0.1, m_nMaxConstraintPasses: 4 },
        ],
        m_Constraints: [{ _class: 'C_OP_RopeSpringConstraint', ...tight, m_flInitialRestingLength: 4 }],
      },
    }, { loadSystem: () => null });
    sim.start();
    for (let i = 0; i < 32; i++) {
      const start = x(i / 32), end = x(8 + i / 32);
      sim.getControlPoint(0).position = start;
      sim.getControlPoint(1).position = end;
      sim.update(1 / 64, (i + 1) / 64);
      const current = sim.currentParticles;
      expect(current.readVector(F.Position, 0)).toEqual(start);
      expect(current.readVector(F.Position, 2)).toEqual(end);
      expect(current.readVector(F.Position, 1).z).toBeLessThan(0);
      expect(current.readVectors(F.Position).every(Number.isFinite)).toBe(true);
    }
    expect(sim.diagnostics.entries).toEqual([]);
  });

  it('captures total spawn length divided by particle count before the large-step gate and recaptures on restart', () => {
    const particles = makeParticles([x(0), x(6)]), state = new ParticleSystemState(null, null);
    const op = new RopeSpringConstraint(parse(tight));
    particles.currentSpan.floats(F.ForceScale)[0] = 0;
    expect(op.applyConstraint(particles, 0.125, state)).toBe(true);
    expect(particles.currentSpan.readVector(F.Position, 1)).toEqual(x(6));
    writeVector(particles.initialSpan.vectors(F.Position), 1, x(10));
    op.applyConstraint(particles, 1 / 16, state);
    expect(particles.currentSpan.readVector(F.Position, 1)).toEqual(x(3));
    op.restart();
    op.applyConstraint(particles, 1 / 16, state);
    expect(particles.currentSpan.readVector(F.Position, 1)).toEqual(x(5));
    expect(particles.currentSpan.readVector(F.PositionPrevious, 1)).toEqual(x(6));
  });

  it('updates adjacent pairs in order, splits the correction between free endpoints and converges', () => {
    const state = new ParticleSystemState(null, null), particles = makeParticles([x(0), x(8), x(16)]);
    const op = new RopeSpringConstraint(parse({ ...tight, m_flInitialRestingLength: 2, m_flRestLength: 2 }));
    const positions = particles.currentSpan.vectors(F.Position);
    op.applyConstraint(particles, 1 / 16, state);
    expect([positions[0], positions[3], positions[6]]).toEqual([2, 9, 13]);
    for (let i = 0; i < 48; i++) op.applyConstraint(particles, 1 / 32, state);
    expect(positions[0]).toBeCloseTo(4, 4);
    expect(positions[3]).toBeCloseTo(8, 4);
    expect(positions[6]).toBeCloseTo(12, 4);
  });

  it('reevaluates nonnegative lengths, remembers the last explicit value and respects the slack band', () => {
    const particles = makeParticles([x(0), x(8)]), state = new ParticleSystemState(null, null);
    const op = new RopeSpringConstraint(parse({ m_flInitialRestingLength: cpInput,
      m_flMinDistance: 0.5, m_flMaxDistance: 1.5, m_flAdjustmentScale: 16 }));
    particles.currentSpan.floats(F.ForceScale)[1] = 0;
    const solve = (value: number) => {
      state.setControlPointValue(2, x(value));
      op.applyConstraint(particles, 1 / 16, state);
      return particles.currentSpan.readVector(F.Position, 0).x;
    };
    expect(solve(4)).toBeCloseTo(2);
    expect(solve(5)).toBeCloseTo(2);
    expect(solve(16)).toBeCloseTo(0);
    writeVector(particles.currentSpan.vectors(F.Position), 0, x(6));
    expect(solve(-1)).toBeCloseTo(0);
    expect(solve(0)).toBeCloseTo(8);
  });

  it('leaves two pinned ends alone and keeps coincident or tiny segments finite', () => {
    const state = new ParticleSystemState(null, null), particles = makeParticles([x(0), x(9), x(9), x(9)]);
    const op = new RopeSpringConstraint(parse({ ...tight, m_flInitialRestingLength: 2 }));
    particles.currentSpan.floats(F.ForceScale).set([0, 0, 1, 1]);
    op.applyConstraint(particles, 1 / 16, state);
    expect([...particles.currentSpan.vectors(F.Position)]).toEqual([0, 0, 0, 9, 0, 0, 9, 0, 0, 9, 0, 0]);
    const tiny = makeParticles([x(0), x(1e-10)]);
    op.applyConstraint(tiny, 1 / 16, state);
    expect(tiny.currentSpan.vectors(F.Position).every(Number.isFinite)).toBe(true);
    expect(tiny.currentSpan.readVector(F.Position, 1).x).toBeCloseTo(1e-10 / 2 ** -23, 7);
  });
});
