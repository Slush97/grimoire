// Ported from ValveResourceFormat (MIT): ValveResourceFormat/Particles/Constraints/ConstrainDistanceToPath.cs.

import { readVector, writeVector } from '../buffer';
import type { ParticleCollection } from '../collection';
import { ParticleField } from '../enums';
import { fieldMask } from '../fields';
import { ParticleFunctionConstraint } from '../functions';
import { Vector3, distanceSquared, f32, lerp } from '../numerics';
import type { ParticleDefinitionParser } from '../parser';
import type { ParticleSystemState } from '../state';
import { FLOAT_EPSILON } from '../utils/particleMath';
import { ParticlePathParameters, calculatePathValues, evaluatePath } from '../utils/particlePath';

const BLOCK_SIZE = 4;

export class ConstrainDistanceToPath extends ParticleFunctionConstraint {
  private readonly minDistance: number;
  private readonly maxStart: number;
  private readonly maxMid: number;
  private readonly maxEnd: number;
  private readonly largest: number;
  private readonly uniform: boolean;
  private readonly pathParams: ParticlePathParameters;
  private readonly travelTime: number;
  private readonly fieldScale: number;
  private readonly manualTField: number;

  constructor(parse: ParticleDefinitionParser) {
    super(parse);
    this.minDistance = parse.float('m_fMinDistance');
    this.maxStart = Math.max(this.minDistance, parse.float('m_flMaxDistance0', 100));
    // The minimum is applied before resolving a negative value to the preceding limit.
    const mid = Math.max(this.minDistance, parse.float('m_flMaxDistanceMid', -1));
    const end = Math.max(this.minDistance, parse.float('m_flMaxDistance1', -1));
    this.maxMid = mid < 0 ? this.maxStart : mid;
    this.maxEnd = end < 0 ? this.maxMid : end;
    this.largest = Math.max(this.maxStart, this.maxMid, this.maxEnd);
    this.uniform = this.maxMid === this.maxStart && this.maxEnd === this.maxStart;
    this.pathParams = new ParticlePathParameters(parse, 'm_PathParameters').withClampedControlPoints();
    this.travelTime = parse.float('m_flTravelTime', 10);
    this.fieldScale = parse.particleField('m_nFieldScale', ParticleField.NoneDisabled);
    this.manualTField = parse.particleField('m_nManualTField', ParticleField.NoneDisabled);
  }

  get storedFields(): bigint { return fieldMask(ParticleField.Position); }

  applyConstraint(particles: ParticleCollection, _frameTime: number, state: ParticleSystemState): boolean {
    const { start, mid, end } = calculatePathValues(state, this.pathParams, state.age);
    const largestSquared = f32(this.largest * this.largest);
    const minSquared = f32(this.minDistance * this.minDistance);
    const current = particles.currentSpan;
    const positions = current.vectors(ParticleField.Position);
    const manual = this.manualTField !== ParticleField.NoneDisabled;
    const times = current.readFloats(manual ? this.manualTField : ParticleField.CreationTime);
    const scales = this.fieldScale !== ParticleField.NoneDisabled ? current.readFloats(this.fieldScale) : null;

    const limits = new Float32Array(BLOCK_SIZE).fill(this.largest);
    const parameters = new Float32Array(BLOCK_SIZE);
    const targets: Vector3[] = [];
    const squared = new Float32Array(BLOCK_SIZE);
    let moved = false;

    for (let offset = 0; offset < current.length; offset += BLOCK_SIZE) {
      const lanes = Math.min(BLOCK_SIZE, current.length - offset);
      let beyondLargest = false;
      for (let lane = 0; lane < lanes; lane++) {
        const i = offset + lane;
        let t = times[i];
        if (!manual) {
          const travel = Math.max(f32(this.travelTime * (scales?.[i] ?? 1)), FLOAT_EPSILON);
          t = Math.min(1, f32(f32(state.age - times[i]) / travel));
        }
        parameters[lane] = t;
        const target = evaluatePath(start, mid, end, t);
        targets[lane] = target;
        squared[lane] = distanceSquared(readVector(positions, i), target);
        beyondLargest ||= squared[lane] > largestSquared;
      }

      // If any lane exceeds the global maximum, test against that maximum but use the
      // previous block's lane limits for the correction. The first block starts at largest.
      if (!this.uniform && !beyondLargest) {
        for (let lane = 0; lane < lanes; lane++) {
          const t = parameters[lane];
          limits[lane] = lerp(lerp(this.maxStart, this.maxMid, t), lerp(this.maxMid, this.maxEnd, t), t);
        }
      }

      for (let lane = 0; lane < lanes; lane++) {
        const lengthSquared = squared[lane];
        const over = lengthSquared > (this.uniform || beyondLargest ? largestSquared : f32(limits[lane] * limits[lane]));
        const under = lengthSquared < minSquared;
        if (!over && !under) continue;

        const i = offset + lane;
        const target = targets[lane];
        const direction = lengthSquared > 0 ? readVector(positions, i).sub(target).div(f32(Math.sqrt(lengthSquared))) : Vector3.zero;
        writeVector(positions, i, target.add(direction.scale(under ? this.minDistance : limits[lane])));
        moved = true;
      }
    }
    return moved;
  }
}
