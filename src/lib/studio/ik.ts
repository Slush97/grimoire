import { MathUtils, Quaternion, Vector3 } from 'three';
import { lengths, type LimbChain, type Pose } from './rigMapping';

const EPS = 1e-10;

function perpendicular(axis: Vector3) {
  const v = Math.abs(axis.x) < 0.8 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
  return v.addScaledVector(axis, -v.dot(axis)).normalize();
}

/** The half turn is underdetermined. Keep it in the chosen bend plane. */
export function swingBetween(from: Vector3, to: Vector3, normal?: Vector3) {
  const a = from.clone().normalize(), b = to.clone().normalize();
  if (a.dot(b) < -1 + 1e-10) {
    const axis = normal?.clone().addScaledVector(a, -normal.dot(a));
    return new Quaternion().setFromAxisAngle(axis && axis.lengthSq() > EPS ? axis.normalize() : perpendicular(a), Math.PI);
  }
  return new Quaternion().setFromUnitVectors(a, b);
}

export function twoBoneTargets(hip: Vector3, knee: Vector3, ankle: Vector3, goal: Vector3, pole: Vector3, lastBend?: Vector3) {
  const a = knee.distanceTo(hip), b = ankle.distanceTo(knee);
  if (Math.min(a, b) < 1e-10) throw new Error('Zero length IK segment');
  const epsilon = Math.min(1e-5 * (a + b), Math.min(a, b) / 2);
  const x = goal.clone().sub(hip);
  const distance = x.length();
  if (distance < epsilon * 0.01) x.copy(ankle).sub(hip);
  if (x.lengthSq() < epsilon * epsilon) x.copy(knee).sub(hip);
  x.normalize();
  const reach = MathUtils.clamp(distance, Math.abs(a - b) + epsilon, a + b - epsilon);
  const project = (v: Vector3) => v.addScaledVector(x, -v.dot(x));
  let bend = project(pole.clone().sub(hip));
  if (bend.lengthSq() < epsilon * epsilon && lastBend) bend = project(lastBend.clone());
  if (bend.lengthSq() < epsilon * epsilon) bend = project(knee.clone().sub(hip));
  if (bend.lengthSq() < epsilon * epsilon) bend = perpendicular(x);
  bend.normalize();

  const along = (a * a - b * b + reach * reach) / (2 * reach);
  const height = Math.sqrt(Math.max(0, a * a - along * along));
  return {
    middle: hip.clone().addScaledVector(x, along).addScaledVector(bend, height),
    end: hip.clone().addScaledVector(x, reach), bend, normal: new Vector3().crossVectors(x, bend),
    clamped: Math.abs(distance - reach) > 1e-10, reach, requested: distance,
  };
}

interface IKOptions {
  weight?: number;
  orientation?: Quaternion;
  lastBend?: Vector3;
}

/** Update any intervening unowned joints too (e.g. a twist pivot). */
function updatePath(pose: Pose, start: number, end: number) {
  if (start === end) return;
  if (end < 0) throw new Error('Reversed IK chain');
  updatePath(pose, start, pose.parents[end]);
  pose.updateJoint(end);
}

export function solveTwoBoneIK(pose: Pose, chain: LimbChain, goal: Vector3, pole: Vector3, options: IKOptions = {}) {
  const { upper, lower, end } = chain;
  const a = pose.joints[upper], b = pose.joints[lower], c = pose.joints[end];
  const result = twoBoneTargets(a.world, b.world, c.world, goal, pole, options.lastBend);
  const weight = MathUtils.clamp(options.weight ?? 1, 0, 1);
  if (weight > 0) {
    const saved = c.rotation.clone();
    const prevUpper = a.q.clone(), prevLower = b.q.clone();
    const upperSwing = swingBetween(b.world.clone().sub(a.world), result.middle.clone().sub(a.world), result.normal);
    pose.setRotation(upper, upperSwing.multiply(a.rotation));
    updatePath(pose, upper, end);
    const lowerSwing = swingBetween(c.world.clone().sub(b.world), result.end.clone().sub(b.world), result.normal);
    pose.setRotation(lower, lowerSwing.multiply(b.rotation));
    if (weight < 1) {
      a.q.slerp(prevUpper, 1 - weight);
      b.q.slerp(prevLower, 1 - weight);
      pose.updateJoint(upper);
    }
    updatePath(pose, upper, end);
    if (options.orientation) saved.slerp(options.orientation, weight);
    pose.setRotation(end, saved);
  }
  return { ...result, residual: c.world.distanceTo(goal) };
}

/** Vertical displacement closest to zero that can satisfy both outer reach spheres. */
export function supportCorrection(pose: Pose, goals: { leg: LimbChain; target: Vector3; weight: number }[], limit: number) {
  let low = -limit, high = limit;
  for (const { leg, target, weight } of goals) {
    const hip = pose.joints[leg.upper].world;
    const [a, b] = lengths(pose, leg);
    // The goal already interpolates from the animated sole to the anchor.
    // Only fade the knee's extension margin. Scaling the reach interval as
    // well can leave a partially planted leg outside its own reach sphere.
    const radius = (a + b) * (1 - Math.max(1e-5, weight * 0.001));
    const vertical = Math.sqrt(Math.max(0, radius ** 2 - (target.x - hip.x) ** 2 - (target.z - hip.z) ** 2));
    low = Math.max(low, target.y - hip.y - vertical);
    high = Math.min(high, target.y - hip.y + vertical);
  }
  return MathUtils.clamp(low <= high ? MathUtils.clamp(0, low, high) : (low + high) / 2, -limit, limit);
}
