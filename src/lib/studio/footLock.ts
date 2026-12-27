import { MathUtils, Quaternion, Vector3 } from 'three';
import type { ModelAttachment } from '../../types/modelAttachment';
import { solveTwoBoneIK, supportCorrection } from './ik';
import { Pose, SIDES, within, type Rig, type Side } from './rigMapping';
import { skinBounds, supportHeight, type FootSurface } from './skinBounds';

export interface Shoe {
  bone: number;
  offset: Vector3;
  path: number[];
  attached: boolean;
  surface?: FootSurface;
}

export function solePosition(pose: Pose, shoe: Shoe) {
  for (const i of shoe.path) pose.updateJoint(i);
  const joint = pose.joints[shoe.bone];
  const marker = shoe.offset.clone().multiplyScalar(joint.scale).applyQuaternion(joint.rotation).add(joint.world);
  if (shoe.surface) marker.y = pose.joints[shoe.surface.ankle].world.y + supportHeight(shoe.surface, pose);
  return marker;
}

export function calibrateShoes(rig: Rig, attachments: readonly ModelAttachment[] = [], up = new Vector3(0, 1, 0)) {
  const { bind, legs, roles, legLength } = rig;
  const { shoes } = skinBounds(rig);
  const toes = SIDES.map((s, i) => roles[`toe_${s}`] ?? legs[i].end);
  const lowest = Math.min(...toes.map(i => bind.joints[i].world.dot(up)));
  const floor = Math.abs(lowest) < legLength * 0.12 ? 0 : lowest - legLength * 0.04;
  return SIDES.map((side, i): Shoe => {
    const foot = legs[i].end;
    const socket = attachments.find(a => a.name.toLowerCase() === `sole_${side}`.toLowerCase());
    const bone = socket && rig.names.get(socket.bone);
    if (socket && bone !== undefined && bone >= 0 && within(rig.parents, bone, foot)
      && socket.position.length === 3 && socket.position.every(Number.isFinite)) {
      const path = [];
      for (let j = bone; j !== foot; j = rig.parents[j]) path.unshift(j);
      const shoe = { bone, offset: new Vector3(...socket.position), path, attached: true, surface: shoes[i] };
      if (solePosition(bind, shoe).distanceTo(bind.joints[foot].world) < legLength * 0.6) return shoe;
    }
    const toe = bind.joints[toes[i]];
    const offset = up.clone().multiplyScalar(floor - toe.world.dot(up)).applyQuaternion(toe.rotation.clone().invert()).divideScalar(toe.scale);
    return { bone: toes[i], path: [], offset, attached: false, surface: shoes[i] };
  });
}

export interface FootSample {
  position: Vector3;
  orientation: Quaternion;
}

export interface Contact extends FootSample {
  planted: boolean;
  weight: number;
}

export interface FootMetrics {
  p95SlipPct: number;
  maxSlipPct: number;
  leftPlanted: boolean;
  rightPlanted: boolean;
}

export const EMPTY_METRICS: FootMetrics = { p95SlipPct: 0, maxSlipPct: 0, leftPlanted: false, rightPlanted: false };

export function slipStats(values: readonly number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return { p95SlipPct: sorted[Math.ceil(sorted.length * 0.95) - 1] ?? 0, maxSlipPct: sorted.at(-1) ?? 0 };
}

/** Mark a contact only after sustained low motion. All points must include the
 * actor path, so a moving root cancels the matching backward motion of a shoe. */
export function detectContacts(points: readonly Vector3[], dt: number, leg: number, floor = 0) {
  const result: boolean[] = [];
  let hold = 0, down = false;
  points.forEach((point, i) => {
    const before = points[Math.max(0, i - 1)], after = points[Math.min(points.length - 1, i + 1)];
    const interval = dt * (i && i < points.length - 1 ? 2 : 1);
    const speed = Math.hypot(after.x - before.x, after.z - before.z) / (interval * leg);
    const height = (point.y - floor) / leg;
    if (height > 0.04 || speed > 0.2) down = false;
    if (!down) {
      hold = height < 0.02 && speed < 0.1 ? hold + 1 : 0;
      if (hold * dt >= 0.05) {
        down = true;
        for (let j = i - hold + 1; j < i; j++) result[j] = true;
        hold = 0;
      }
    }
    result.push(down);
  });
  return result;
}

function median(values: number[]) {
  values.sort((a, b) => a - b);
  const i = values.length >> 1;
  return values.length % 2 ? values[i] : (values[i - 1] + values[i]) / 2;
}

