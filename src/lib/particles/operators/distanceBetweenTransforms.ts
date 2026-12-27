// Ported from ValveResourceFormat (MIT): ValveResourceFormat/Particles/Operators/DistanceBetweenTransforms.cs.

import type { ParticleCollection } from '../collection';
import { ParticleField, ParticleSetMethod } from '../enums';
import { applySetMethod, fieldMask, isScalarField } from '../fields';
import { ParticleFunctionOperator } from '../functions';
import { distance, lerp } from '../numerics';
import { LiteralNumberProvider, type NumberProvider } from '../numberProviders';
import type { ParticleDefinitionParser } from '../parser';
import type { ParticleSystemState } from '../state';
import { ControlPointTransformProvider, type TransformProvider } from '../transformProviders';
import { clampedFraction } from '../utils/particleMath';
import { scaleDistance } from './lineOfSightTrace';

export class DistanceBetweenTransforms extends ParticleFunctionOperator {
  private readonly outputField: number;
  private readonly inputMin: NumberProvider;
  private readonly inputMax: NumberProvider;
  private readonly outputMin: NumberProvider;
  private readonly outputMax: NumberProvider;
  private readonly transformStart: TransformProvider;
  private readonly transformEnd: TransformProvider;
  private readonly los: boolean;
  private readonly maxTraceLength: number;
  private readonly losScale: number;
  private readonly setMethod: number;

  constructor(parse: ParticleDefinitionParser) {
    super(parse);
    this.outputField = parse.particleField('m_nFieldOutput', ParticleField.Radius);
    this.inputMin = parse.numberProvider('m_flInputMin', new LiteralNumberProvider(0));
    this.inputMax = parse.numberProvider('m_flInputMax', new LiteralNumberProvider(128));
    this.outputMin = parse.numberProvider('m_flOutputMin', new LiteralNumberProvider(0));
    this.outputMax = parse.numberProvider('m_flOutputMax', new LiteralNumberProvider(1));
    this.transformStart = parse.transformInput('m_TransformStart', new ControlPointTransformProvider());
    this.transformEnd = parse.transformInput('m_TransformEnd', new ControlPointTransformProvider());
    this.los = parse.boolean('m_bLOS');
    this.maxTraceLength = parse.float('m_flMaxTraceLength', -1);
    this.losScale = parse.float('m_flLOSScale');
    this.setMethod = parse.enum('m_nSetMethod', ParticleSetMethod, ParticleSetMethod.PARTICLE_SET_REPLACE_VALUE);
    ParticleFunctionOperator.addInitialReadOf(parse, this.setMethod, this.outputField);
  }

  get storedFields(): bigint { return fieldMask(this.outputField); }

  operate(particles: ParticleCollection, _frameTime: number, state: ParticleSystemState, strength: number): void {
    const start = this.transformStart.nextTransform(state).translation;
    const end = this.transformEnd.nextTransform(state).translation;
    let length = distance(start, end);
    if (this.los) length = scaleDistance(state.collision, start, end, length, this.maxTraceLength, this.losScale);
    if (!isScalarField(this.outputField)) return;

    const current = particles.currentSpan;
    const inputMins = this.inputMin.fillNew(current, state);
    const inputMaxs = this.inputMax.fillNew(current, state);
    const outputMins = this.outputMin.fillNew(current, state);
    const outputMaxs = this.outputMax.fillNew(current, state);
    const outputs = current.floats(this.outputField);
    const initials = particles.initialSpan.readFloats(this.outputField);
    for (let i = 0; i < outputs.length; i++) {
      const fraction = clampedFraction(length, inputMins[i], inputMaxs[i]);
      const value = lerp(outputMins[i], outputMaxs[i], fraction);
      const target = applySetMethod(value, initials[i], outputs[i], state.currentStep, this.setMethod);
      outputs[i] = lerp(outputs[i], target, strength);
    }
  }
}
