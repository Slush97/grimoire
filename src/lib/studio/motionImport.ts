import { LoadingManager, Texture, TextureLoader, type AnimationClip, type Object3D } from 'three';
import { BVHLoader } from 'three/examples/jsm/loaders/BVHLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { TICKS_PER_SECOND } from './bake';
import { motionExtension, type MotionFile } from './files';
import { applySamplers, clipSamplers, packedPose } from './motion';
import { checkBvh, checkFbx, cleanGltf } from './motionPreflight';
import { anatomyFrame, bindRig, Pose } from './rigMapping';
import { continuous } from './retarget';

class IgnoreImages extends TextureLoader {
  override load() { return new Texture<HTMLImageElement>(); }
}

async function loadMotion(file: MotionFile): Promise<{ root: Object3D; clips: AnimationClip[] }> {
  const ext = motionExtension(file.name, file.bytes.byteLength);
  const buffer = file.bytes.buffer instanceof ArrayBuffer && file.bytes.byteOffset === 0 && file.bytes.byteLength === file.bytes.buffer.byteLength
    ? file.bytes.buffer : file.bytes.slice().buffer;
  const manager = new LoadingManager();
  manager.setURLModifier(url => {
    if (url.startsWith('data:')) return url;
    throw new Error('embedded');
  });
  if (ext === 'bvh') {
    const { skeleton, clip } = new BVHLoader(manager).parse(checkBvh(buffer));
    return { root: skeleton.bones[0], clips: [clip] };
  }
  if (ext === 'fbx') {
    checkFbx(buffer);
    manager.addHandler(/.*/, new IgnoreImages());
    const root = new FBXLoader(manager).parse(buffer, '');
    return { root, clips: root.animations };
  }
  const gltf = await new GLTFLoader(manager).parseAsync(cleanGltf(buffer, ext === 'glb'), '');
  return { root: gltf.scene, clips: gltf.animations };
}

/** Decode in the disposable import worker. Only numbers and sanitized node names
 * can cross back. No imported Object3D ever gets mounted in the viewport. */
export async function decodeMotion(file: MotionFile) {
  const { root, clips } = await loadMotion(file);
  const rig = bindRig(root);
  anatomyFrame(rig);
  if (!clips.length || clips.length > 128) throw new Error('clips');
  const nodes = rig.nodes.map((node, i) => ({
    name: node.name, parent: rig.parents[i], bone: node.type === 'Bone',
    p: node.position.toArray(), q: node.quaternion.toArray(), s: node.scale.toArray(),
  }));
  const animations = [];
  let bytes = 0;
  for (const clip of clips) {
    if (!clip.tracks.length || clip.duration === 0) continue;
    if (!Number.isFinite(clip.duration) || clip.duration < 0 || clip.duration > 120) throw new Error('duration');
    const samplers = clipSamplers(rig, clip, true).filter(s => rig.order.includes(s.index));
    if (!samplers.length) continue;
    const frames = Math.max(1, Math.round(clip.duration * TICKS_PER_SECOND)) + 1;
    if ((bytes += frames * (rig.order.length * 8 + 7) * 4) > 96 * 1024 * 1024) throw new Error('size');
    const buffer = packedPose(rig, frames), pose = new Pose(rig);
    const previous = rig.bind.joints.map(j => j.q.clone());
    for (let i = 0; i < frames; i++) {
      applySamplers(pose, samplers, i * clip.duration / (frames - 1));
      for (const index of rig.order) {
        const joint = pose.joints[index];
        if (!Number.isFinite(joint.q.lengthSq() + joint.p.lengthSq() + joint.s) || joint.s <= 0 || joint.p.lengthSq() > 1e16)
          throw new Error('invalid');
        previous[index].copy(continuous(previous[index], joint.q));
      }
      buffer.put(i, pose);
    }
    animations.push({ name: clip.name, duration: clip.duration, frames, data: buffer.data });
  }
  if (!animations.length) throw new Error('clips');
  return { nodes, animations };
}

export type MotionBundle = Awaited<ReturnType<typeof decodeMotion>>;
