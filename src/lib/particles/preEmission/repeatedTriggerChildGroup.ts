// Ported from ValveResourceFormat (MIT): ValveResourceFormat/Particles/PreEmissionOperators/RepeatedTriggerChildGroup.cs.

import { ParticleFunctionPreEmissionOperator } from '../functions';
import { f32, toInt } from '../numerics';
import { LiteralNumberProvider, type NumberProvider } from '../numberProviders';
import type { ParticleDefinitionParser } from '../parser';
import type { ParticleSystemSimulation } from '../simulation';
import type { ParticleSystemState } from '../state';

export class RepeatedTriggerChildGroup extends ParticleFunctionPreEmissionOperator {
  private readonly groupId: number;
  private readonly clusterRefireTime: NumberProvider;
  private readonly clusterSize: NumberProvider;
  private readonly clusterCooldown: NumberProvider;
  private readonly limitChildCount: boolean;
  private readonly candidates: ParticleSystemSimulation[] = [];
  private currentClusterSize: number | null = null;
  private firedInCluster = 0;
  private nextFireTime = -1;

  constructor(parse: ParticleDefinitionParser) {
    super(parse);
    this.groupId = parse.int32('m_nChildGroupID', 1);
    this.clusterRefireTime = parse.numberProvider('m_flClusterRefireTime', new LiteralNumberProvider(0));
    this.clusterSize = parse.numberProvider('m_flClusterSize', new LiteralNumberProvider(0));
    this.clusterCooldown = parse.numberProvider('m_flClusterCooldown', new LiteralNumberProvider(0));
    this.limitChildCount = parse.boolean('m_bLimitChildCount');
  }

  initialize(state: ParticleSystemState): void {
    this.currentClusterSize = null;
    this.firedInCluster = 0;
    this.nextFireTime = -1;
    state.data?.holdChildrenInGroup(this.groupId);
  }

  restart(state: ParticleSystemState): void {
    this.initialize(state);
  }

  operate(state: ParticleSystemState): void {
    const simulation = state.data;
    if (state.emissionStopped || simulation === null) return;

    // Only the size input is sampled on steps between fires.
    const size = toInt(this.clusterSize.nextNumber(state));
    if (this.currentClusterSize === null) {
      simulation.holdChildrenInGroup(this.groupId);
      this.currentClusterSize = size;
    }

    for (const child of simulation.children) {
      if (child.groupId === this.groupId && child.isFinished()) child.hold(true);
    }
    if (state.age < this.nextFireTime) return;

    this.candidates.length = 0;
    for (const child of simulation.children) {
      if (this.limitChildCount && this.candidates.length >= state.particleCount) break;
      if (child.groupId === this.groupId && child.renderState.age < 0) this.candidates.push(child);
    }
    if (this.candidates.length > 0) {
      const chosen = this.candidates[state.random.nextIndex(this.candidates.length)];
      chosen.renderState.age = 0;
      chosen.restart();
      this.firedInCluster++;
    }

    // An empty attempt still consumes the interval. A cluster fires size + 1 times.
    this.nextFireTime = f32(state.age + this.clusterRefireTime.nextNumber(state));
    if (this.firedInCluster > this.currentClusterSize) {
      this.nextFireTime = f32(this.nextFireTime + this.clusterCooldown.nextNumber(state));
      this.firedInCluster = 0;
      this.currentClusterSize = size;
    }
  }
}
