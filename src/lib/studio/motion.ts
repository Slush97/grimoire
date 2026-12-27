import { MathUtils, Quaternion, Vector3, type AnimationClip, type KeyframeTrack } from 'three';
import { Pose, type Rig } from './rigMapping';

export interface Motion {
  rig: Rig;
  duration: number;
  sample: (seconds: number, out: Pose) => void;
  planted?: (seconds: number) => [boolean, boolean];
}

export function wrapTime(time: number, duration: number) {
  return MathUtils.euclideanModulo(time, duration);
}

interface SampleableTrack extends KeyframeTrack {
  createInterpolant: ((result?: Float32Array) => { evaluate(t: number): ArrayLike<number> })
    & { isInterpolantFactoryMethodGLTFCubicSpline?: boolean };
}

export type Channel = 'quaternion' | 'position' | 'scale';

export interface Sampler {
  index: number;
  channel: Channel;
  at: (t: number) => ArrayLike<number>;
}

export function clipSamplers(rig: Rig, clip: AnimationClip, strict = false) {
  const seen = new Set<string>();
  const samplers: Sampler[] = [];
  for (const track of clip.tracks as SampleableTrack[]) {
    const dot = track.name.lastIndexOf('.');
    const name = track.name.slice(0, dot).replace(/^.*\.bones\[([^\]]+)\]$/, '$1');
    const index = rig.names.get(name) ?? rig.nodes.findIndex(n => n.uuid === name);
    const channel = track.name.slice(dot + 1);
    if (channel !== 'quaternion' && channel !== 'position' && channel !== 'scale') continue;
    if (index < 0) {
      if (strict) throw new Error('Unknown motion joint');
      continue;
    }
    const key = `${index}.${channel}`;
    if (seen.has(key) && strict) throw new Error('Duplicate motion channel');
    seen.add(key);
    const width = channel === 'quaternion' ? 4 : 3;
    const cubic = track.createInterpolant.isInterpolantFactoryMethodGLTFCubicSpline;
    if (strict) {
      const { times, values } = track;
      if (!times.length || times.length * width * (cubic ? 3 : 1) !== values.length
        || times.some((t, i) => !Number.isFinite(t) || t < 0 || (i > 0 && t <= times[i - 1]))
        || values.some(v => !Number.isFinite(v))) throw new Error('Invalid motion samples');
      for (let i = cubic ? width : 0; i < values.length; i += width * (cubic ? 3 : 1)) {
        if (channel === 'quaternion' && Math.hypot(values[i], values[i + 1], values[i + 2], values[i + 3]) < 1e-8)
          throw new Error('Invalid rotation');
        if (channel === 'scale' && (values[i] <= 0 || Math.max(Math.abs(values[i + 1] - values[i]), Math.abs(values[i + 2] - values[i])) > 1e-5))
          throw new Error('Invalid scale');
      }
    }
    // GLTFLoader supplies its own spline interpolant, including tangent handling
    // and quaternion normalization. Rebuilding from the key values loses both.
    const interpolant = track.createInterpolant(new Float32Array(width));
    samplers.push({ index, channel, at: t => interpolant.evaluate(t) });
  }
  return samplers;
}

export function applySamplers(pose: Pose, samplers: Sampler[], seconds: number) {
  for (const { index, channel, at } of samplers) {
    const values = at(seconds), j = pose.joints[index];
    if (channel === 'quaternion') j.q.fromArray(values).normalize();
    else if (channel === 'position') j.p.fromArray(values);
    else j.s = values[0];
  }
}

/** Eight numbers per driven joint. A take never stores 120 copies per second
 * of unanimated cloth and face bones, meshes, materials, or inverse binds. */
export function packedPose(rig: Rig, frames: number, existing?: Float32Array) {
  const stride = rig.order.length * 8 + 7;
  const data = existing ?? new Float32Array(stride * frames);
  const tmp = new Quaternion(), point = new Vector3();
  function put(i: number, pose: Pose) {
    let offset = i * stride;
    pose.travel.toArray(data, offset);
    pose.yaw.toArray(data, offset + 3);
    offset += 7;
    for (const index of rig.order) {
      const j = pose.joints[index];
      j.p.toArray(data, offset);
      j.q.toArray(data, offset + 3);
      data[offset + 7] = j.s;
      offset += 8;
    }
  }
  function read(frame: number, pose: Pose) {
    const lower = MathUtils.clamp(Math.floor(frame), 0, frames - 1);
    let a = lower * stride, b = Math.min(lower + 1, frames - 1) * stride;
    const weight = MathUtils.clamp(frame - lower, 0, 1);
    pose.travel.fromArray(data, a).lerp(point.fromArray(data, b), weight);
    pose.yaw.fromArray(data, a + 3).slerp(tmp.fromArray(data, b + 3), weight).normalize();
    a += 7;
    b += 7;
    for (const index of rig.order) {
      const j = pose.joints[index];
      j.p.fromArray(data, a).lerp(point.fromArray(data, b), weight);
      j.q.fromArray(data, a + 3).slerp(tmp.fromArray(data, b + 3), weight).normalize();
      j.s = MathUtils.lerp(data[a + 7], data[b + 7], weight);
      pose.updateJoint(index);
      a += 8;
      b += 8;
    }
  }
  return { put, read, data };
}
