import { expect, it } from 'vitest';
import { ParticleDiagnostics } from '../diagnostics';
import { ParticleField } from '../enums';
import { ParticleDefinitionParser } from '../parser';
import { snapshotFromColumns } from '../snapshotResource';
import { ParticleSystemState } from '../state';
import { SnapshotRead } from './snapshotRead';

const read = (data = {}) => new SnapshotRead(new ParticleDefinitionParser(data, new ParticleDiagnostics(), { value: 0n }));

it('resolves a typed column and refreshes it when the CP snapshot changes', () => {
  const state = new ParticleSystemState(null, null);
  const binding = read({ m_nControlPointNumber: 100, m_nAttributeToRead: -1, m_nLocalSpaceCP: -2 });
  expect(binding.localSpaceCP).toBe(-1);
  expect(binding.attributeToRead).toBe(ParticleField.Position);
  expect(binding.column(state)).toBeNull();
  const data = { kind: 'vector' as const, values: new Float32Array([1, 2, 3]) };
  state.setControlPointSnapshot(63, snapshotFromColumns(1, [{ name: 'position', type: 'float3', data }]));
  expect(binding.column(state)).toBe(data);
  expect(binding.rowCount(state)).toBe(1);
  state.setControlPointSnapshot(63, snapshotFromColumns(0, []));
  expect(binding.column(state)).toBeNull();
  expect(binding.rowCount(state)).toBe(0);
});

it('uses the first matching attribute, including scalar-only runtime snapshots, and rejects subsets', () => {
  const state = new ParticleSystemState(null, null);
  const options = { m_nAttributeToRead: ParticleField.Radius, m_nAttributeToWrite: ParticleField.Alpha };
  const binding = read(options);
  state.setControlPointSnapshot(0, { serial: 1, numParticles: 2, attributes: new Map([['radius', [1, 2]]]) });
  expect(binding.column(state)).toEqual({ kind: 'float', values: new Float32Array([1, 2]) });
  expect(read({ ...options, m_strSnapshotSubset: 'subset' }).column(state)).toBeNull();
  const one = { kind: 'int' as const, values: new Int32Array([2]) };
  state.setControlPointSnapshot(0, snapshotFromColumns(1, [
    { name: 'radius', type: 'int', data: one },
    { name: 'radius', type: 'float', data: { kind: 'float', values: new Float32Array([3]) } },
  ]));
  expect(binding.column(state)).toBe(one);
});
