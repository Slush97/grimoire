import { MathUtils, Quaternion, Vector3 } from 'three';
import { swingBetween } from './ik';
import { anatomyFrame, chain, Pose, SIDES, within, type Rig } from './rigMapping';

export interface Calibration {
  armElevation: number;
  yaw: 0 | 90 | 180 | 270;
  /** Fraction of a leg, independent of the file's unit. */
  hipHeight: number;
  travel: boolean;
}

export const DEFAULT_CALIBRATION: Calibration = { armElevation: 0, yaw: 0, hipHeight: 0, travel: false };

const UP = new Vector3(0, 1, 0);

export function continuous(previous: Quaternion, next: Quaternion) {
  if (previous.dot(next) < 0) next.set(-next.x, -next.y, -next.z, -next.w);
  return next;
}

export function swingTwist(change: Quaternion, axis: Vector3) {
  const dot = change.x * axis.x + change.y * axis.y + change.z * axis.z;
  const twist = new Quaternion(axis.x * dot, axis.y * dot, axis.z * dot, change.w);
  if (twist.lengthSq() < 1e-12) twist.identity();
  else twist.normalize();
  return { swing: change.clone().multiply(twist.clone().invert()).normalize(), twist };
}

/** Twist leaves are children of an already rotated link. Add only a fraction of
 * the distal roll. A helper on the path to the wrist needs endpoint compensation. */
export function twistDriver(rig: Rig) {
  const links: { start: number; end: number; helpers: number[]; axis: Vector3 }[] = [];
  for (const side of SIDES) for (const kind of ['leg', 'arm'] as const) {
    const limb = chain(rig.roles, kind, side);
    if (!limb) continue;
    for (const [start, end] of [[limb.upper, limb.lower], [limb.lower, limb.end]]) {
      const helpers = rig.nodes.flatMap((node, i) => rig.parents[i] === start && /_twist\d*$/i.test(node.name) ? [i] : []);
      if (!helpers.length) continue;
      const axis = rig.bind.joints[end].world.clone().sub(rig.bind.joints[start].world)
        .applyQuaternion(rig.bind.joints[start].rotation.clone().invert()).normalize();
      helpers.sort((a, b) => rig.bind.joints[a].p.dot(axis) - rig.bind.joints[b].p.dot(axis));
      links.push({ start, end, helpers, axis });
    }
  }
  return (pose: Pose) => {
    for (const { start, end, helpers, axis } of links) {
      const parent = pose.joints[start], distal = pose.joints[end];
      const relative = parent.rotation.clone().invert().multiply(distal.rotation)
        .multiply(rig.bind.joints[end].rotation.clone().invert()).multiply(rig.bind.joints[start].rotation);
      const { twist } = swingTwist(relative, axis);
      const desired = distal.rotation.clone();
      helpers.forEach((helper, index) => {
        pose.joints[helper].q.identity().slerp(twist, (index + 1) / (helpers.length + 1)).multiply(rig.bind.joints[helper].q);
        pose.updateJoint(helper);
        if (within(rig.parents, end, helper)) {
          pose.update(rig.order);
          pose.setRotation(end, desired);
          pose.update(rig.order);
        }
      });
    }
  };
}

function matchLimbDirections(source: Rig, target: Rig, calibration: Pose, basis: Quaternion) {
  for (const side of SIDES) for (const kind of ['arm', 'leg'] as const) {
    const s = chain(source.roles, kind, side), t = chain(target.roles, kind, side);
    if (!s || !t) continue;
    for (const [a, b, c, d] of [[s.upper, s.lower, t.upper, t.lower], [s.lower, s.end, t.lower, t.end]]) {
      const direction = source.bind.joints[b].world.clone().sub(source.bind.joints[a].world).applyQuaternion(basis);
      const old = calibration.joints[d].world.clone().sub(calibration.joints[c].world);
      if (!direction.lengthSq() || !old.lengthSq()) continue;
      const swing = swingBetween(old, direction);
      calibration.setRotation(c, swing.multiply(calibration.joints[c].rotation));
      calibration.update(target.order);
    }
    if (kind === 'leg') calibration.setRotation(t.end, target.bind.joints[t.end].rotation);
    calibration.update(target.order);
  }
}

function spineWeights(target: Rig) {
  const { spines, bind, roles } = target;
  const lengths = spines.map((i, k) => {
    const child = spines[k + 1] ?? roles.neck ?? roles.head;
    return child === undefined ? bind.joints[i].p.length() : bind.joints[i].world.distanceTo(bind.joints[child].world);
  });
  const total = lengths.reduce((s, n) => s + n, 0);
  let sum = 0;
  return spines.map((_, i) => total > 0 ? (sum += lengths[i]) / total : (i + 1) / spines.length);
}

export interface TransferOptions {
  calibration?: Calibration;
  alignLimbs?: boolean;
  /** Hips-only locomotion estimated from the horizontal displacement over a take. */
  hipPath?: Vector3;
  initialRoot?: Vector3;
  basis?: Quaternion;
}

