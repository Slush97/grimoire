// Ported from ValveResourceFormat (MIT): ValveResourceFormat/Particles/Operators/PinParticleToCP.cs.

import { readVector, writeVector } from '../buffer';
import type { ParticleCollection } from '../collection';
import { ParticleField, ParticlePinDistance, ParticleSelection } from '../enums';
import { fieldMask } from '../fields';
import { ParticleFunctionOperator } from '../functions';
import { Vector3, clamp, distance, f32, lerpV, toInt, transformNormal } from '../numerics';
import { LiteralNumberProvider, type NumberProvider } from '../numberProviders';
import type { ParticleDefinitionParser } from '../parser';
import type { ParticleSpan } from '../span';
import type { ControlPoint, ParticleSystemState } from '../state';
import { LiteralVectorProvider, type VectorProvider } from '../vectorProviders';

export class PinParticleToCP extends ParticleFunctionOperator {
  private readonly controlPoint: number;
  private readonly offset: VectorProvider;
  private readonly offsetLocal: boolean;
  private readonly selection: number;
  private readonly particleNumber: NumberProvider;
  private readonly breakType: number;
  private readonly breakDistance: NumberProvider;
  private readonly breakSpeed: NumberProvider;
  private readonly age: NumberProvider;
  private readonly breakCP: number;
  private readonly breakCP2: number;
  private readonly breakValue: NumberProvider;
  private readonly interpolation: NumberProvider;
  private readonly retainInitialVelocity: boolean;

  private broken = false;
  private initialDistance: number | null = null;
  private pinned = -1;
  private reference = -1;
  private pinnedId = -1;
  private inheritedVelocity: Vector3 | null = null;

  constructor(parse: ParticleDefinitionParser) {
    super(parse);
    this.controlPoint = parse.controlPoint('m_nControlPointNumber');
    this.offset = parse.collectionVectorProvider('m_vecOffset', new LiteralVectorProvider(Vector3.zero));
    this.offsetLocal = parse.boolean('m_bOffsetLocal', true);
    this.selection = parse.enum('m_nParticleSelection', ParticleSelection, ParticleSelection.PARTICLE_SELECTION_FIRST);
    this.particleNumber = parse.collectionNumberProvider('m_nParticleNumber', new LiteralNumberProvider(0));
    this.breakType = parse.enum('m_nPinBreakType', ParticlePinDistance, ParticlePinDistance.PARTICLE_PIN_DISTANCE_NONE);
    this.breakDistance = parse.collectionNumberProvider('m_flBreakDistance', new LiteralNumberProvider(1.75));
    this.breakSpeed = parse.collectionNumberProvider('m_flBreakSpeed', new LiteralNumberProvider(0));
    this.age = parse.collectionNumberProvider('m_flAge', new LiteralNumberProvider(0));
    this.breakCP = parse.int32('m_nBreakControlPointNumber', -1);
    this.breakCP2 = parse.int32('m_nBreakControlPointNumber2', -1);
    this.breakValue = parse.collectionNumberProvider('m_flBreakValue', new LiteralNumberProvider(0));
    this.interpolation = parse.numberProvider('m_flInterpolation', new LiteralNumberProvider(1));
    this.retainInitialVelocity = parse.boolean('m_bRetainInitialVelocity');
    parse.addInitialRead(ParticleField.Position);
    parse.addInitialRead(ParticleField.PositionPrevious);
  }

  get storedFields(): bigint {
    return fieldMask(ParticleField.Position) | fieldMask(ParticleField.PositionPrevious) | fieldMask(ParticleField.ForceScale);
  }

  reset(): void {
    this.broken = false;
    this.initialDistance = null;
    this.pinned = -1;
    this.reference = -1;
    this.pinnedId = -1;
    this.inheritedVelocity = null;
  }

  restart(): void { this.reset(); }

  operate(particles: ParticleCollection, frameTime: number, state: ParticleSystemState): void {
    if (this.broken || particles.count === 0) return;

    const cp = state.getControlPoint(this.controlPoint);
    this.updatePinnedParticle(particles, frameTime, state, cp);
    if (this.pinned < 0) return;

    const current = particles.currentSpan;
    const forces = current.floats(ParticleField.ForceScale);
    if (this.isBroken(particles, frameTime, state, cp)) {
      forces[this.pinned] = 1;
      this.broken = true;
      return;
    }

    forces[this.pinned] = 0;
    const offset = this.offset.nextVector(state);
    const target = cp.position.add(this.offsetLocal ? transformNormal(offset, cp.getRotationMatrix()) : offset);
    const positions = current.vectors(ParticleField.Position);
    const amount = this.interpolation.nextNumberAt(current, this.pinned, state);
    const position = lerpV(readVector(positions, this.pinned), target, amount);
    writeVector(positions, this.pinned, position);
    writeVector(current.vectors(ParticleField.PositionPrevious), this.pinned, position);
  }

