// Ported from ValveResourceFormat (MIT): ValveResourceFormat/Particles/PreEmissionOperators/SetCPOrientationToPointAtCP.cs.

import { ParticleFunctionPreEmissionOperator } from '../functions';
import { Matrix4x4, Quaternion, Vector3, cross, f32, normalize, safeNormalize } from '../numerics';
import { LiteralNumberProvider, type NumberProvider } from '../numberProviders';
import type { ParticleDefinitionParser } from '../parser';
import type { ParticleSystemState } from '../state';
import { vectorVectors } from '../utils/particleMath';

/** MathUtils.Perpendicular uses a fixed guess even when forward is vertical. */
function perpendicular(forward: Vector3): Vector3 {
  const { x, y, z } = forward;
  const guess = safeNormalize(new Vector3(f32(f32(f32(1 - z) * y) * y) + z, 0, -x));
  return safeNormalize(guess.sub(forward.scale(guess.dot(forward))));
}

export class SetCPOrientationToPointAtCP extends ParticleFunctionPreEmissionOperator {
  private readonly inputCP: number;
  private readonly outputCP: number;
  private readonly interpolation: NumberProvider;
  private readonly orientation2D: boolean;
  private readonly avoidSingularity: boolean;
  private readonly pointAway: boolean;

  constructor(parse: ParticleDefinitionParser) {
    super(parse);
    this.inputCP = parse.int32('m_nInputCP', 1);
    this.outputCP = parse.int32('m_nOutputCP');
    this.interpolation = parse.numberProvider('m_flInterpolation', new LiteralNumberProvider(1));
    this.orientation2D = parse.boolean('m_b2DOrientation');
    this.avoidSingularity = parse.boolean('m_bAvoidSingularity');
    this.pointAway = parse.boolean('m_bPointAway');
  }

  operate(state: ParticleSystemState): void {
    if (this.inputCP === this.outputCP) return;

    const amount = this.interpolation.nextNumber(state);
    const output = state.getControlPoint(this.outputCP);
    const input = state.getControlPoint(this.inputCP).position;
    const target = this.orientation2D ? input.withZ(output.position.z) : input;
    const direction = this.pointAway ? output.position.sub(target) : target.sub(output.position);
    const forward = direction.lengthSquared() > f32(1e-10) ? normalize(direction) : Vector3.unitZ;
    let left: Vector3;
    let up: Vector3;
    if (this.avoidSingularity) {
      left = perpendicular(forward);
      up = cross(forward, left);
    } else {
      ({ left, up } = vectorVectors(forward));
    }

    const rotation = Quaternion.fromRotationMatrix(Matrix4x4.createBasis(forward, left, up));
    output.setRotation(Quaternion.slerp(output.getRotation(), rotation, amount));
  }
}
