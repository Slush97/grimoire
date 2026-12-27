import { describe, expect, it } from 'vitest';
import { makeParticles, parse } from './__fixtures__/operatorFixtures';
import { ParticleField as F } from './enums';
import { Orient2DRelToCP } from './initializers/orient2DRelToCP';
import type { KVObject } from './kv';
import { Vector3, cross } from './numerics';
import { RemapCrossProductOfTwoVectorsToVector } from './operators/remapCrossProductOfTwoVectorsToVector';
import { ControlPointToRadialScreenSpace } from './preEmission/controlPointToRadialScreenSpace';
import { RepeatedTriggerChildGroup } from './preEmission/repeatedTriggerChildGroup';
import { SetCPOrientationToPointAtCP } from './preEmission/setCPOrientationToPointAtCP';
import { ParticleSystemSimulation } from './simulation';
import { ParticleSystemState } from './state';

function expectVector(actual: Vector3, expected: Vector3) {
  expect(actual.x).toBeCloseTo(expected.x, 6);
  expect(actual.y).toBeCloseTo(expected.y, 6);
  expect(actual.z).toBeCloseTo(expected.z, 6);
}

describe('SetCPOrientationToPointAtCP', () => {
  it('ignores height, points away and slerps from the existing orientation on each step', () => {
    const state = new ParticleSystemState(null, null), child = new ParticleSystemState(state, null);
    const output = state.getControlPoint(3);
    output.position = new Vector3(2, 3, 8);
    state.setControlPointValue(5, new Vector3(2, -3, -11));
    const op = new SetCPOrientationToPointAtCP(parse({
      m_nInputCP: 5, m_nOutputCP: 3, m_b2DOrientation: true, m_bPointAway: true, m_flInterpolation: 0.5,
    }));
    op.operate(state);
    expectVector(output.forward, new Vector3(Math.SQRT1_2, Math.SQRT1_2, 0));
    op.operate(state);
    expectVector(output.forward, new Vector3(Math.cos(3 * Math.PI / 8), Math.sin(3 * Math.PI / 8), 0));
    expect(child.getControlPoint(3).left).toEqual(output.left);
    expect(output.position).toEqual(new Vector3(2, 3, 8));
    expect(state.getControlPoint(5).position.z).toBe(-11);
  });

  it.each([
    [Vector3.zero, false, Vector3.unitZ, Vector3.unitY],
    [new Vector3(1e-6, 0, 0), true, Vector3.unitZ, Vector3.unitX],
    [Vector3.unitZ, true, Vector3.unitZ, Vector3.unitX],
    [Vector3.unitZ.negate(), true, Vector3.unitZ.negate(), Vector3.unitX.negate()],
    [Vector3.unitZ.negate(), false, Vector3.unitZ.negate(), Vector3.unitY],
  ] as const)('builds an orthonormal frame for %s, avoid singularity %s', (target, avoid, forward, left) => {
    const state = new ParticleSystemState(null, null);
    state.setControlPointValue(1, target);
    new SetCPOrientationToPointAtCP(parse({ m_bAvoidSingularity: avoid })).operate(state);
    const cp = state.getControlPoint(0);
    expectVector(cp.forward, forward);
    expectVector(cp.left, left);
    expectVector(cp.up, cross(forward, left));
  });

  it('leaves a self-reference untouched, including its interpolation input', () => {
    const state = new ParticleSystemState(null, null);
    const op = new SetCPOrientationToPointAtCP(parse({ m_nInputCP: 0,
      m_flInterpolation: { m_nType: 'PF_TYPE_RANDOM_UNIFORM', m_nRandomMode: 'PF_RANDOM_MODE_VARYING' } }));
    op.operate(state);
    expect(state.getControlPoint(0).isWritten).toBe(false);
    expect(state.random.next()).toBe(state.random.drawn(0));
  });
});