  private updatePinnedParticle(particles: ParticleCollection, frameTime: number, state: ParticleSystemState, cp: ControlPoint): void {
    const count = particles.count;
    const number = toInt(this.particleNumber.nextNumber(state));
    const previous = this.pinned;
    switch (this.selection) {
      case ParticleSelection.PARTICLE_SELECTION_FIRST:
        this.pinned = clamp(number, 0, count - 1);
        break;
      case ParticleSelection.PARTICLE_SELECTION_NUMBER:
        this.pinned = clamp(number, -1, count - 1);
        if (previous >= 0 && previous !== this.pinned && previous < count) {
          particles.currentSpan.floats(ParticleField.ForceScale)[previous] = 1;
        }
        break;
      case ParticleSelection.PARTICLE_SELECTION_LAST:
        this.pinned = clamp(count - number - 1, 0, count - 1);
        this.switchLastPinned(particles, frameTime, state, cp);
        break;
    }

    switch (this.breakType) {
      case ParticlePinDistance.PARTICLE_PIN_DISTANCE_NEIGHBOR:
        this.reference = this.pinned + (this.selection === ParticleSelection.PARTICLE_SELECTION_FIRST ? 1 : -1);
        break;
      case ParticlePinDistance.PARTICLE_PIN_DISTANCE_FARTHEST:
        this.reference = count - this.pinned <= Math.trunc(count / 2) ? 0 : count - 1;
        break;
      case ParticlePinDistance.PARTICLE_PIN_DISTANCE_FIRST:
        this.reference = 0;
        break;
      case ParticlePinDistance.PARTICLE_PIN_DISTANCE_LAST:
        this.reference = count - 1;
        break;
    }
    this.reference = clamp(this.reference, 0, count - 1);
  }

  /** A kill can move the previous endpoint to another slot, so release it by particle id. */
  private switchLastPinned(particles: ParticleCollection, frameTime: number, state: ParticleSystemState, cp: ControlPoint): void {
    const live = particles.currentSpan;
    const ids = live.readIntegers(ParticleField.ParticleId);
    const id = ids[this.pinned];
    if (id === this.pinnedId) return;

    const released = ids.lastIndexOf(this.pinnedId);
    this.pinnedId = id;
    if (released >= 0) {
      live.floats(ParticleField.ForceScale)[released] = 1;
      if (this.inheritedVelocity) {
        const velocity = transformNormal(this.inheritedVelocity, cp.getRotationMatrix());
        const previous = live.vectors(ParticleField.PositionPrevious);
        writeVector(previous, released, readVector(previous, released).sub(velocity.scale(frameTime)));
      }
    }

    if (this.retainInitialVelocity && (released >= 0 || this.inheritedVelocity === null)) {
      const initial = particles.initialSpan;
      const step = initial.readVector(ParticleField.Position, this.pinned).sub(initial.readVector(ParticleField.PositionPrevious, this.pinned));
      const velocity = state.previousStep > 0 ? step.div(state.previousStep) : Vector3.zero;
      this.inheritedVelocity = new Vector3(velocity.dot(cp.forward), velocity.dot(cp.left), velocity.dot(cp.up));
    }
  }

  private isBroken(particles: ParticleCollection, frameTime: number, state: ParticleSystemState, cp: ControlPoint): boolean {
    switch (this.breakType) {
      case ParticlePinDistance.PARTICLE_PIN_DISTANCE_NONE:
        return false;
      case ParticlePinDistance.PARTICLE_PIN_SPEED: {
        const movement = cp.stepDelta.length();
        const limit = this.breakSpeed.nextNumber(state);
        return frameTime === 0 ? movement > 0 : f32(movement / frameTime) > limit;
      }
      case ParticlePinDistance.PARTICLE_PIN_COLLECTION_AGE:
        return state.age > this.age.nextNumber(state);
      case ParticlePinDistance.PARTICLE_PIN_FLOAT_VALUE:
        return this.breakValue.nextNumber(state) >= 1;
    }

    const maxStretch = this.breakDistance.nextNumber(state);
    if (maxStretch <= -1) return false;

    this.initialDistance ??= this.pinDistance(particles.initialSpan, state, cp);
    const length = this.pinDistance(particles.currentSpan, state, cp);
    // A coincident pair breaks only once the endpoints separate.
    return this.initialDistance === 0 ? length > 0 : f32(length / this.initialDistance) > maxStretch;
  }

  private pinDistance(span: ParticleSpan, state: ParticleSystemState, cp: ControlPoint): number {
    const position = span.readVector(ParticleField.Position, this.pinned);
    switch (this.breakType) {
      case ParticlePinDistance.PARTICLE_PIN_DISTANCE_CENTER:
        return distance(position, state.data?.worldBoundingBoxCenter ?? Vector3.zero);
      case ParticlePinDistance.PARTICLE_PIN_DISTANCE_CP:
        return this.breakCP < 0 ? 0 : distance(cp.position, state.getControlPoint(this.breakCP).position);
      case ParticlePinDistance.PARTICLE_PIN_DISTANCE_CP_PAIR_EITHER:
      case ParticlePinDistance.PARTICLE_PIN_DISTANCE_CP_PAIR_BOTH: {
        if (this.breakCP < 0 || this.breakCP2 < 0) return 0;
        const a = distance(cp.position, state.getControlPoint(this.breakCP).position);
        const b = distance(cp.position, state.getControlPoint(this.breakCP2).position);
        return this.breakType === ParticlePinDistance.PARTICLE_PIN_DISTANCE_CP_PAIR_EITHER ? Math.max(a, b) : Math.min(a, b);
      }
      default:
        return distance(position, span.readVector(ParticleField.Position, this.reference));
    }
  }
}
