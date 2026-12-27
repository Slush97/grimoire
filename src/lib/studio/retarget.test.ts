import { describe, expect, it } from 'vitest';
import { Bone, Group, Quaternion, Vector3, type Object3D } from 'three';
import { bindRig, BODY_ROLES, Pose, semanticRole } from './rigMapping';
import { continuous, createTransfer, DEFAULT_CALIBRATION, swingTwist, twistDriver } from './retarget';
import { makeRig, perturb } from './testRig';
import { bakeMotion } from './bake';

describe('semantic rig binding', () => {
  it('maps both complete chains by ancestry, leaving the rider and wing alone', () => {
    for (const mixamo of [true, false]) {
      const rig = makeRig({ mixamo });
      expect(BODY_ROLES.filter(role => rig.roles[role] === undefined)).toEqual([]);
      expect(rig.ambiguous).toEqual([]);
      expect(rig.nodes[rig.roles.hand_L!].parent?.name).toMatch(/arm_lower_L|ForeArm/);
    }
  });
  it.each([
    ['mixamorig:LeftHandIndex2', 'index1_L'], ['DEF-upper_arm.R', 'upperArm_R'],
    ['DEF-spine.003', 'spine3'], ['DEF-forearm.L', 'lowerArm_L'], ['rShldr', 'upperArm_R'],
    ['RightToeBase', 'toe_R'], ['RightLeg', 'lowerLeg_R'], ['finger_middle_0_L', 'middle0_L'],
    ['finger_thumb_2_R', 'thumb2_R'], ['bip01_L_Thigh', 'upperLeg_L'],
  ])('recognizes %s', (name, role) => expect(semanticRole(name)).toBe(role));
  it('excludes helpers, riders, weapons and decorations', () => {
    for (const name of ['arm_upper_L_TWIST1', 'foot_L_IKTARGET', 'weapon_hand_R', 'weaponHand_L', 'gunHand_R',
      'wing_0_L', 'tail_2', 'krill_spine_1', 'cloakHand_L', 'FX_head', 'rider_pelvis', 'hand_L_end'])
      expect(semanticRole(name)).toBeUndefined();
  });
  it('recognizes Rigify pelvis topology and prioritizes root_motion over a scene wrapper', () => {
    const rig = makeRig({ spines: 3 });
    rig.nodes[rig.hips].name = 'DEF-spine';
    rig.nodes[0].name = 'Root';
    rig.spines.forEach((i, k) => { rig.nodes[i].name = `DEF-spine.00${k + 1}`; });
    rig.nodes[rig.roles.neck!].name = 'DEF-spine.004';
    rig.nodes[rig.roles.head!].name = 'DEF-spine.006';
    const mapped = bindRig(rig.nodes[0]);
    expect(mapped.hips).toBe(rig.hips);
    expect(mapped.roles.root).toBe(rig.roles.root);
    expect(mapped.spines).toEqual(rig.spines);
    expect(mapped.roles.neck).toBe(rig.roles.neck);
    expect(mapped.roles.head).toBe(rig.roles.head);
  });
  it('rejects a cycle, a singular scale and an ambiguous leg', () => {
    const rig = makeRig();
    const root = rig.nodes[0];
    root.children.push(root);
    expect(() => bindRig(root)).toThrow(/cyclic/);
    root.children.pop();
    root.scale.set(1, 2, 1);
    expect(() => bindRig(root)).toThrow(/non-uniform/);
    root.scale.setScalar(1);
    const copy = new Bone();
    copy.name = 'leg_lower_L';
    rig.nodes[rig.legs[0].upper].add(copy);
    expect(() => bindRig(root)).toThrow(/leg/);
  });
});