describe('particle and screen direction', () => {
  it('takes the XY heading relative to the selected CP, adds pi and the degree offset, and skips coincident XY', () => {
    const state = new ParticleSystemState(null, null);
    state.setControlPointValue(2, new Vector3(1, 1, 2));
    const particles = makeParticles([Vector3.zero, new Vector3(1, 1, 25), new Vector3(2, 1, 3), new Vector3(1, 0, 0)]);
    const yaw = particles.currentSpan.floats(F.Yaw).fill(7);
    new Orient2DRelToCP(parse({ m_nCP: 2, m_flRotOffset: 90, m_nFieldOutput: F.Yaw }))
      .initializeParticles(particles.currentSpan.slice(1, 3), particles, state);
    expect([...yaw.slice(0, 2)]).toEqual([7, 7]);
    expect(yaw[2]).toBeCloseTo(1.5 * Math.PI, 6);
    expect(yaw[3]).toBeCloseTo(Math.PI, 6);
  });

  it.each([false, true])('crosses scaled vector attributes before writing an aliased output, normalize %s', (normalize) => {
    const particles = makeParticles([Vector3.unitX, Vector3.unitZ, Vector3.zero]);
    particles.currentSpan.vectors(F.Normal).set([0, 3, 0, 0, 0, 3, 0, 1, 0]);
    const op = new RemapCrossProductOfTwoVectorsToVector(parse({
      m_InputVec1: { m_nType: 'PVEC_TYPE_PARTICLE_VECTOR', m_nVectorAttribute: F.Position, m_vVectorAttributeScale: [2, 1, 1] },
      m_InputVec2: { m_nType: 'PVEC_TYPE_PARTICLE_VECTOR', m_nVectorAttribute: F.Normal }, m_bNormalize: normalize,
    }));
    op.operate(particles, 0, new ParticleSystemState(null, null));
    expectVector(particles.currentSpan.readVector(F.Position, 0), Vector3.unitZ.scale(normalize ? 1 : 6));
    expectVector(particles.currentSpan.readVector(F.Position, 1), Vector3.zero);
    expectVector(particles.currentSpan.readVector(F.Position, 2), Vector3.zero);
  });

  it('uses the +X fallback view, writes the angle to one component and handles the view axis', () => {
    const state = new ParticleSystemState(null, null);
    state.setControlPointValue(2, new Vector3(-12, 3, 4));
    state.setControlPointValue(1, Vector3.one);
    const op = new ControlPointToRadialScreenSpace(parse({ m_nCPIn: 2, m_nCPOutField: 1 }));
    op.operate(state);
    expectVector(state.getControlPoint(1).position, new Vector3(1, Math.atan2(4, 3), 1));
    expectVector(state.getControlPoint(4).position, new Vector3(6, 8, -12 / 13));
    state.setControlPointValue(2, Vector3.unitX);
    op.operate(state);
    expectVector(state.getControlPoint(4).position, Vector3.unitZ);
    new ControlPointToRadialScreenSpace(parse({ m_nCPOutField: -1 })).operate(state);
    expectVector(state.getControlPoint(4).position, Vector3.unitZ);
  });
});

function childGroup(trigger?: KVObject) {
  const definition = (name: string, data: KVObject) => ({
    name, data: { _class: 'CParticleSystemDefinition', m_nBehaviorVersion: 12, m_nMaxParticles: 8, ...data }, format: 'vpcf66',
  });
  return new ParticleSystemSimulation(definition('parent', {
    m_PreEmissionOperators: trigger ? [{ _class: 'C_OP_RepeatedTriggerChildGroup', ...trigger }] : [],
    m_Children: ['first', 'other', 'second'].map(m_ChildRef => ({ m_ChildRef })),
  }), { loadSystem: name => definition(name, {
    m_nGroupID: name === 'other' ? 2 : 1, m_flConstantLifespan: 0.04,
    m_Emitters: [{ _class: 'C_OP_InstantaneousEmitter', m_nParticlesToEmit: 1 }], m_Operators: [{ _class: 'C_OP_Decay' }],
  }) });
}

