import { Bone, Group } from 'three';
import { motionExtension, type MotionFile } from './files';
import { packedPose, type Motion } from './motion';
import type { MotionBundle } from './motionImport';
import { bindRig } from './rigMapping';

export function motionsFromBundle(bundle: MotionBundle) {
  const nodes = bundle.nodes.map(row => {
    const node = row.bone ? new Bone() : new Group();
    node.name = row.name;
    node.position.fromArray(row.p);
    node.quaternion.fromArray(row.q);
    node.scale.fromArray(row.s);
    return node;
  });
  bundle.nodes.forEach(({ parent }, i) => { if (parent >= 0) nodes[parent].add(nodes[i]); });
  const rig = bindRig(nodes[0]);
  return bundle.animations.map(({ data, frames, duration, name }): Motion & { name: string } => {
    const samples = packedPose(rig, frames, data);
    return { name, duration, rig, sample: (t, pose) => samples.read(t * (frames - 1) / duration, pose) };
  });
}

export async function importMotions(file: MotionFile, signal: AbortSignal) {
  motionExtension(file.name, file.bytes.byteLength);
  signal.throwIfAborted();
  const worker = new Worker(new URL('./motionImport.worker.ts', import.meta.url), { type: 'module' });
  let abort: () => void;
  try {
    const bundle = await new Promise<MotionBundle>((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      worker.onerror = worker.onmessageerror = () => reject(new Error('invalid'));
      worker.onmessage = ({ data }: MessageEvent<MotionBundle | { error: string }>) => {
        if ('error' in data) reject(new Error(data.error));
        else resolve(data);
      };
      worker.postMessage(file, [file.bytes.buffer]);
    });
    return motionsFromBundle(bundle);
  } finally {
    signal.removeEventListener('abort', abort!);
    worker.terminate();
  }
}
