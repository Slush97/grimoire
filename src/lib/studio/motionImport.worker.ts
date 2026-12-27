import type { MotionFile } from './files';
import { decodeMotion } from './motionImport';

// FBXLoader asks for viewport dimensions while constructing optional cameras.
// The import worker never displays or transfers them.
Object.defineProperty(self, 'window', { value: { innerWidth: 1, innerHeight: 1 } });

self.onmessage = async ({ data }: MessageEvent<MotionFile>) => {
  try {
    const bundle = await decodeMotion(data);
    self.postMessage(bundle, { transfer: bundle.animations.map(a => a.data.buffer) });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message.slice(0, 128) : 'invalid' });
  }
};
