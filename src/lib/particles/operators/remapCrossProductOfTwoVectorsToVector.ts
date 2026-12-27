// Ported from ValveResourceFormat (MIT): ValveResourceFormat/Particles/Operators/RemapCrossProductOfTwoVectorsToVector.cs.

import { readVector, writeVector } from '../buffer';
import type { ParticleCollection } from '../collection';
import { ParticleField } from '../enums';
import { fieldMask, isVectorField } from '../fields';
import { ParticleFunctionOperator } from '../functions';
import { Vector3, cross, safeNormalize } from '../numerics';
import type { ParticleDefinitionParser } from '../parser';
import type { ParticleSystemState } from '../state';
import { LiteralVectorProvider, type VectorProvider } from '../vectorProviders';

export class RemapCrossProductOfTwoVectorsToVector extends ParticleFunctionOperator {
  private readonly fieldOutput: number;
  private readonly input1: VectorProvider;
  private readonly input2: VectorProvider;
  private readonly normalize: boolean;

  constructor(parse: ParticleDefinitionParser) {
    super(parse);
    this.fieldOutput = parse.particleField('m_nFieldOutput', ParticleField.Position);
    this.input1 = parse.vectorProvider('m_InputVec1', new LiteralVectorProvider(Vector3.zero));
    this.input2 = parse.vectorProvider('m_InputVec2', new LiteralVectorProvider(Vector3.zero));
    this.normalize = parse.boolean('m_bNormalize');
  }

  get storedFields(): bigint { return fieldMask(this.fieldOutput); }

  operate(particles: ParticleCollection, _frameTime: number, state: ParticleSystemState): void {
    if (!isVectorField(this.fieldOutput)) return;

    const current = particles.currentSpan;
    const output = current.vectors(this.fieldOutput);
    const [a, b] = current.fillVectorInputs(this.input1, this.input2, state);
    for (let i = 0; i < current.length; i++) {
      const product = cross(readVector(a, i), readVector(b, i));
      writeVector(output, i, this.normalize ? safeNormalize(product) : product);
    }
  }
}