describe('calibrated transfer', () => {
  it.each([false, true])('keeps vertical root animation in place, independent root %s', separate => {
    const source = makeRig({ separate }), target = makeRig({ size: 0.5 });
    const input = new Pose(source), out = new Pose(target);
    input.joints[source.roles.root!].p.add(new Vector3(0.2, 0.68, -0.08));
    input.update();
    createTransfer(source, target).sample(input, out, 0.5);
    expect(out.travel.distanceTo(new Vector3(0, 0.34, 0))).toBeLessThan(1e-9);
    expect(out.joints[target.hips].world.y - target.bind.joints[target.hips].world.y).toBeCloseTo(0.34, 9);
  });
  it('separates hip locomotion from sway under a static wrapper during baking', () => {
    const rig = makeRig({ mixamo: true });
    const motion = {
      rig, duration: 1,
      sample(t: number, input: Pose) {
        input.copy(rig.bind);
        input.joints[rig.hips].p.add(new Vector3(0.1 * Math.sin(t * Math.PI), 0, t));
        input.update();
      },
    };
    for (const travel of [true, false]) {
      const output = new Pose(rig);
      const take = bakeMotion(motion, rig, [], { ...DEFAULT_CALIBRATION, travel });
      take.sample(0.5, output);
      expect(output.joints[rig.hips].world.x).toBeCloseTo(0.1, 6);
      expect(output.joints[rig.hips].world.z).toBeCloseTo(travel ? 0.5 : 0, 6);
    }
  });
  it.each([false, true])('recovers all world-space goals within 1e-6 rad, separate root %s', separate => {
    const source = makeRig({ size: 0.01, mixamo: true, tilt: Math.PI / 2 }), target = makeRig({ separate, size: 2 });
    const input = new Pose(source), out = new Pose(target);
    const transfer = createTransfer(source, target, { calibration: { ...DEFAULT_CALIBRATION, armElevation: 24 } });
    expect(transfer.scale).toBeCloseTo(200, 8);
    input.copy(transfer.sourceCal);
    transfer.sample(input, out, 0);
    for (const i of target.order) expect(out.joints[i].q.angleTo(target.bind.joints[i].q)).toBeLessThan(1e-6);
    for (const role of BODY_ROLES) {
      const index = source.roles[role]!;
      input.joints[index].q.multiply(perturb(index));
    }
    input.update();
    transfer.sample(input, out, 0.5);
    for (const role of BODY_ROLES) {
      const i = source.roles[role]!, k = target.roles[role]!;
      const expected = transfer.basis.clone().multiply(input.joints[i].rotation)
        .multiply(transfer.sourceCal.joints[i].rotation.clone().invert())
        .multiply(transfer.basis.clone().invert()).multiply(target.bind.joints[k].rotation);
      expect(expected.angleTo(out.joints[k].rotation)).toBeLessThan(1e-6);
      expect(target.nodes[k].quaternion.angleTo(target.bind.joints[k].q)).toBeLessThan(1e-6);
    }
  });
  it('distributes chest motion by length with no endpoint error', () => {
    const source = makeRig({ spines: 2 }), target = makeRig({ spines: 4 });
    const input = new Pose(source), out = new Pose(target);
    input.joints[source.spines[1]].q.setFromAxisAngle(new Vector3(0, 1, 0), 1.2);
    input.update();
    createTransfer(source, target).sample(input, out, 0.5);
    const angle = (i: number) => out.joints[i].rotation.angleTo(new Quaternion());
    expect(angle(target.spines[0])).toBeCloseTo(1.2 * 0.1425 / (0.1425 * 3 + 0.09), 9);
    expect(angle(target.spines[3])).toBeCloseTo(1.2, 9);
    expect(angle(target.roles.head!)).toBeCloseTo(1.2, 9);
  });
  it.each([false, true])('stages yaw and displacement once, independent root %s', separate => {
    const source = makeRig({ separate }), target = makeRig({ size: 2, separate: !separate });
    const input = new Pose(source), out = new Pose(target);
    const root = input.joints[source.roles.root!];
    root.p.x += 1;
    root.q.setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2);
    input.joints[source.hips].p.z += 0.2;
    input.update();
    createTransfer(source, target).sample(input, out, 0.5);
    expect(out.joints[target.hips].world.distanceTo(new Vector3(0, 2.2, 0.4))).toBeLessThan(1e-9);
    createTransfer(source, target, { calibration: { ...DEFAULT_CALIBRATION, travel: true } }).sample(input, out, 0.5);
    expect(out.joints[target.hips].world.distanceTo(new Vector3(2.4, 2.2, 0))).toBeLessThan(1e-9);
    expect(out.joints[target.hips].rotation.angleTo(root.q)).toBeLessThan(1e-6);
  });
  it('keeps quaternion signs continuous and rolls a helper without rotating the wrist again', () => {
    const q = continuous(new Quaternion(), new Quaternion(0, 0, 0, -1));
    expect(q.w).toBe(1);
    const rig = makeRig(), pose = new Pose(rig);
    const wrist = pose.joints[rig.roles.hand_L!];
    wrist.q.setFromAxisAngle(wrist.p.clone().normalize(), 1.2);
    pose.update();
    const original = wrist.rotation.clone();
    twistDriver(rig)(pose);
    expect(pose.joints[rig.names.get('arm_lower_L_TWIST')!].q.angleTo(new Quaternion())).toBeCloseTo(0.6);
    expect(wrist.rotation.angleTo(original)).toBeLessThan(1e-6);
    expect(swingTwist(new Quaternion(1, 0, 0, 0), new Vector3(0, 1, 0)).twist.w).toBe(1);
  });
  it('maps Quaternius neck_01 and 100STYLE Collar -> Shoulder -> Elbow chains cleanly', () => {
    const root = new Group();
    const bone = (name: string, parent: Object3D, x = 0, y = 0, z = 0) => {
      const b = new Bone(); b.name = name; b.position.set(x, y, z); parent.add(b); return b;
    };
    const hips = bone('Hips', root, 0, 1, 0);
    const chest = bone('Chest', hips, 0, 0.35, 0);
    const neck = bone('neck_01', chest, 0, 0.15, 0);
    bone('Head', neck, 0, 0.15, 0);
    for (const [side, s] of [['Left', 1], ['Right', -1]] as const) {
      const collar = bone(`${side}Collar`, chest, s * 0.1, 0.1, 0);
      const shoulder = bone(`${side}Shoulder`, collar, s * 0.12, 0, 0);
      const elbow = bone(`${side}Elbow`, shoulder, s * 0.28, 0, 0);
      bone(`${side}Wrist`, elbow, s * 0.26, 0, 0);
      const leg = bone(`${side}Hip`, hips, s * 0.12, -0.05, 0);
      const knee = bone(`${side}Knee`, leg, 0, -0.45, 0);
      const ankle = bone(`${side}Ankle`, knee, 0, -0.45, 0);
      bone(`${side}Toe`, ankle, 0, -0.05, 0.12);
    }
    const rig = bindRig(root);
    expect(rig.nodes[rig.roles.neck!].name).toBe('neck_01');
    expect(rig.nodes[rig.roles.clavicle_L!].name).toBe('LeftCollar');
    expect(rig.nodes[rig.roles.upperArm_L!].name).toBe('LeftShoulder');
    expect(rig.nodes[rig.roles.lowerArm_L!].name).toBe('LeftElbow');
    expect(rig.nodes[rig.roles.hand_L!].name).toBe('LeftWrist');
    expect(rig.nodes[rig.roles.clavicle_R!].name).toBe('RightCollar');
    expect(rig.nodes[rig.roles.upperArm_R!].name).toBe('RightShoulder');
    expect(rig.nodes[rig.roles.lowerArm_R!].name).toBe('RightElbow');
  });
});
