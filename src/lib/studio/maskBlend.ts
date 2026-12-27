import { MathUtils, Quaternion, Vector3, type AnimationClip } from 'three';
import type { BakedMotion } from './bake';
import { contactsAt, contactTrack, detectContacts, solePosition, type FootSample } from './footLock';
import { clipSamplers, wrapTime } from './motion';
import { Pose, type Rig } from './rigMapping';

export type Mask = 'upper' | 'arms' | 'right' | 'full';

export function maskWeights(rig: Rig, mask: Mask) {
  const weights = new Float64Array(rig.nodes.length);
  rig.nodes.forEach((node, i) => {
    const role = rig.roleAt[i];
    if (/rider|wing|tail|cloth|skirt|(?:^|_)fx|jiggle|krill|iktarget|twist/i.test(node.name)) return;
    if (role === 'root') return;
    if (mask === 'full' && role) weights[i] = 1;
    else if (/weapon|gun|book|sword/i.test(node.name)) weights[i] = mask === 'right' && /_L$/i.test(node.name) ? 0 : 1;
    else if (role && /^(?:upperArm|lowerArm|clavicle|hand|thumb|index|middle|ring|pinky)/.test(role)) {
      weights[i] = mask !== 'right' || role.endsWith('_R') ? 1 : 0;
    } else if (role === 'hips' || (role && /Leg|foot|toe/.test(role))) weights[i] = 0;
    else if (role?.startsWith('spine')) weights[i] = mask === 'upper' ? [0.25, 0.55, 0.85, 0.85][Number(role.at(-1))] : 0;
    else if (role === 'head' || role === 'neck') weights[i] = mask === 'upper' ? 1 : 0;
    else if (!rig.excluded[i] && rig.parents[i] >= 0) weights[i] = weights[rig.parents[i]];
  });
  return weights;
}

export function nativeLayer(rig: Rig, clip: AnimationClip, mask: Mask) {
  const weights = maskWeights(rig, mask);
  const samplers = clipSamplers(rig, clip).filter(s => weights[s.index] > 0);
  const indices = [...new Set(samplers.map(s => s.index))];
  const rotation = new Quaternion(), position = new Vector3();
  const driven = new Set(rig.order);
  return {
    indices,
    apply(pose: Pose, seconds: number, amount: number) {
      const t = clip.duration > 0 ? wrapTime(seconds, clip.duration) : 0;
      for (const { index, channel, at } of samplers) {
        const w = MathUtils.clamp(amount * weights[index], 0, 1);
        if (!w) continue;
        const j = pose.joints[index], values = at(t);
        const base = driven.has(index) ? j : rig.bind.joints[index];
        if (channel === 'quaternion') j.q.copy(base.q).slerp(rotation.fromArray(values).normalize(), w).normalize();
        if (channel === 'position') j.p.copy(base.p).lerp(position.fromArray(values), w);
        if (channel === 'scale') j.s = MathUtils.lerp(base.s, values[0], w);
      }
      pose.update(rig.order);
    },
  };
}

/** Full native is the only layer allowed to replace the dancer's footsteps.
 * Derive its actual stance windows after blending, so a native kick cannot
 * be pinned down by an unrelated dance contact. Keep pins and gaze live. */
export function nativeSupportTake(rig: Rig, take: BakedMotion, clip: AnimationClip, amount: number): BakedMotion {
  if (amount <= 0) return take;
  const layer = nativeLayer(rig, clip, 'full');
  const movesLegs = layer.indices.some(i => i === rig.hips || /Leg|foot|toe/.test(rig.roleAt[i] ?? ''));
  if (!movesLegs) return take;
  const pose = new Pose(rig);
  const tracks: FootSample[][] = [[], []];
  const count = take.contacts[0].length;
  for (let i = 0; i < count; i++) {
    const seconds = take.dt * i;
    take.sample(seconds, pose);
    layer.apply(pose, seconds, amount);
    take.shoes.forEach((shoe, k) => tracks[k].push({
      position: solePosition(pose, shoe), orientation: pose.joints[rig.legs[k].end].rotation.clone(),
    }));
  }
  const cyclic = tracks.every(samples => samples[0].position.distanceTo(samples[count - 1].position) < rig.legLength * 0.05);
  const contacts = tracks.map(samples => {
    // A clip's native shoe height can differ from the dancer's bind height.
    // Limit this tolerance so a hovering clip stays airborne.
    const heights = samples.map(sample => sample.position.y).sort((a, b) => a - b);
    const floor = Math.min(heights[Math.floor(count * 0.025)], rig.legLength * 0.08);
    const down = detectContacts(samples.map(sample => sample.position), take.dt, rig.legLength, floor);
    return contactTrack(samples, down, take.dt, cyclic);
  });
  return {
    ...take, contacts,
    sample(seconds, out) {
      take.sample(seconds, out);
      return contactsAt(contacts, seconds / take.dt, cyclic);
    },
  };
}
