import { AnimationClip, Bone, Group, Quaternion, Vector3, VectorKeyframeTrack } from 'three';
import { describe, expect, it } from 'vitest';
import { bakeMotion } from './bake';
import { createDance } from './dances';
import { controlPoint, createPlayer, UNEDITED, writePose, type Edit } from './player';
import { alignFallbackRig, anatomyFrame, bindRig, chain } from './rigMapping';
import { makeRig } from './testRig';

const camera = new Vector3(0.8, 2, 5);

function performanceRig() {
  const rig = makeRig({ separate: true });
  const take = bakeMotion(createDance('pose', rig), rig);
  const player = (edit: Edit = UNEDITED) =>
    createPlayer(rig, take, { edit, blend: 0, mask: 'upper', footIK: true, phase: 0 });
  return { rig, player };
}

describe('pose controls', () => {
  it('corrects a sideways clipless skin before dancing without disturbing ordinary rest poses', () => {
    const original = makeRig({ separate: true });
    const hips = original.nodes[original.hips];
    hips.rotateY(Math.PI / 2);
    const replacement = bindRig(original.nodes[0]);
    expect(anatomyFrame(replacement).angleTo(new Quaternion())).toBeCloseTo(Math.PI / 2);
    alignFallbackRig(replacement);
    expect(anatomyFrame(replacement).angleTo(new Quaternion())).toBeCloseTo(0);
    expect(hips.quaternion.angleTo(original.bind.joints[original.hips].q)).toBeCloseTo(0);
    alignFallbackRig(replacement);
    expect(hips.quaternion.angleTo(original.bind.joints[original.hips].q)).toBeCloseTo(0);
    const weakTurn = 0.18;
    hips.rotateY(weakTurn);
    alignFallbackRig(bindRig(original.nodes[0]));
    expect(hips.quaternion.angleTo(original.bind.joints[original.hips].q)).toBeCloseTo(weakTurn);
  });

  it('writes an animated prop after IK on both live and offline seeks without baking a visibility override', () => {
    const base = makeRig();
    const umbrella = new Bone();
    umbrella.name = 'umbrella';
    base.nodes[base.roles.root!].add(umbrella);
    const rig = bindRig(base.nodes[0]);
    const take = bakeMotion(createDance('groove', rig), rig);
    const index = rig.nodes.indexOf(umbrella);
    const items = [{ id: 'u', kind: 'umbrella' as const, roots: [index], tracks: new Set([index]), meshes: [] }];
    const clip = new AnimationClip('draw', 1, [new VectorKeyframeTrack('umbrella.position', [0, 1], [0, 0, 0, 2, 3, 0])]);
    const player = createPlayer(rig, take, { items, clip, edit: UNEDITED, blend: 1, mask: 'upper', footIK: true, phase: 0 });
    expect(player.automaticProps).toEqual(new Set(['u']));
    const carrier = new Group();
    carrier.add(rig.nodes[0]);
    for (const record of [true, false]) {
      const pose = player.evaluate(0.5, camera, record);
      const hand = pose.joints[rig.roles.hand_L!];
      writePose(rig, pose, carrier, 1, items, new Set());
      expect(umbrella.scale.x).toBe(0);
      writePose(rig, pose, carrier, 1, items, player.automaticProps);
      expect(umbrella.position.toArray()).toEqual([1, 1.5, 0]);
      expect(umbrella.scale.x).toBe(1);
      expect(rig.nodes[rig.roles.hand_L!].scale.x).toBe(hand.s);
    }
  });
  it('raises a pinned hand with its forearm, preserves authored wrist flexion and tracks FK changes', () => {
    const { rig, player } = performanceRig();
    const arm = chain(rig.roles, 'arm', 'R')!;
    const initial = player().evaluate(0.6, camera);
    const target = initial.joints[arm.upper].world.clone().add(new Vector3(-0.15, 0.39, 0.07));
    const flex = initial.joints[arm.lower].rotation.clone().invert().multiply(initial.joints[arm.end].rotation);
    const offset = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 0.32);
    const actor = player({ pins: { hand_R: target }, fk: { hand_R: offset }, cameraGaze: true });
    const out = actor.evaluate(0.6, camera);
    expect(actor.metrics().limited).toEqual([]);
    expect(out.joints[arm.end].world.distanceTo(target)).toBeLessThan(1e-8);
    expect(out.joints[arm.end].rotation.angleTo(out.joints[arm.lower].rotation.clone().multiply(flex).multiply(offset)))
      .toBeLessThan(1e-6);
    expect(out.joints[rig.roles.head!].rotation.angleTo(initial.joints[rig.roles.head!].rotation)).toBeGreaterThan(0.01);
    expect(controlPoint(rig, out, 'hand_R')!.distanceTo(target)).toBeLessThan(1e-8);
  });

  it('keeps explicit pelvis and foot pins in actor space, replacing only their contact', () => {
    const { rig, player } = performanceRig();
    const initial = player().evaluate(0, camera);
    const hips = controlPoint(rig, initial, 'hips')!.add(new Vector3(0.03, -0.05, 0));
    const foot = controlPoint(rig, initial, 'foot_L')!.add(new Vector3(0.05, 0.21, 0.17));
    const actor = player({ ...UNEDITED, pins: { hips, foot_L: foot } });
    for (const time of [0.1, 0.3, 2.4, 3.99]) {
      const out = actor.evaluate(time, camera);
      expect(controlPoint(rig, out, 'hips')!.distanceTo(hips)).toBeLessThan(1e-8);
      expect(controlPoint(rig, out, 'foot_L')!.distanceTo(foot)).toBeLessThan(1e-8);
      expect(actor.metrics()).toMatchObject({ limited: [], leftPlanted: false, rightPlanted: true });
    }
  });

  it('reports unreachable pins and restores the same pose after arbitrary seeks without editing the skeleton', () => {
    const { rig, player } = performanceRig();
    const actor = player({ ...UNEDITED, pins: { hand_L: new Vector3(3, 4, 5) } });
    const first = actor.evaluate(0.3, camera).joints.map(j => j.rotation.clone());
    expect(actor.metrics().limited).toEqual(['hand_L']);
    actor.evaluate(2.1, camera);
    const pose = actor.evaluate(0.3, camera);
    for (const i of rig.order) {
      expect(pose.joints[i].rotation.angleTo(first[i])).toBeLessThan(1e-6);
      expect(rig.nodes[i].quaternion.angleTo(rig.bind.joints[i].q)).toBeLessThan(1e-6);
    }
  });

  it('applies one root carrier for a separate pelvis and leaves the bind pose recoverable', () => {
    const { rig, player } = performanceRig();
    const slot = new Group(), carrier = new Group();
    slot.position.x = 2.5;
    slot.add(carrier);
    carrier.add(rig.nodes[0]);
    const pose = player().evaluate(0.54, camera);
    pose.travel.set(0.1, 0.25, 0.4);
    pose.yaw.setFromAxisAngle(new Vector3(0, 1, 0), 0.83);
    pose.update();
    writePose(rig, pose, carrier);
    for (const i of rig.order) {
      const actual = rig.nodes[i].getWorldPosition(new Vector3()).sub(slot.position);
      expect(actual.distanceTo(pose.joints[i].world)).toBeLessThan(1e-8);
    }
    writePose(rig, rig.bind, carrier);
    expect(carrier.position.length()).toBe(0);
    expect(rig.nodes[rig.hips].position.equals(rig.bind.joints[rig.hips].p)).toBe(true);
  });
});
