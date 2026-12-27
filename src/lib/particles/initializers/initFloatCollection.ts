// Ported from ValveResourceFormat (MIT): ValveResourceFormat/Particles/Initializers/InitFloatCollection.cs.

import type { ParticleCollection } from '../collection';
import { ParticleField } from '../enums';
import { fieldMask, isScalarField } from '../fields';
import { ParticleFunctionInitializer } from '../functions';
import { LiteralNumberProvider, type NumberProvider } from '../numberProviders';
import type { ParticleDefinitionParser } from '../parser';
import type { ParticleSpan } from '../span';
import type { ParticleSystemState } from '../state';

export class InitFloatCollection extends ParticleFunctionInitializer {
  private readonly outputField: number;
  private readonly inputValue: NumberProvider;

  constructor(parse: ParticleDefinitionParser) {
    super(parse);
    this.outputField = parse.particleField('m_nOutputField', ParticleField.Radius);
    this.inputValue = parse.collectionNumberProvider('m_InputValue', new LiteralNumberProvider(0));
  }

  get writtenFields(): bigint { return fieldMask(this.outputField); }

  protected initializeCall(run: ParticleSpan, _particles: ParticleCollection, state: ParticleSystemState): void {
    const value = this.inputValue.nextNumber(state);
    if (isScalarField(this.outputField)) run.floats(this.outputField).fill(value);
  }
}
