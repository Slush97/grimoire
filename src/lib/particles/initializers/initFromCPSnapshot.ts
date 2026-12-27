// Ported from ValveResourceFormat (MIT): ValveResourceFormat/Particles/Initializers/InitFromCPSnapshot.cs.

import { readVector, writeVector } from '../buffer';
import type { ParticleCollection } from '../collection';
import { ParticleField } from '../enums';
import { isIntegerField, isOrientationField, isScalarField, isVectorField } from '../fields';
import { ParticleFunctionInitializer } from '../functions';
import { f32, toInt } from '../numerics';
import { LiteralNumberProvider, type NumberProvider } from '../numberProviders';
import type { ParticleDefinitionParser } from '../parser';
import type { ParticleSpan } from '../span';
import type { ParticleSystemState } from '../state';
import { ControlPointTransformProvider } from '../transformProviders';
import type { ParticleSnapshot } from '../utils/snapshotBinding';
import { SnapshotRead } from '../utils/snapshotRead';

export class InitFromCPSnapshot extends ParticleFunctionInitializer {
  private readonly snapshot: SnapshotRead;
  private readonly localSpaceAngles: boolean;
  private readonly random: boolean;
  private readonly reverse: boolean;
  private readonly randomSeed: number;
  private readonly resetOnChanges: boolean;
  private readonly increment: NumberProvider;
  private readonly manualIndex: NumberProvider | null;
  private readonly counter = { value: 0 };
  private cursor = 0;
  private cursorSnapshot: ParticleSnapshot | null = null;
  private cursorSerial = 0;

  constructor(parse: ParticleDefinitionParser) {
    super(parse);
    this.snapshot = new SnapshotRead(parse);
    this.localSpaceAngles = parse.boolean('m_bLocalSpaceAngles', false);
    this.random = parse.boolean('m_bRandom', false);
    this.reverse = parse.boolean('m_bReverse', false);
    this.randomSeed = parse.int32('m_nRandomSeed', 0);
    this.resetOnChanges = parse.boolean('m_bResetSnapshotIndexOnChanges', false);
    this.increment = parse.collectionNumberProvider('m_nSnapShotIncrement', new LiteralNumberProvider(1));
    const index = parse.numberProvider('m_nManualSnapshotIndex', new LiteralNumberProvider(-1));
    this.manualIndex = index instanceof LiteralNumberProvider && index.value === -1 ? null : index;
  }

  reset(): void {
    this.counter.value = 0;
    this.cursor = 0;
    this.cursorSnapshot = null;
    this.cursorSerial = 0;
  }

  restart(): void { this.reset(); }

  get writtenFields(): bigint { return this.snapshot.fields; }

  protected initializeCall(run: ParticleSpan, _particles: ParticleCollection, state: ParticleSystemState): void {
    const snapshot = this.snapshot.snapshot(state);
    const column = this.snapshot.column(state);
    if (!snapshot || !column || snapshot.numParticles <= 0) return;
    const count = snapshot.numParticles;
    const field = this.snapshot.attributeToWrite;
    if (column.kind === 'vector') {
      if (!isVectorField(field)) return;
    } else {
      if (column.kind !== 'int' && column.kind !== 'float') return;
      if (!isScalarField(field) || isIntegerField(field) !== (column.kind === 'int')) return;
    }

    const increment = Math.max(1, toInt(this.increment.nextNumber(state)));
    const step = column.kind === 'vector' ? 2 * increment - 1 : increment;
    if (this.resetOnChanges && (snapshot !== this.cursorSnapshot || snapshot.serial !== this.cursorSerial)) {
      this.cursorSnapshot = snapshot;
      this.cursorSerial = snapshot.serial;
      this.cursor = 0;
    }
    this.cursor = Math.min(this.cursor, count - 1);
    const manual = this.manualIndex?.fillNew(run, state);
    const rowAt = (i: number) => {
      if (manual) return Math.max(0, toInt(manual[i])) % count;
      if (this.random) return toInt(f32(count * state.random.nextOrSeeded(this.randomSeed, this.counter)));
      const row = this.reverse ? count - this.cursor - 1 : this.cursor;
      this.cursor = (this.cursor + step) % count;
      return row;
    };

    if (column.kind === 'vector') {
      const output = run.vectors(field);
      const previous = field === ParticleField.Position ? run.vectors(ParticleField.PositionPrevious) : null;
      const positions = field === ParticleField.PositionPrevious ? run.readVectors(ParticleField.Position) : null;
      const dt = state.previousStep || f32(1 / 30);
      for (let i = 0; i < run.length; i++) {
        const row = rowAt(i);
        if (row * 3 + 2 >= column.values.length) continue;
        const value = readVector(column.values, row);
        // A velocity column gives the displacement back to the previous position.
        const result = positions
          ? readVector(positions, i).sub(this.snapshot.transform(value.scale(dt), state))
          : this.snapshot.transform(value, state, this.localSpaceAngles);
        writeVector(output, i, result);
        if (previous) writeVector(previous, i, result);
      }
    } else {
      const output = column.kind === 'int' ? run.integers(field) : run.floats(field);
      const cp = this.snapshot.localSpaceCP;
      const rotate = this.localSpaceAngles && cp !== -1 && isOrientationField(field);
      for (let i = 0; i < run.length; i++) {
        const row = rowAt(i);
        if (row >= column.values.length) continue;
        const value = column.values[row];
        output[i] = rotate ? ControlPointTransformProvider.transformAngle(state, cp, field, value) : value;
      }
    }
  }
}