/** Immutable anchors indexed by take time make a direct seek equivalent to playback.
 * The transition lies outside the actual stance so a marked support is fully locked. */
export function contactTrack(samples: readonly FootSample[], down: readonly boolean[], dt: number, loop: boolean) {
  const n = samples.length;
  const contacts: (Contact | undefined)[] = new Array(n);
  const fade = Math.max(1, Math.round(0.075 / dt));
  const start = loop ? Math.max(0, down.indexOf(false)) : 0;
  const wrap = (i: number) => (i + n) % n;
  const index = (i: number) => loop ? wrap(i) : i;
  for (let i = start; i < start + n;) {
    if (!down[index(i)]) { i++; continue; }
    const a = i, support: FootSample[] = [];
    while (i < start + n && down[index(i)]) support.push(samples[index(i++)]);
    const position = new Vector3(median(support.map(p => p.position.x)), 0, median(support.map(p => p.position.z)));
    const orientation = support[Math.floor(support.length / 2)].orientation;
    for (let j = a - fade + 1; j < i + fade - 1; j++) {
      const k = index(j);
      if (k < 0 || k >= n) continue;
      const distance = Math.max(0, a - j, j - i + 1);
      const weight = 1 - MathUtils.smoothstep(distance, 0, fade);
      if ((contacts[k]?.weight ?? 0) < weight) contacts[k] = { position, orientation, weight, planted: distance === 0 };
    }
  }
  return contacts;
}

export function contactsAt(tracks: (Contact | undefined)[][], frame: number, cyclic: boolean) {
  const index = Math.max(0, Math.floor(frame + 1e-8));
  return tracks.map(track => track[index >= track.length && cyclic ? 0 : Math.min(track.length - 1, index)]);
}

export function footPass(rig: Rig, pose: Pose, shoes: Shoe[], contacts: (Contact | undefined)[],
  enabled: boolean, pins: Partial<Record<Side, Vector3>> = {}, pelvisPinned = false) {
  const { legs, legLength, hips } = rig;
  const goals = legs.flatMap((leg, i) => {
    const foot = pose.joints[leg.end], pin = pins[SIDES[i]];
    if (pin) return [{ leg, target: pin, weight: 1, orientation: foot.rotation.clone(), i }];
    if (!enabled) return [];
    const contact = contacts[i], sole = solePosition(pose, shoes[i]);
    if (!contact && sole.y >= 0) return [];
    const weight = contact?.weight ?? 0;
    const orientation = foot.rotation.clone().slerp(contact?.orientation ?? foot.rotation, weight);
    const offset = sole.clone().sub(foot.world).applyQuaternion(foot.rotation.clone().invert()).applyQuaternion(orientation);
    const { surface } = shoes[i];
    if (surface) {
      const marker = pose.joints[shoes[i].bone];
      offset.copy(shoes[i].offset).multiplyScalar(marker.scale).applyQuaternion(marker.rotation)
        .add(marker.world).sub(foot.world).applyQuaternion(foot.rotation.clone().invert()).applyQuaternion(orientation);
      offset.y = supportHeight(surface, pose, orientation);
    }
    if (contact) sole.lerp(contact.position, weight);
    sole.y = Math.max(0, sole.y);
    return [{ leg, target: sole.sub(offset), weight: contact ? weight : 1, orientation, i }];
  });
  const correction = pelvisPinned ? 0 : supportCorrection(pose, goals, legLength * 0.13);
  if (correction !== 0) {
    pose.setPosition(hips, pose.joints[hips].world.clone().addScaledVector(new Vector3(0, 1, 0), correction));
    pose.update(rig.order);
  }
  const clamped: Side[] = [];
  for (const { leg, target, orientation, i } of goals) {
    const pole = new Vector3(i === 0 ? 0.19 : -0.19, 0, 1)
      .applyQuaternion(pose.yaw).multiplyScalar(legLength).add(pose.joints[leg.upper].world);
    if (solveTwoBoneIK(pose, leg, target, pole, { orientation }).clamped) clamped.push(SIDES[i]);
  }
  if (goals.length) pose.update(rig.order);
  const planted = contacts.map((contact, i) => !!contact?.planted && !pins[SIDES[i]]);
  const slip = contacts.flatMap((contact, i) => {
    if (!contact || !planted[i]) return [];
    const p = solePosition(pose, shoes[i]);
    return [100 * Math.hypot(p.x - contact.position.x, p.z - contact.position.z) / legLength];
  });
  return { correction, clamped, slip, leftPlanted: planted[0], rightPlanted: planted[1] };
}
