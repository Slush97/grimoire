// Ported from ValveResourceFormat (MIT): ValveResourceFormat/Particles/Operators/SetFromCPSnapshot.cs.

import { readVector, writeVector } from '../buffer';
import type { ParticleCollection } from '../collection';
import { ParticleField } from '../enums';
import { isScalarField, isVectorField } from '../fields';
import { ParticleFunctionOperator } from '../functions';
import { clamp, f32, lerpV, toInt } from '../numerics';
import { LiteralNumberProvider, type NumberProvider } from '../numberProviders';
import type { ParticleDefinitionParser } from '../parser';
import type { ParticleSystemState } from '../state';
import { SnapshotRead } from '../utils/snapshotRead';

export class SetFromCPSnapshot extends ParticleFunctionOperator {
  private readonly snapshot: SnapshotRead;
  private readonly random: boolean;
  private readonly reverse: boolean;
  private readonly randomSeed: number;
  private readonly startPoint: NumberProvider;
  private readonly increment: NumberProvider;
  private readonly interpolation: NumberProvider;
  private readonly subSample: boolean;
  private readonly writePrevious: boolean;
  private readonly counter = { value: 0 };

  constructor(parse: ParticleDefinitionParser) {
    super(parse);
    this.snapshot = new SnapshotRead(parse);
    this.random = parse.boolean('m_bRandom', false);
    this.reverse = parse.boolean('m_bReverse', false);
    this.randomSeed = parse.int32('m_nRandomSeed', 0);
    this.startPoint = parse.numberProvider('m_nSnapShotStartPoint', new LiteralNumberProvider(0));
    this.increment = parse.numberProvider('m_nSnapShotIncrement', new LiteralNumberProvider(1));
    this.interpolation = parse.numberProvider('m_flInterpolation', new LiteralNumberProvider(1));
    this.subSample = parse.boolean('m_bSubSample', false);
    this.writePrevious = parse.boolean('m_bPrev', true);
  }

  reset(): void { this.counter.value = 0; }
  restart(): void { this.reset(); }

  get storedFields(): bigint { return this.snapshot.fields; }

  operate(particles: ParticleCollection, frameTime: number, state: ParticleSystemState): void {
    const column = this.snapshot.column(state);
    const count = this.snapshot.rowCount(state);
    const current = particles.currentSpan;
    const blends = this.interpolation.fillNew(current, state);
    if (!column || count <= 0) return;

    const start = clamp(this.startPoint.nextNumber(state), 0, count - 1);
    const step = Math.max(1, toInt(this.increment.nextNumber(state)));
    const first = Math.ceil(start);
    const fraction = f32(start - Math.floor(start));
    let cursor = first;
    const field = this.snapshot.attributeToWrite;
    if (!isScalarField(field) && !isVectorField(field)) return;
    const scalars = isScalarField(field) ? (column.kind === 'int' ? current.integers(field) : current.floats(field)) : null;
    const vectors = isVectorField(field) ? current.vectors(field) : null;
    const previous = this.writePrevious && field === ParticleField.Position ? current.vectors(ParticleField.PositionPrevious) : null;
    const positions = field === ParticleField.PositionPrevious ? current.readVectors(ParticleField.Position) : null;
    const dt = frameTime > 0 ? frameTime : f32(1 / 30);
    const vectorAt = (values: Float32Array, row: number, index: number) => {
      const value = this.snapshot.transform(readVector(values, row), state);
      return positions ? readVector(positions, index).sub(value.scale(dt)) : value;
    };

    for (let i = 0; i < current.length; i++) {
      let row: number;
      if (this.random) {
        row = Math.min(toInt(f32(count * state.random.nextOrSeeded(this.randomSeed, this.counter))), count - 1);
      } else if (this.reverse || step !== 1) {
        row = this.reverse ? count - cursor - 1 : cursor;
        cursor = (cursor + step) % count;
      } else {
        // Only the straight walk wraps back to the authored start point.
        row = cursor;
        cursor = cursor + 1 < count ? cursor + 1 : first;
      }

      if (scalars && (column.kind === 'float' || column.kind === 'int')) {
        // Integer columns share the scalar buffer. Copy their bits without conversion.
        if (row < column.values.length) scalars[i] = column.values[row];
      } else if (vectors && column.kind === 'vector' && row * 3 + 2 < column.values.length) {
        let value = vectorAt(column.values, row, i);
        if (this.subSample && !this.random && fraction !== 0) {
          const neighbour = (row + (this.reverse ? 1 : count - 1)) % count;
          if (neighbour * 3 + 2 >= column.values.length) continue;
          value = lerpV(vectorAt(column.values, neighbour, i), value, fraction);
        }
        writeVector(vectors, i, lerpV(readVector(vectors, i), value, blends[i]));
        if (previous) writeVector(previous, i, lerpV(readVector(previous, i), value, blends[i]));
      }
    }
  }
}
