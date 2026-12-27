// Ported from ValveResourceFormat (MIT): ValveResourceFormat/Particles/Initializers/CreateAlongPath.cs.

import { writeVector } from '../buffer';
import type { ParticleCollection } from '../collection';
import { ParticleField, ParticleFloatRandomMode } from '../enums';
import { fieldMask } from '../fields';
import { ParticleFunctionInitializer } from '../functions';
import { getSubCollection, hasKey } from '../kv';
import { Vector3, f32, toInt } from '../numerics';
import { LiteralNumberProvider, type NumberProvider, RandomNumberProvider } from '../numberProviders';
import type { ParticleDefinitionParser } from '../parser';
import type { ParticleSpan } from '../span';
import type { ParticleSystemState } from '../state';
import { ParticlePathParameters, calculatePathValues, evaluatePath } from '../utils/particlePath';

export class CreateAlongPath extends ParticleFunctionInitializer {
  private readonly maxDistance: NumberProvider;
  private readonly pathParameter: NumberProvider;
  private readonly useRandomCPs: boolean;
  private readonly saveOffset: boolean;
  private readonly pathParams: ParticlePathParameters;

  constructor(parse: ParticleDefinitionParser) {
    super(parse);
    this.useRandomCPs = parse.boolean('m_bUseRandomCPs');
    this.saveOffset = parse.boolean('m_bSaveOffset');
    this.maxDistance = parse.numberProvider('m_fMaxDistance', parse.numberProvider('m_flMaxDistance', new LiteralNumberProvider(0)));

    // An omitted or untyped m_fT draws one uniform parameter per block of four.
    const block = hasKey(parse.data, 'm_fT') ? getSubCollection(parse.data, 'm_fT') : {};
    this.pathParameter = block !== null && !hasKey(block, 'm_nType')
      ? new RandomNumberProvider(parse.nested(block), false, ParticleFloatRandomMode.PF_RANDOM_MODE_VARYING)
      : parse.numberProvider('m_fT', new LiteralNumberProvider(0));
    this.pathParams = new ParticlePathParameters(parse).withClampedControlPoints();
  }

  get writtenFields(): bigint {
    return fieldMask(ParticleField.Position) | fieldMask(ParticleField.PositionPrevious) | fieldMask(ParticleField.HitboxOffsetPosition);
  }

  protected initializeCall(run: ParticleSpan, particles: ParticleCollection, state: ParticleSystemState): void {
    const distances = this.maxDistance.fillEvaluated(run, particles.currentSpan, state);
    const parameters = this.pathParameter.fillEvaluated(run, particles.currentSpan, state);
    const creationTimes = run.readFloats(ParticleField.CreationTime);
    const positions = run.vectors(ParticleField.Position);
    const previous = ParticleFunctionInitializer.spawnPreviousPositions(run, state);
    const offsets = this.saveOffset ? run.vectors(ParticleField.HitboxOffsetPosition) : null;

    for (let i = 0; i < run.length; i++) {
      let path = this.pathParams;
      if (this.useRandomCPs) {
        const span = path.endControlPointNumber - path.startControlPointNumber;
        const endCP = path.startControlPointNumber + 1 + toInt(f32(state.random.next() * span));
        path = path.withControlPoints(endCP - 1, endCP);
      }

      const { start, mid, end } = calculatePathValues(state, path, creationTimes[i]);
      const t = parameters[i];
      const distance = distances[i];
      const jitter = state.random.nextBetweenPerComponent(Vector3.splat(-distance), Vector3.splat(distance));
      const position = evaluatePath(start, mid, end, t).add(jitter);
      writeVector(positions, i, position);
      if (previous) writeVector(previous, i, position);
      if (offsets) writeVector(offsets, i, new Vector3(t, path.startControlPointNumber, path.endControlPointNumber));
    }
  }
}
