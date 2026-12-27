// Ported from ValveResourceFormat (MIT): ValveResourceFormat/Particles/Utils/SnapshotRead.cs.

import { ParticleField } from '../enums';
import { fieldMask, isScalarField, isVectorField } from '../fields';
import { clamp, type Vector3 } from '../numerics';
import type { ParticleDefinitionParser } from '../parser';
import { MAX_CONTROL_POINT, type ParticleSystemState } from '../state';
import { ControlPointTransformProvider as Transform } from '../transformProviders';
import { getSnapshotAttributeName, type ParticleSnapshot, SnapshotBinding, type SnapshotColumnData } from './snapshotBinding';

/** Shared column binding for the spawn and update functions. The control point may be
 * rebound at runtime, or the host may rebuild its snapshot and bump its serial. */
export class SnapshotRead {
  readonly attributeToWrite: ParticleField;
  readonly attributeToRead: ParticleField;
  readonly localSpaceCP: number;
  private readonly binding: SnapshotBinding;
  private cachedSnapshot: ParticleSnapshot | null = null;
  private cachedSerial = 0;
  private cachedColumn: SnapshotColumnData | null = null;

  constructor(parse: ParticleDefinitionParser) {
    this.binding = new SnapshotBinding(parse, 'm_nControlPointNumber', 0, true);
    this.attributeToWrite = parse.particleField('m_nAttributeToWrite', ParticleField.Position);
    const read = parse.particleField('m_nAttributeToRead', this.attributeToWrite);
    this.attributeToRead = read < 0 ? this.attributeToWrite : read;
    this.localSpaceCP = clamp(parse.int32('m_nLocalSpaceCP', 0), -1, MAX_CONTROL_POINT);
  }

  get fields(): bigint {
    const field = this.attributeToWrite;
    if (!isScalarField(field) && !isVectorField(field)) return 0n;
    return fieldMask(field) | (field === ParticleField.Position ? fieldMask(ParticleField.PositionPrevious) : 0n);
  }

  snapshot(state: ParticleSystemState): ParticleSnapshot | null {
    return this.binding.resolve(state);
  }

  rowCount(state: ParticleSystemState): number {
    return this.binding.count(state);
  }

  column(state: ParticleSystemState): SnapshotColumnData | null {
    const snapshot = this.snapshot(state);
    if (snapshot !== this.cachedSnapshot || (snapshot?.serial ?? 0) !== this.cachedSerial) {
      this.cachedSnapshot = snapshot;
      this.cachedSerial = snapshot?.serial ?? 0;
      const name = getSnapshotAttributeName(this.attributeToRead);
      this.cachedColumn = snapshot?.columns?.find(column => column.name === name)?.data ?? null;
      if (!this.cachedColumn && snapshot && name) {
        const values = snapshot.attributes.get(name);
        if (values instanceof Int32Array) this.cachedColumn = { kind: 'int', values };
        else if (values) this.cachedColumn = { kind: 'float', values: values instanceof Float32Array ? values : Float32Array.from(values) };
      }
    }
    return this.cachedColumn;
  }

  /** Position includes translation. Velocity and normals are directions. */
  transform(value: Vector3, state: ParticleSystemState, localSpaceAngles = false): Vector3 {
    const cp = this.localSpaceCP;
    if (cp === -1) return value;
    switch (this.attributeToWrite) {
      case ParticleField.Position: return Transform.transformPosition(state, cp, value);
      case ParticleField.PositionPrevious:
      case ParticleField.Normal: return Transform.transformDirection(state, cp, value);
      case ParticleField.BoxAngles: return localSpaceAngles ? Transform.transformAngles(state, cp, value) : value;
      default: return value;
    }
  }
}
