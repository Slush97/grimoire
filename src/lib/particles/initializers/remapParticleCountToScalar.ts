// Ported from ValveResourceFormat (MIT): ValveResourceFormat/Particles/Initializers/RemapParticleCountToScalar.cs.

import type { ParticleCollection } from '../collection';
import { ParticleField, ParticleSetMethod } from '../enums';
import { applySetMethod, fieldMask, isAlphaField, isIntegerField, isScalarField } from '../fields';
import { type ControlPointDefaults, ParticleFunctionInitializer } from '../functions';
import { coerceDouble } from '../kv';
import { clamp, f32, saturate, toInt } from '../numerics';
import type { ParticleDefinitionParser } from '../parser';
import type { ParticleSpan } from '../span';
import { CONTROL_POINT_COUNT, type ParticleSystemState } from '../state';
import { bias, remapClamped } from '../utils/particleMath';

export class RemapParticleCountToScalar extends ParticleFunctionInitializer {
  private readonly fieldOutput: number;
  private readonly inputMin: number;
  private readonly inputMax: number;
  private readonly outputMin: number;
  private readonly outputMax: number;
  private readonly activeRange: boolean;
  private readonly scaleInitialRange: boolean;
  private readonly invert: boolean;
  private readonly wrap: boolean;
  private readonly remapBias: number;
  private readonly setMethod: number;
  private readonly controlPoint: number;
  private readonly component: number;
  private count = 0;

  constructor(parse: ParticleDefinitionParser) {
    super(parse);
    this.fieldOutput = parse.particleField('m_nFieldOutput', ParticleField.Radius);
    this.inputMin = Math.trunc(coerceDouble(parse.data.m_nInputMin, 0));
    this.inputMax = Math.trunc(coerceDouble(parse.data.m_nInputMax, 10));
    this.outputMin = parse.float('m_flOutputMin');
    this.outputMax = parse.float('m_flOutputMax', 1);
    this.activeRange = parse.boolean('m_bActiveRange');
    this.scaleInitialRange = parse.boolean('m_bScaleInitialRange');
    this.invert = parse.boolean('m_bInvert');
    this.wrap = parse.boolean('m_bWrap');
    this.remapBias = parse.float('m_flRemapBias', 0.5);
    this.setMethod = parse.enum('m_nSetMethod', ParticleSetMethod, ParticleSetMethod.PARTICLE_SET_REPLACE_VALUE);
    this.controlPoint = clamp(parse.int32('m_nScaleControlPoint', -1), -1, CONTROL_POINT_COUNT);
    this.component = clamp(parse.int32('m_nScaleControlPointField'), -1, 2);
    if (isAlphaField(this.fieldOutput)) {
      this.outputMin = saturate(this.outputMin);
      this.outputMax = saturate(this.outputMax);
    }
  }

  get writtenFields(): bigint { return fieldMask(this.fieldOutput); }

  addControlPointDefaults(defaults: ControlPointDefaults): void {
    defaults.addScale(this.controlPoint, this.component);
  }

  reset(): void { this.count = 0; }
  restart(): void { this.reset(); }

  protected initializeCall(run: ParticleSpan, particles: ParticleCollection, state: ParticleSystemState): void {
    let min = this.invert ? particles.count - this.inputMax - 1 : this.inputMin;
    let max = this.invert ? particles.count - this.inputMin - 1 : this.inputMax;
    if (this.controlPoint >= 0 && this.component !== -1) {
      const scale = state.getControlPoint(this.controlPoint).position.component(this.component);
      min = Math.trunc(f32(f32(min) * scale));
      max = Math.trunc(f32(f32(max) * scale));
    }

    // Only a call starting past the active range leaves the counter untouched.
    if (this.activeRange && this.count > max) return;
    const outputs = isScalarField(this.fieldOutput) ? run.floats(this.fieldOutput) : null;
    const integers = isIntegerField(this.fieldOutput) ? run.integers(this.fieldOutput) : null;
    for (let i = 0; i < run.length; i++) {
      if (outputs && (!this.activeRange || (this.count >= min && this.count <= max))) {
        let value = remapClamped(f32(this.count), f32(min), f32(max), this.outputMin, this.outputMax);
        if (this.remapBias !== 0.5) value = bias(saturate(value), this.remapBias);
        const current = outputs[i];
        value = this.scaleInitialRange
          ? f32(current * value)
          : applySetMethod(value, current, current, state.currentStep, this.setMethod);
        if (integers) integers[i] = toInt(value);
        else outputs[i] = value;
      }
      this.count++;
      if (this.wrap && this.count > max) this.count = 0;
    }
  }
}
