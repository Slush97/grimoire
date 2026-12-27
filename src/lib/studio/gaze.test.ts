import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { solveGaze } from './gaze';
import { anatomyFrame, Pose } from './rigMapping';
import { makeRig } from './testRig';

describe('anatomical gaze', () => {
  it.each([0, Math.PI / 2])('aims in the calibrated frame with wrapper tilt %s', tilt => {
    const rig = makeRig({ tilt }), pose = new Pose(rig);
    const frame = anatomyFrame(rig);
    const want = new Vector3(0.42, 0.3, 1).normalize().applyQuaternion(frame);
    const head = pose.joints[rig.roles.head!];
    const target = head.world.clone().addScaledVector(want, 5);
    solveGaze(rig, pose, target);
    const forward = new Vector3(0, 0, 1).applyQuaternion(head.rotation);
    expect(forward.angleTo(want)).toBeLessThan(1e-6);
    const turns = [rig.spines.at(-1)!, rig.roles.neck!, rig.roles.head!]
      .map(i => pose.joints[i].q.angleTo(rig.bind.joints[i].q));
    const total = turns.reduce((a, b) => a + b);
    [0.14, 0.32, 0.54].forEach((share, i) => expect(turns[i] / total).toBeCloseTo(share, 6));
    for (const i of [rig.hips, ...rig.legs.flatMap(leg => [leg.upper, leg.lower, leg.end])])
      expect(pose.joints[i].world.distanceTo(rig.bind.joints[i].world)).toBeLessThan(1e-9);
  });

  it('clamps a target behind the performer, including when the neck is missing', () => {
    const rig = makeRig(), pose = new Pose(rig);
    delete rig.roles.neck;
    const head = pose.joints[rig.roles.head!];
    solveGaze(rig, pose, head.world.clone().add(new Vector3(1, 0, -4)), 0.5);
    expect(head.rotation.angleTo(new Quaternion())).toBeCloseTo(1.15 / 2, 8);
    const up = new Pose(rig);
    solveGaze(rig, up, new Vector3(0, 50, 0.01));
    expect(up.joints[rig.roles.head!].rotation.angleTo(new Quaternion())).toBeCloseTo(0.58, 8);
  });

  it('leaves coincident targets, missing heads and zero weight unaltered', () => {
    const rig = makeRig(), pose = new Pose(rig);
    const head = pose.joints[rig.roles.head!];
    solveGaze(rig, pose, head.world);
    solveGaze(rig, pose, new Vector3(2, 0, 0), 0);
    delete rig.roles.head;
    solveGaze(rig, pose, new Vector3(2, 0, 0));
    expect(head.rotation.angleTo(new Quaternion())).toBe(0);
  });
});
