import { Bone, Group, Quaternion, Vector3, type Object3D } from 'three';
import { bindRig, SIDES } from './rigMapping';

export function makeRig({ separate = false, size = 1, spines = 4, mixamo = false, tilt = 0 } = {}) {
  const root = new Group();
  const skeleton = new Group();
  skeleton.name = 'skeleton';
  skeleton.rotation.x = tilt;
  skeleton.scale.setScalar(size);
  root.add(skeleton);
  function bone(parent: Object3D, name: string, x: number, y: number, z = 0) {
    const b = new Bone();
    b.name = mixamo ? 'mixamorig' + name : name;
    b.position.set(x, y, z);
    parent.add(b);
    return b;
  }
  const motion = bone(skeleton, 'root_motion', 0, 0);
  const hips = bone(separate ? skeleton : motion, mixamo ? 'Hips' : 'pelvis', 0, 1.1);
  let chest = hips;
  for (let i = 0; i < spines; i++) chest = bone(chest, mixamo ? `Spine${i || ''}` : `spine_${i}`, 0, 0.57 / spines);
  bone(bone(chest, mixamo ? 'Neck' : 'neck_0', 0, 0.09), 'head', 0, 0.17);
  for (const side of SIDES) {
    const sign = side === 'L' ? 1 : -1;
    const name = (target: string, alias: string) => mixamo ? (sign === 1 ? 'Left' : 'Right') + alias : target + '_' + side;
    const thigh = bone(hips, name('leg_upper', 'UpLeg'), 0.12 * sign, -0.02);
    const knee = bone(thigh, name('leg_lower', 'Leg'), 0, -0.48, 0.058);
    const ankle = bone(knee, name('ankle', 'Foot'), 0, -0.5, -0.058);
    bone(ankle, name('ball', 'ToeBase'), 0, -0.065, 0.1);
    const clavicle = bone(chest, name('clavicle', 'Shoulder'), 0.04 * sign, 0.07);
    const shoulder = bone(clavicle, name('arm_upper', 'Arm'), 0.2 * sign, -0.06);
    const elbow = bone(shoulder, name('arm_lower', 'ForeArm'), 0.12 * sign, -0.306);
    bone(elbow, name('hand', 'Hand'), 0.12 * sign, -0.293, 0.077);
    bone(elbow, name('arm_lower', 'ForeArm') + '_TWIST', 0, -0.16);
    bone(chest, 'weapon_hand_' + side, 0.2, 0);
  }
  bone(bone(hips, 'rider_pelvis', 0, 1), 'head', 0, 0.1);
  bone(bone(chest, 'wing_0_L', 0.25, 0), 'hand_L', 0.1, 0);
  return bindRig(root);
}

export function perturb(i: number) {
  return new Quaternion().setFromAxisAngle(new Vector3(0.2, 1, 0.5).normalize(), Math.sin(i * 0.3) * 0.16);
}
