import { Quaternion, Vector3, type AnimationClip, type Object3D } from 'three';
import type { BakedMotion } from './bake';
import { footPass, slipStats } from './footLock';
import { solveGaze } from './gaze';
import { solveTwoBoneIK } from './ik';
import { nativeLayer, type Mask } from './maskBlend';
import { wrapTime } from './motion';
import { applyPropVisibility, nativeProps, type HeldItem } from './props';
import { twistDriver } from './retarget';
import { chain, Pose, SIDES, type Rig, type Role } from './rigMapping';

export const EFFECTORS = ['hand_L', 'hand_R', 'foot_L', 'foot_R', 'hips', 'look'] as const;
export type Effector = typeof EFFECTORS[number];
export type Control = Effector | 'upperArm_L' | 'upperArm_R' | 'lowerArm_L' | 'lowerArm_R' | 'head' | 'spine2';
export type Pins = Partial<Record<Effector, Vector3>>;
export type Rotations = Partial<Record<Exclude<Control, 'look'>, Quaternion>>;

export interface Edit {
  pins: Pins;
  fk: Rotations;
  cameraGaze: boolean;
}

export const UNEDITED: Edit = { pins: {}, fk: {}, cameraGaze: false };

export interface PerformanceSettings {
  clip?: AnimationClip;
  items?: HeldItem[];
  mask: Mask;
  blend: number;
  footIK: boolean;
  edit: Edit;
  phase: number;
}

/** All user targets are in the actor's stage slot, outside root travel. */
export function controlPoint(rig: Rig, pose: Pose, control: Control) {
  if (control === 'look') {
    const head = pose.joints[rig.roles.head ?? rig.hips];
    return head.world.clone().add(new Vector3(0, 0, rig.legLength).applyQuaternion(pose.yaw));
  }
  const i = rig.roles[control];
  return i === undefined ? undefined : pose.joints[i].world.clone();
}

export function writePose(rig: Rig, pose: Pose, carrier: Object3D, weight = 1, items?: HeldItem[], visible?: ReadonlySet<string>) {
  carrier.position.copy(pose.travel);
  carrier.quaternion.copy(pose.yaw);
  for (let i = 0; i < rig.nodes.length; i++) {
    const node = rig.nodes[i];
    if (node.type !== 'Bone' && !rig.roleAt[i]) continue;
    const joint = pose.joints[i];
    node.position.copy(joint.p);
    node.quaternion.copy(joint.q);
    node.scale.setScalar(joint.s);
    if (weight < 1) {
      const bind = rig.bind.joints[i];
      node.position.lerp(bind.p, 1 - weight);
      node.quaternion.slerp(bind.q, 1 - weight);
    }
  }
  if (items && visible) applyPropVisibility(rig, items, visible);
  carrier.updateWorldMatrix(true, true);
}

function applyOffsets(rig: Rig, pose: Pose, offsets: Rotations) {
  for (const [key, offset] of Object.entries(offsets)) {
    const i = rig.roles[key as Role];
    if (i !== undefined) pose.joints[i].q.multiply(offset).normalize();
  }
  pose.update(rig.order);
}

export function createPlayer(rig: Rig, take: BakedMotion, settings: PerformanceSettings) {
  const pose = new Pose(rig).copy(rig.bind);
  const layer = settings.clip && nativeLayer(rig, settings.clip, settings.mask);
  const held = nativeProps(rig, settings.items ?? [], settings.clip, settings.mask, settings.blend, layer?.indices ?? []);
  const twist = twistDriver(rig);
  const history: number[] = [];
  let recordedTime: number | undefined;
  const { edit, phase, footIK, blend } = settings;
  let leftPlanted = false, rightPlanted = false;
  let limited: Effector[] = [];
  function evaluate(time: number, camera: Vector3, record = true) {
    const t = time + phase;
    const seconds = t >= 0 && t <= take.duration ? t : wrapTime(t, take.duration);
    const contacts = take.sample(seconds, pose).map((anchor, k) => {
      const offset = edit.fk[`foot_${SIDES[k]}`];
      return anchor && offset ? { ...anchor, orientation: anchor.orientation.clone().multiply(offset) } : anchor;
    });
    layer?.apply(pose, t, blend);
    applyOffsets(rig, pose, edit.fk);
    if (edit.pins.hips) {
      pose.setPosition(rig.hips, edit.pins.hips);
      pose.update(rig.order);
    }
    const pass = footPass(rig, pose, take.shoes, contacts, footIK,
      { L: edit.pins.foot_L, R: edit.pins.foot_R }, !!edit.pins.hips);
    limited = pass.clamped.map(side => `foot_${side}` as const);
    const look = edit.cameraGaze ? camera : edit.pins.look;
    if (look) solveGaze(rig, pose, look);
    for (const side of SIDES) {
      const target = edit.pins[`hand_${side}`];
      const arm = chain(rig.roles, 'arm', side);
      if (!target || !arm) continue;
      const pole = new Vector3(side === 'L' ? 0.72 : -0.72, -0.85, -0.56)
        .multiplyScalar(rig.legLength).applyQuaternion(pose.yaw).add(pose.joints[arm.upper].world);
      // A position pin leaves the hand free to turn with the forearm. Keep
      // the animated wrist flexion and any local FK rotation when raising it.
      const lower = pose.joints[arm.lower];
      const wrist = lower.rotation.clone().invert().multiply(pose.joints[arm.end].rotation);
      if (solveTwoBoneIK(pose, arm, target, pole).clamped) limited.push(`hand_${side}`);
      pose.setRotation(arm.end, wrist.premultiply(lower.rotation));
    }
    twist(pose);
    pose.update(rig.order);
    held.apply?.(pose, t);
    if (record) {
      leftPlanted = pass.leftPlanted;
      rightPlanted = pass.rightPlanted;
      if (time !== recordedTime) history.push(...pass.slip);
      recordedTime = time;
      if (history.length > 960) history.splice(0, history.length - 960);
    }
    return pose;
  }
  return {
    rig, pose, evaluate, take, settings, automaticProps: held.visible,
    resetHistory() { history.length = 0; recordedTime = undefined; },
    metrics: () => ({ leftPlanted, rightPlanted, ...slipStats(history), limited }),
  };
}

export type Player = ReturnType<typeof createPlayer>;
export type LiveMetrics = ReturnType<Player['metrics']>;
