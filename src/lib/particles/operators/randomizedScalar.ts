// Shared inputs of VRF's RampScalarLinear, RampScalarSpline and OscillateScalar (MIT).

import type { ParticleField } from '../enums';
import { fieldMask } from '../fields';
import { ParticleFunctionOperator } from '../functions';
import type { ParticleDefinitionParser } from '../parser';
import type { ParticleRandom } from '../utils/random';

/** The three operators use the same particle-id table slots for the start and end of their window. */
export abstract class RandomizedScalar extends ParticleFunctionOperator {
  protected readonly outputField: number;
  protected readonly proportionalWindow: boolean;
  protected readonly spansLifetime: boolean;
  private readonly rateMin: number;
  private readonly rateMax: number;
  private readonly startMin: number;
  private readonly startMax: number;
  private readonly endMin: number;
  private readonly endMax: number;

  constructor(parse: ParticleDefinitionParser, defaultField: ParticleField) {
    super(parse);
    this.outputField = parse.particleField('m_nField', defaultField);
    this.rateMin = parse.float('m_RateMin');
    this.rateMax = parse.float('m_RateMax');
    this.startMin = parse.float('m_flStartTime_min');
    this.startMax = parse.float('m_flStartTime_max');
    this.endMin = parse.float('m_flEndTime_min', 1);
    this.endMax = parse.float('m_flEndTime_max', 1);
    this.proportionalWindow = parse.boolean('m_bProportionalOp', true);
    this.spansLifetime = this.proportionalWindow && this.startMin === 0 && this.startMax === 0 && this.endMin === 1 && this.endMax === 1;
  }

  get storedFields(): bigint { return fieldMask(this.outputField); }

  protected startTime(random: ParticleRandom, id: number): number {
    return random.forParticleBetween(id, 11, this.startMin, this.startMax);
  }

  protected endTime(random: ParticleRandom, id: number): number {
    return random.forParticleBetween(id, 12, this.endMin, this.endMax);
  }

  protected rate(random: ParticleRandom, id: number, offset: number): number {
    return random.forParticleBetween(id, offset, this.rateMin, this.rateMax);
  }
}