describe('RepeatedTriggerChildGroup', () => {
  it('reuses finished children, applies cooldown after size + 1 successful fires and reproduces a seeded replay', () => {
    const sim = childGroup({ m_flClusterRefireTime: 0.125, m_flClusterSize: 1, m_flClusterCooldown: 0.25 });
    sim.pinRandomSeed(73);
    sim.seedRandom(73);
    sim.start();
    const run = () => {
      const births: [number, string][] = [];
      const counts = sim.children.map(() => 0);
      for (let i = 0; i < 48; i++) {
        sim.update(1 / 64, (i + 1) / 64);
        sim.children.forEach((child, index) => {
          const live = child.currentParticles.length;
          if (live > counts[index]) births.push([i, child.name]);
          counts[index] = live;
        });
      }
      return births;
    };
    const first = run();
    expect(first.filter(([, name]) => name === 'other')).toEqual([[0, 'other']]);
    // The first fire is at age zero, before update 0 advances the clock to 1/64.
    expect(first.filter(([, name]) => name !== 'other').map(([i]) => i)).toEqual([0, 7, 31, 39]);
    expect(sim.diagnostics.entries).toEqual([]);
    sim.replay();
    expect(run()).toEqual(first);
    sim.restart();
    expect(sim.children.filter(child => child.groupId === 1).every(child => child.renderState.age < 0)).toBe(true);
  });

  it('consumes an empty interval, limits candidates by parent particle count and honors emission stop', () => {
    const sim = childGroup(), state = sim.renderState;
    const op = new RepeatedTriggerChildGroup(parse({ m_flClusterRefireTime: 0.5, m_bLimitChildCount: true }));
    op.initialize(state);
    op.operate(state);
    state.particleCount = 1;
    state.age = 0.25;
    op.operate(state);
    expect(sim.children[0].renderState.age).toBeLessThan(0);
    state.age = 0.5;
    op.operate(state);
    expect(sim.children[0].renderState.age).toBe(0);
    expect(sim.children[2].renderState.age).toBeLessThan(0);
    state.emissionStopped = true;
    state.age = 1;
    op.operate(state);
    expect(sim.children[2].renderState.age).toBeLessThan(0);
    state.emissionStopped = false;
    op.operate(state);
    expect(sim.children[2].renderState.age).toBe(0);
  });
});

it('reproduces randomized spawn positions and scalar ramps in both parent and child on a pinned replay', () => {
  // Batches of 16 or more draw sphere positions from the four-lane stream. Ramps use the id table.
  const common: KVObject = {
    _class: 'CParticleSystemDefinition', m_nBehaviorVersion: 12, m_nInitialParticles: 20, m_nMaxParticles: 20,
    m_Initializers: [
      { _class: 'C_INIT_CreateWithinSphereTransform', m_fRadiusMax: 8 },
      { _class: 'C_INIT_InitFloatCollection', m_InputValue: 1 },
    ],
    m_Operators: [{ _class: 'C_OP_RampScalarLinear', m_RateMin: 2, m_RateMax: 5 }],
  };
  const sim = new ParticleSystemSimulation({
    name: 'parent', format: 'vpcf66', data: { ...common, m_Children: [{ m_ChildRef: 'child' }] },
  }, { loadSystem: name => ({ name, format: 'vpcf66', data: common }) });
  sim.pinRandomSeed(19);
  sim.seedRandom(19);
  sim.start();
  const run = () => {
    sim.update(1 / 64, 1 / 64);
    return [sim, ...sim.children].map(({ currentParticles }) => ({
      positions: currentParticles.readVectors(F.Position).slice(),
      radii: currentParticles.readFloats(F.Radius).slice(),
    }));
  };
  const first = run();
  expect(first).toHaveLength(2);
  for (const { positions, radii } of first) {
    expect(positions).toHaveLength(60);
    expect(positions.some(value => value !== 0)).toBe(true);
    expect(radii.every(value => value > 1 && value < 1.1)).toBe(true);
  }
  sim.replay();
  expect(run()).toEqual(first);
  expect(sim.diagnostics.entries).toEqual([]);
});
