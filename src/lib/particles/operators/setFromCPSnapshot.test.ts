import { describe, expect, it } from 'vitest';
import { ConstantValues } from '../buffer';
import { ParticleCollection } from '../collection';
import { ParticleDiagnostics } from '../diagnostics';
import { ParticleField as Field } from '../enums';
import { VALUE_FIELD_MASK } from '../fields';
import type { KVObject } from '../kv';
import { Vector3 } from '../numerics';
import { ParticleDefinitionParser } from '../parser';
import { snapshotFromColumns } from '../snapshotResource';
import { ParticleSystemState } from '../state';
import { SetFromCPSnapshot } from './setFromCPSnapshot';

function fixture(options: KVObject) {
  const op = new SetFromCPSnapshot(new ParticleDefinitionParser(options, new ParticleDiagnostics(), { value: 0n }));
  const state = new ParticleSystemState(null, null);
  const particles = new ParticleCollection(new ConstantValues(), 5);
  particles.setStorage(VALUE_FIELD_MASK, 0n, 0n);
  for (let i = 0; i < 5; i++) particles.add();
  const span = particles.currentSpan;
  const values = new Float32Array([0, 10, 20, 30]);
  state.setControlPointSnapshot(0, snapshotFromColumns(4, [
    { name: 'position', type: 'vector', data: { kind: 'vector', values: Float32Array.from([...values].flatMap(x => [x, 0, 0])) } },
    { name: 'force_scale', type: 'float', data: { kind: 'float', values } },
  ]));
  const step = (dt = 1) => op.operate(particles, dt, state);
  const xs = (field: Field = Field.Position) => [...span.vectors(field)].filter((_, i) => i % 3 === 0);
  return { op, state, span, step, xs };
}

describe('C_OP_SetFromCPSnapshot', () => {
  it('subsamples from fractional starts and blends both position columns independently', () => {
    const { step, xs, span } = fixture({ m_nSnapShotStartPoint: 0.25, m_bSubSample: true, m_flInterpolation: 0.5 });
    span.vectors(Field.PositionPrevious).fill(2);
    step();
    expect(xs()).toEqual([1.25, 6.25, 11.25, 1.25, 6.25]);
    expect(xs(Field.PositionPrevious)).toEqual([2.25, 7.25, 12.25, 2.25, 7.25]);
    step();
    expect(xs()[0]).toBe(1.875);
  });

  it('uses the neighbour in the direction of the walk and wraps a stepped cursor', () => {
    const { step, xs } = fixture({ m_bReverse: true, m_nSnapShotStartPoint: 1.25, m_nSnapShotIncrement: 2, m_bSubSample: true });
    step();
    expect(xs()).toEqual([17.5, 7.5, 17.5, 7.5, 17.5]);
    const forward = fixture({ m_nSnapShotStartPoint: 0.25, m_nSnapShotIncrement: 2, m_bSubSample: true });
    forward.step();
    expect(forward.xs()).toEqual([2.5, 22.5, 2.5, 22.5, 2.5]);
  });

  it('follows a moving local CP and respects m_bPrev=false', () => {
    const { step, xs, state, span } = fixture({ m_bPrev: false, m_nLocalSpaceCP: 1 });
    span.vectors(Field.PositionPrevious).fill(-7);
    state.setControlPointValue(1, new Vector3(4, 0, 0));
    step();
    expect(xs()).toEqual([4, 14, 24, 34, 4]);
    state.setControlPointValue(1, new Vector3(3, 0, 0));
    step();
    expect(xs()).toEqual([3, 13, 23, 33, 3]);
    expect(xs(Field.PositionPrevious)).toEqual(Array(5).fill(-7));
  });

  it('reads previous position as velocity with a 30 Hz fallback', () => {
    const { step, xs, state, span } = fixture({ m_nAttributeToRead: Field.Position, m_nAttributeToWrite: Field.PositionPrevious });
    state.setControlPointValue(0, new Vector3(4, 0, 0));
    span.vectors(Field.Position).fill(8);
    step(0.5);
    expect(xs(Field.PositionPrevious)).toEqual([8, 3, -2, -7, 8]);
    step(0);
    expect(xs(Field.PositionPrevious)[3]).toBe(7);
  });

  it('rotates Doorman trace normals from CP6 without adding the local CP translation', () => {
    const { state, step, span } = fixture({ m_nControlPointNumber: 6, m_nAttributeToRead: Field.Normal, m_nAttributeToWrite: Field.Normal });
    state.setControlPointSnapshot(6, snapshotFromColumns(1, [
      { name: 'normal', type: 'float3', data: { kind: 'vector', values: new Float32Array([1, 0, 0]) } },
    ]));
    state.setControlPointValue(0, new Vector3(5, 6, 7));
    state.setControlPointAxes(0, Vector3.unitY, Vector3.unitX.negate(), Vector3.unitZ);
    step();
    expect([...span.vectors(Field.Normal).slice(0, 3)]).toEqual([0, 1, 0]);
  });

  it('does not interpolate scalar pin flags and rounds start up', () => {
    const { span, step } = fixture({ m_nAttributeToWrite: Field.ForceScale, m_nSnapShotStartPoint: 0.5, m_bSubSample: true, m_flInterpolation: 0 });
    step();
    expect([...span.floats(Field.ForceScale)]).toEqual([10, 20, 30, 10, 20]);
  });

  it('replays whole random rows after a restart even with fractional subsampling enabled', () => {
    const { step, op, xs } = fixture({ m_nRandomSeed: 12, m_bRandom: true, m_nSnapShotStartPoint: 0.25, m_bSubSample: true });
    step();
    const first = xs();
    expect(first.every(value => [0, 10, 20, 30].includes(value))).toBe(true);
    step();
    expect(xs()).not.toEqual(first);
    op.restart();
    step();
    expect(xs()).toEqual(first);
  });

  it('leaves positions alone if no snapshot is bound', () => {
    const { step, span, xs } = fixture({ m_nControlPointNumber: 5 });
    span.vectors(Field.Position).fill(7);
    step();
    expect(xs()).toEqual(Array(5).fill(7));
  });
});
