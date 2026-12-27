// Ported from ValveResourceFormat (MIT): ValveResourceFormat/Particles/Constraints/BoxConstraint.cs.

import { readVector, writeVector } from '../buffer';
import type { ParticleCollection } from '../collection';
import { ParticleField } from '../enums';
import { fieldMask } from '../fields';
import { ParticleFunctionConstraint } from '../functions';
import { Vector3, maxV, minV, transform } from '../numerics';
import type { ParticleDefinitionParser } from '../parser';
import type { ParticleSystemState } from '../state';
import { LiteralVectorProvider, type VectorProvider } from '../vectorProviders';

export class BoxConstraint extends ParticleFunctionConstraint {
  private readonly min: VectorProvider;
  private readonly max: VectorProvider;
  private readonly controlPoint: number;
  private readonly localSpace: boolean;
  private readonly accountForRadius: boolean;

  constructor(parse: ParticleDefinitionParser) {
    super(parse);
    this.min = parse.collectionVectorProvider('m_vecMin', new LiteralVectorProvider(Vector3.zero));
    this.max = parse.collectionVectorProvider('m_vecMax', new LiteralVectorProvider(Vector3.zero));
    this.controlPoint = parse.int32('m_nCP');
    this.localSpace = parse.boolean('m_bLocalSpace');
    this.accountForRadius = parse.boolean('m_bAccountForRadius');
  }

  get storedFields(): bigint { return fieldMask(ParticleField.Position); }

  applyConstraint(particles: ParticleCollection, _frameTime: number, state: ParticleSystemState): boolean {
    const min = this.min.nextVector(state);
    const max = this.max.nextVector(state);
    const cp = this.controlPoint === -1 ? null : state.getControlPoint(this.controlPoint);
    const origin = cp?.position ?? Vector3.zero;
    const toWorld = cp && this.localSpace ? cp.getTransform() : null;
    const toBox = toWorld?.invert();
    if (toWorld && !toBox) return false;

    const current = particles.currentSpan;
    const positions = current.vectors(ParticleField.Position);
    const radii = this.accountForRadius ? current.readFloats(ParticleField.Radius) : null;
    let moved = false;
    for (let i = 0; i < current.length; i++) {
      const position = readVector(positions, i);
      const local = toBox ? transform(position, toBox) : position.sub(origin);
      const radius = radii ? Vector3.splat(radii[i]) : null;
      // When bounds cross, the minimum wins with radius and the maximum wins without.
      const clamped = radius
        ? maxV(min.add(radius), minV(max.sub(radius), local))
        : minV(maxV(local, min), max);
      if (clamped.equals(local)) continue;
      writeVector(positions, i, toWorld ? transform(clamped, toWorld) : clamped.add(origin));
      moved = true;
    }
    return moved;
  }
}
