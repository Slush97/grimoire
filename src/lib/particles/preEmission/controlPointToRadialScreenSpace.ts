// Ported from ValveResourceFormat (MIT): ValveResourceFormat/Particles/PreEmissionOperators/ControlPointToRadialScreenSpace.cs.

import { ParticleFunctionPreEmissionOperator } from '../functions';
import { Vector3, f32, safeNormalize } from '../numerics';
import type { ParticleDefinitionParser } from '../parser';
import type { ParticleSystemState } from '../state';

export class ControlPointToRadialScreenSpace extends ParticleFunctionPreEmissionOperator {
  private readonly input: number;
  private readonly output: number;
  private readonly component: number;
  private readonly screenOutput: number;

  constructor(parse: ParticleDefinitionParser) {
    super(parse);
    this.input = parse.controlPoint('m_nCPIn');
    this.output = parse.controlPoint('m_nCPOut', 1);
    this.component = parse.int32('m_nCPOutField');
    this.screenOutput = parse.controlPoint('m_nCPSSPosOut', 4);
  }

  operate(state: ParticleSystemState): void {
    if (this.component < 0) return;

    // Without a local player VRF places the eye at the origin looking along +X.
    const target = state.getControlPoint(this.input).position;
    const facing = safeNormalize(target).x;
    const direction = safeNormalize(new Vector3(0, target.y, target.z));
    if (this.component <= 2) {
      state.setControlPointValueComponent(this.output, this.component, f32(Math.atan2(direction.z, direction.y)));
    }
    state.setControlPointValue(this.screenOutput, new Vector3(direction.y * 10, direction.z * 10, facing));
  }
}