export function createTransfer(source: Rig, target: Rig, options: TransferOptions = {}) {
  const settings = options.calibration ?? DEFAULT_CALIBRATION;
  const sourceAxes = anatomyFrame(source);
  const basis = options.basis?.clone() ?? anatomyFrame(target).multiply(sourceAxes.clone().invert());
  const inverse = basis.clone().invert();
  const up = UP.clone().applyQuaternion(sourceAxes);
  const turn = new Quaternion().setFromAxisAngle(UP, MathUtils.degToRad(settings.yaw));
  const scale = (target.legLengths[0] / source.legLengths[0] + target.legLengths[1] / source.legLengths[1]) / 2;
  const sourceCal = new Pose(source).copy(source.bind);
  const targetCal = new Pose(target).copy(target.bind);
  if (options.alignLimbs) matchLimbDirections(source, target, targetCal, basis);
  for (const side of SIDES) {
    const arm = source.roles[`upperArm_${side}`];
    if (arm === undefined || !settings.armElevation) continue;
    const angle = MathUtils.degToRad(settings.armElevation) * (side === 'L' ? 1 : -1);
    const lift = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1).applyQuaternion(sourceAxes), angle);
    sourceCal.setRotation(arm, lift.multiply(sourceCal.joints[arm].rotation));
    sourceCal.update(source.order);
  }

  const srcRoot = source.roles.root;
  const rootCarriesHips = srcRoot !== undefined && within(source.parents, source.hips, srcRoot);
  const origin = srcRoot === undefined ? new Vector3() : sourceCal.joints[srcRoot].world;
  const rootZero = options.initialRoot ?? origin;
  const invCal = sourceCal.joints.map(j => j.rotation.clone().invert());
  const map = target.roleAt.map(role => role && role !== 'root' ? source.roles[role] : undefined);
  const distribute = source.spines.length && target.spines.length && (source.spines.length !== target.spines.length
    || target.spines.some(i => map[i] === undefined));
  const weights = spineWeights(target);
  const untwist = new Quaternion(), displacement = new Vector3(), residual = new Vector3();
  const hipsDelta = new Quaternion(), chestDelta = new Quaternion(), goal = new Quaternion();
  const previous: Quaternion[] = [];
  function delta(point: Pose, i: number, out: Quaternion) {
    // Ws * inverse(WsCal), stripped of separately staged yaw, in target coordinates.
    return out.copy(basis).multiply(untwist).multiply(point.joints[i].rotation)
      .multiply(invCal[i]).multiply(inverse).normalize();
  }

  function sample(input: Pose, output: Pose, fraction: number) {
    output.yaw.copy(turn);
    displacement.set(0, 0, 0);
    untwist.identity();
    residual.copy(input.joints[source.hips].world);
    if (srcRoot !== undefined) {
      const root = input.joints[srcRoot];
      displacement.copy(root.world).sub(rootZero);
      const { twist } = swingTwist(goal.copy(root.rotation).multiply(invCal[srcRoot]), up);
      if (settings.travel) output.yaw.multiply(basis).multiply(twist).multiply(inverse);
      if (rootCarriesHips) {
        untwist.copy(twist).invert();
        residual.sub(root.world).applyQuaternion(untwist).add(origin);
      }
    }
    if (options.hipPath) {
      displacement.addScaledVector(options.hipPath, fraction);
      residual.addScaledVector(options.hipPath, -fraction);
    }
    output.travel.copy(displacement).applyQuaternion(basis).applyQuaternion(turn).multiplyScalar(scale);
    // In-place strips stage travel, but a jump authored on the root must
    // still leave the floor regardless of whether the pelvis is a child.
    if (!settings.travel) output.travel.set(0, output.travel.y, 0);
    residual.sub(sourceCal.joints[source.hips].world).applyQuaternion(basis).multiplyScalar(scale)
      .add(targetCal.joints[target.hips].world).applyQuaternion(output.yaw).add(output.travel);
    residual.y += settings.hipHeight * target.legLength;

    if (distribute) {
      delta(input, source.hips, hipsDelta);
      delta(input, source.spines.at(-1)!, chestDelta);
    }
    for (const i of target.order) {
      const joint = output.joints[i], cal = targetCal.joints[i];
      joint.p.copy(cal.p);
      joint.s = cal.s;
      const src = map[i];
      const spine = distribute ? target.spines.indexOf(i) : -1;
      if (spine >= 0 || src !== undefined) {
        // Shortest-arc slerp is exp(w log(Dchest * inverse(Dhips))) * Dhips.
        if (spine >= 0) goal.slerpQuaternions(hipsDelta, chestDelta, weights[spine]);
        else delta(input, src!, goal);
        output.setRotation(i, goal.multiply(cal.rotation).premultiply(output.yaw));
        if (previous[i]) continuous(previous[i], joint.q);
        (previous[i] ??= new Quaternion()).copy(joint.q);
      } else {
        joint.q.copy(cal.q);
        output.updateJoint(i);
      }
      if (i === target.hips) output.setPosition(i, residual);
    }
  }
  return { sample, scale, basis, sourceCal, targetCal };
}
