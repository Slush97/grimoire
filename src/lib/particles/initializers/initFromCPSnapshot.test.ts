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
import { InitFromCPSnapshot } from './initFromCPSnapshot';

function fixture(options: KVObject = {}, count = 5) {
  const init = new InitFromCPSnapshot(new ParticleDefinitionParser(options, new ParticleDiagnostics(), { value: 0n }));
  const state = new ParticleSystemState(null, null);
  const particles = new ParticleCollection(new ConstantValues(), count);
  particles.setStorage(VALUE_FIELD_MASK, 0n, 0n);
  for (let i = 0; i < count; i++) particles.add();
  const span = particles.currentSpan;
  const values = new Float32Array([1, 2, 3, 4, 5]);
  const snapshot = snapshotFromColumns(5, [
    { name: 'position', type: 'vector', data: { kind: 'vector', values: Float32Array.from([...values].flatMap(x => [x, 0, 0])) } },
    { name: 'radius', type: 'float', data: { kind: 'float', values } },
    { name: 'particle_id', type: 'int', data: { kind: 'int', values: new Int32Array([100, 200, 300, 400, 500]) } },
  ]);
  state.setControlPointSnapshot(0, snapshot);
  const spawn = (start = 0, length = count) => init.initializeParticles(span.slice(start, length), particles, state);
  const xs = () => [...span.vectors(Field.Position)].filter((_, i) => i % 3 === 0);
  return { init, state, span, snapshot, spawn, xs };
}

describe('C_INIT_InitFromCPSnapshot', () => {
  it('walks vectors by 2 * increment - 1 across emissions and restarts at row zero', () => {
    const { spawn, xs, span, init } = fixture({ m_nSnapShotIncrement: 2 });
    spawn(0, 2);
    spawn(2, 3);
    expect(xs()).toEqual([1, 4, 2, 5, 3]);
    expect(span.vectors(Field.PositionPrevious)).toEqual(span.vectors(Field.Position));
    spawn(0, 1);
    init.restart();
    spawn(1, 1);
    expect(xs()[1]).toBe(1);
  });

  it('walks scalar columns backwards by the increment, and writes integers unchanged', () => {
    const scalar = fixture({ m_nAttributeToRead: Field.Radius, m_nAttributeToWrite: Field.Alpha, m_nSnapShotIncrement: 2, m_bReverse: true });
    scalar.spawn();
    expect([...scalar.span.floats(Field.Alpha)]).toEqual([5, 3, 1, 4, 2]);
    const integer = fixture({ m_nAttributeToWrite: Field.ParticleId });
    integer.spawn();
    expect([...integer.span.integers(Field.ParticleId)]).toEqual([100, 200, 300, 400, 500]);
  });

  it('prioritizes a wrapped manual index over random and reverse, clamping negative rows', () => {
    for (const [index, value] of [[7, 3], [-3, 1]]) {
      const { spawn, xs } = fixture({ m_nManualSnapshotIndex: { m_flLiteralValue: index }, m_bRandom: true, m_bReverse: true });
      spawn();
      expect(xs()).toEqual(Array(5).fill(value));
    }
  });

  it('continues a seeded random sequence across calls and resets it on restart', () => {
    const { init, spawn, xs } = fixture({ m_nRandomSeed: 45, m_bRandom: true }, 12);
    spawn(0, 5);
    spawn(5, 7);
    const first = xs();
    expect(new Set(first).size).toBeGreaterThan(1);
    init.restart();
    spawn();
    expect(xs()).toEqual(first);
  });

  it('resets after serial and identity changes only when requested', () => {
    for (const reset of [true, false]) {
      const { spawn, state, snapshot, xs } = fixture({ m_bResetSnapshotIndexOnChanges: reset });
      spawn(0, 1);
      Object.assign(snapshot, { serial: 1 });
      spawn(1, 1);
      state.setControlPointSnapshot(0, { ...snapshot });
      spawn(2, 1);
      expect(xs().slice(0, 3)).toEqual(reset ? [1, 1, 1] : [1, 2, 3]);
    }
  });

  it('transforms positions with translation, and velocity with rotation and the previous step', () => {
    const position = fixture({ m_nLocalSpaceCP: 2 });
    const velocity = fixture({ m_nLocalSpaceCP: 2, m_nAttributeToRead: Field.Position, m_nAttributeToWrite: Field.PositionPrevious });
    for (const { state } of [position, velocity]) {
      state.setControlPointValue(2, new Vector3(10, 20, 30));
      state.setControlPointAxes(2, Vector3.unitY, Vector3.unitX.negate(), Vector3.unitZ);
      state.previousStep = 0.5;
    }
    position.spawn();
    expect([...position.span.vectors(Field.Position).slice(0, 3)]).toEqual([10, 21, 30]);
    velocity.span.vectors(Field.Position).fill(1);
    velocity.spawn();
    expect([...velocity.span.vectors(Field.PositionPrevious).slice(0, 3)]).toEqual([1, 0.5, 1]);
  });

  it('leaves a missing or incompatible column untouched', () => {
    const cases: KVObject[] = [{ m_nControlPointNumber: 4 }, { m_nAttributeToRead: Field.Radius }];
    for (const options of cases) {
      const { spawn, span, xs } = fixture(options);
      span.vectors(Field.Position).fill(9);
      spawn();
      expect(xs()).toEqual(Array(5).fill(9));
    }
  });
});
