import { MathUtils, Vector3 } from 'three';
import type { ModelAttachment } from '../../types/modelAttachment';
import { calibrateShoes, contactsAt, contactTrack, detectContacts, solePosition, type FootSample } from './footLock';
import { packedPose, type Motion } from './motion';
import { createTransfer, DEFAULT_CALIBRATION, swingTwist, type Calibration } from './retarget';
import { anatomyFrame, Pose, within, type Rig } from './rigMapping';

export const TICKS_PER_SECOND = 120;

/** Bake only the base take. Native layers, pins, gaze and contact correction
 * stay editable without sampling the donor again. */
export function bakeMotion(motion: Motion, target: Rig, attachments: readonly ModelAttachment[] = [], calibration: Calibration = DEFAULT_CALIBRATION) {
  const { duration, rig: source } = motion;
  if (!Number.isFinite(duration) || duration <= 0 || duration > 120) throw new Error('Invalid motion duration');
  const count = Math.max(1, Math.round(duration * TICKS_PER_SECOND)), dt = duration / count;
  const input = new Pose(source), output = new Pose(target);
  const packed = packedPose(target, count + 1);
  const shoes = calibrateShoes(target, attachments);
  const ground = shoes.reduce((s, shoe) => s + solePosition(target.bind, shoe).y, 0) / shoes.length;
  const floorOffset = new Vector3(0, -ground, 0);
  const frameOfReference = anatomyFrame(source);
  const up = new Vector3(0, 1, 0).applyQuaternion(frameOfReference);
  const axes = frameOfReference.invert();
  const sourceShoes = calibrateShoes(source, [], up);
  const rootIndex = source.roles.root;
  const detached = rootIndex !== undefined && !within(source.parents, source.hips, rootIndex)
    ? source.bind.joints[rootIndex] : undefined;
  const tracks: FootSample[][] = [[], []], sourcePoints: Vector3[][] = [[], []];
  motion.sample(0, input);
  const firstHip = input.joints[source.hips].world.clone();
  const initialRoot = source.roles.root === undefined ? undefined : input.joints[source.roles.root].world.clone();
  motion.sample(duration, input);
  const path = input.joints[source.hips].world.clone().sub(firstHip).applyQuaternion(axes);
  path.y = 0;
  // A mismatched loop endpoint can be a shift of weight rather than locomotion.
  const root = source.roles.root === undefined ? undefined : input.joints[source.roles.root];
  const staticRoot = !root || !initialRoot || (root.world.distanceTo(initialRoot) < source.legLength * 0.005
    && root.rotation.angleTo(source.bind.joints[source.roles.root!].rotation) < 0.01);
  const hipPath = staticRoot && path.length() > 0.25 * source.legLength ? path.applyQuaternion(axes.clone().invert()) : undefined;
  const transfer = createTransfer(source, target, { calibration, alignLimbs: !motion.planted, hipPath, initialRoot });
  // Frame the entire take once. In particular, jumping fists can be much
  // higher than the bind-pose head. Do not chase the hands with the camera.
  const bounds = { height: 0, span: 0 };
  const markers = [target.roles.head, target.roles.hand_L, target.roles.hand_R, ...target.legs.map(l => l.end)];
  for (let frame = 0; frame <= count; frame++) {
    const time = frame * dt;
    motion.sample(time, input);
    transfer.sample(input, output, frame / count);
    output.travel.add(floorOffset);
    output.update(target.order);
    packed.put(frame, output);
    for (const i of markers) {
      if (i === undefined) continue;
      const point = output.joints[i].world;
      const pad = target.legLength * 0.21;
      bounds.height = Math.max(bounds.height, point.y + pad);
      bounds.span = Math.max(bounds.span, Math.abs(point.x) + pad);
    }
    if (frame === count) continue;
    // An independent motion track never entered the donor's FK. Detect
    // contacts in the original moving frame even for in-place playback.
    const turn = !motion.planted && root && detached
      ? swingTwist(root.rotation.clone().multiply(detached.rotation.clone().invert()), up).twist : undefined;
    shoes.forEach((shoe, side) => {
      tracks[side].push({ position: solePosition(output, shoe), orientation: output.joints[target.legs[side].end].rotation.clone() });
      if (!motion.planted) {
        const point = solePosition(input, sourceShoes[side]);
        if (turn && detached && root) point.sub(detached.world).applyQuaternion(turn).add(root.world);
        sourcePoints[side].push(point.applyQuaternion(axes));
      }
    });
  }
  const travel = output.travel.clone().sub(floorOffset);
  const cyclic = travel.length() < target.legLength * 0.05
    && (!!motion.planted || sourcePoints.every(points => points[0].distanceTo(points[count - 1]) < source.legLength * 0.05));
  const contacts = tracks.map((track, side) => {
    const points = sourcePoints[side];
    const height = points.map(p => p.y).sort((a, b) => a - b);
    const flags = motion.planted
      ? track.map((_, i) => motion.planted!(i * dt)[side])
      : detectContacts(points, dt, source.legLength, height[Math.floor(count * 0.025)]);
    return contactTrack(track, flags, dt, cyclic);
  });
  return {
    duration, dt, contacts, shoes, travel, bounds, wrapPreroll: !!motion.planted,
    sample(seconds: number, pose: Pose) {
      const frame = MathUtils.clamp(seconds / dt, 0, count);
      packed.read(frame, pose);
      return contactsAt(contacts, frame, cyclic);
    },
  };
}

export type BakedMotion = ReturnType<typeof bakeMotion>;
