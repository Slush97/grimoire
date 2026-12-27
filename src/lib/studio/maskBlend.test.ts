import { expect, it } from 'vitest';
import { AnimationClip, Quaternion, QuaternionKeyframeTrack, Vector3, VectorKeyframeTrack } from 'three';
import { maskWeights, nativeLayer, nativeSupportTake } from './maskBlend';
import { bakeMotion } from './bake';
import { createDance } from './dances';
import { Pose } from './rigMapping';
import { makeRig } from './testRig';

it('replaces the upper body with zero pelvis and leg drift including translations', () => {
  const rig = makeRig(), pose = new Pose(rig);
  const rotation = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 1);
  const clip = new AnimationClip('reload', 1, rig.nodes.flatMap(node => node.name ? [
    new QuaternionKeyframeTrack(node.name + '.quaternion', [0], rotation.toArray()),
    new VectorKeyframeTrack(node.name + '.position', [0], [5, 1, 3]),
  ] : []));
  nativeLayer(rig, clip, 'upper').apply(pose, 0.7, 1);
  for (const index of [rig.hips, ...rig.legs.flatMap(l => [l.upper, l.lower, l.end])]) {
    expect(pose.joints[index].rotation.angleTo(rig.bind.joints[index].rotation)).toBe(0);
    expect(pose.joints[index].world.equals(rig.bind.joints[index].world)).toBe(true);
  }
  const angles = rig.spines.map(i => pose.joints[i].q.angleTo(new Quaternion()));
  [0.25, 0.55, 0.85, 0.85].forEach((w, i) => expect(angles[i]).toBeCloseTo(w, 6));
  expect(pose.joints[rig.roles.hand_R!].q.angleTo(rotation)).toBeLessThan(1e-6);
  expect(maskWeights(rig, 'full')[rig.hips]).toBe(1);
  expect(maskWeights(rig, 'arms')[rig.roles.neck!]).toBe(0);
  expect(maskWeights(rig, 'right')[rig.roles.hand_L!]).toBe(0);
  expect(maskWeights(rig, 'upper')[rig.names.get('wing_0_L')!]).toBe(0);
});

it('re-detects support windows when the full native clip lifts the pelvis', () => {
  const rig = makeRig();
  const take = bakeMotion(createDance('pose', rig), rig);
  const jump = new AnimationClip('jump', 4, [
    new VectorKeyframeTrack('pelvis.position', [0, 1, 2, 3, 4], [0, 1.1, 0, 0, 1.1, 0, 0, 1.6, 0, 0, 1.1, 0, 0, 1.1, 0]),
  ]);
  expect(nativeSupportTake(rig, take, jump, 0)).toBe(take);
  const combined = nativeSupportTake(rig, take, jump, 1);
  const pose = new Pose(rig);
  expect(take.sample(2, pose).every(c => c?.planted)).toBe(true);
  expect(combined.sample(2, pose).every(c => !c)).toBe(true);
  expect(combined.sample(0.4, pose).every(c => c?.planted)).toBe(true);
});
