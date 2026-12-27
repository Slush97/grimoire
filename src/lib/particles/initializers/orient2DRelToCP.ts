// Ported from ValveResourceFormat (MIT): ValveResourceFormat/Particles/Initializers/Orient2DRelToCP.cs.

import { readVector } from '../buffer';
import type { ParticleCollection } from '../collection';
import { ParticleField } from '../enums';
import { fieldMask, isScalarField } from '../fields';
import { ParticleFunctionInitializer } from '../functions';
import { degreesToRadians } from '../numerics';
import type { ParticleDefinitionParser } from '../parser';
import type { ParticleSpan } from '../span';
import type { ParticleSystemState } from '../state';
import { heading } from '../utils/particleMath';

export class Orient2DRelToCP extends ParticleFunctionInitializer {
  private readonly cp: number;
  private readonly fieldOutput: number;
  private readonly rotationOffset: number;

  constructor(parse: ParticleDefinitionParser) {
    super(parse);
    this.cp = parse.int32('m_nCP');
    this.fieldOutput = parse.particleField('m_nFieldOutput', ParticleField.Roll);
    this.rotationOffset = degreesToRadians(parse.float('m_flRotOffset'));
  }

  get writtenFields(): bigint { return fieldMask(this.fieldOutput); }

  protected initializeCall(run: ParticleSpan, _particles: ParticleCollection, state: ParticleSystemState): void {
    if (!isScalarField(this.fieldOutput)) return;

    const positions = run.readVectors(ParticleField.Position);
    const outputs = run.floats(this.fieldOutput);
    const center = state.getControlPoint(this.cp).position;
    for (let i = 0; i < outputs.length; i++) {
      const direction = readVector(positions, i).sub(center);
      if (direction.x === 0 && direction.y === 0) continue;
      outputs[i] = heading(direction) + this.rotationOffset;
    }
  }
}
