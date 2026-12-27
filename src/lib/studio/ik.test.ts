import { describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { solveTwoBoneIK, twoBoneTargets } from './ik';
import { chain, lengths, Pose } from './rigMapping';
import { solveGaze } from './gaze';
import { makeRig } from './testRig';

describe('analytic IK', () => {
  it('solves both arms and legs and restores anatomical orientation', () => {
    const rig = makeRig({ tilt: 0.4, size: 0.23 });
    for (const kind of ['leg', 'arm'] as const) for (const side of ['L', 'R'] as const) {
      const pose = new Pose(rig), limb = chain(rig.roles, kind, side)!;
      const [a, b] = lengths(pose, limb);
      const target = pose.joints[limb.upper].world.clone().add(new Vector3(0.1, -0.73, 0.18).multiplyScalar(a + b));
      const orientation = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -0.65);
      const result = solveTwoBoneIK(pose, limb, target, new Vector3(0, 1, 1), { orientation });
      expect(result.clamped).toBe(false);
      expect(result.residual).toBeLessThan(1e-10);
      expect(pose.joints[limb.end].rotation.angleTo(orientation)).toBeLessThan(1e-6);
      expect(lengths(pose, limb)[0]).toBeCloseTo(a, 10);
      expect(lengths(pose, limb)[1]).toBeCloseTo(b, 10);
    }
  });
  it('is finite for coincident, parallel, antiparallel and unreachable targets', () => {
    const rig = makeRig(), limb = rig.legs[0];
    for (const distance of [0, 1e-8, 0.5, 1, 1.5]) for (const sign of [-1, 1]) {
      const p = new Pose(rig);
      const hip = p.joints[limb.upper].world;
      const result = solveTwoBoneIK(p, limb, hip.clone().add(new Vector3(0, distance * rig.legLength, 0)),
        hip.clone().add(new Vector3(0, sign, 0)));
      expect(result.clamped).toBe(distance !== 0.5);
      expect(p.joints[limb.end].world.distanceTo(result.end)).toBeLessThan(1e-9);
      expect(p.joints[limb.lower].q.length()).toBeCloseTo(1, 12);
    }
    const goal = twoBoneTargets(new Vector3(), new Vector3(0, -1, 0), new Vector3(0, -2, 0),
      new Vector3(0, -1, 0), new Vector3(), new Vector3(0, 0, 1));
    expect(goal.middle.z).toBeGreaterThan(0);
  });
  it('does not accumulate corrections with zero or partial weight', () => {
    const rig = makeRig(), leg = rig.legs[0], pose = new Pose(rig);
    const target = new Vector3(0.1, 0.38, 0.22), pole = new Vector3(0, 0, 1);
    const before = pose.joints[leg.end].world.clone();
    solveTwoBoneIK(pose, leg, target, pole, { weight: 0 });
    expect(pose.joints[leg.end].world.equals(before)).toBe(true);
    solveTwoBoneIK(pose, leg, target, pole, { weight: 0.5 });
    expect(pose.joints[leg.end].world.distanceTo(target)).toBeLessThan(before.distanceTo(target));
    expect(pose.joints[leg.end].rotation.angleTo(new Quaternion())).toBeLessThan(1e-6);
  });
  it('bounds gaze across the neck and upper spine without twisting the pelvis', () => {
    const rig = makeRig(), pose = new Pose(rig);
    solveGaze(rig, pose, new Vector3(1, 2, -10));
    const angle = (i: number) => pose.joints[i].q.angleTo(new Quaternion());
    expect(angle(rig.roles.head!)).toBeLessThan(0.7);
    expect(angle(rig.roles.neck!)).toBeGreaterThan(angle(rig.spines.at(-1)!));
    expect(angle(rig.hips)).toBe(0);
  });
});
