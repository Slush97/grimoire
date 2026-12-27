import { MathUtils, Quaternion, Vector3 } from 'three';
import { anatomyFrame, type Pose, type Rig } from './rigMapping';

/** Distribute a bounded correction relative to the animated sight line. */
export function solveGaze(rig: Rig, pose: Pose, target: Vector3, weight = 1) {
  const { head, neck } = rig.roles;
  if (head === undefined || weight <= 0) return;
  const bone = pose.joints[head];
  const frame = bone.rotation.clone().multiply(rig.bind.joints[head].rotation.clone().invert()).multiply(anatomyFrame(rig));
  const direction = target.clone().sub(bone.world).applyQuaternion(frame.clone().invert());
  if (direction.lengthSq() < 1e-10) return;
  const yaw = MathUtils.clamp(Math.atan2(direction.x, direction.z), -1.15, 1.15);
  const pitch = MathUtils.clamp(-Math.atan2(direction.y, Math.hypot(direction.x, direction.z)), -0.58, 0.65);
  const delta = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), yaw)
    .multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), pitch));
  delta.premultiply(frame).multiply(frame.clone().invert());
  const chain = [rig.spines.at(-1), neck, head];
  const portions = [0.14, 0.32, 0.54];
  const sum = portions.reduce((s, part, i) => s + (chain[i] === undefined ? 0 : part), 0);
  chain.forEach((i, k) => {
    if (i === undefined) return;
    const rotation = new Quaternion().slerp(delta, Math.min(weight, 1) * portions[k] / sum);
    pose.setRotation(i, rotation.multiply(pose.joints[i].rotation));
    pose.update(rig.order);
  });
}
