export const MOTION_EXTENSIONS = ['glb', 'gltf', 'bvh', 'fbx'] as const;
export const CAPTURE_FORMATS = ['mp4', 'webm', 'png', 'gif'] as const;
export type CaptureFormat = typeof CAPTURE_FORMATS[number];
export const MAX_MOTION_BYTES = 64 * 1024 * 1024;
export const MAX_CAPTURE_BYTES = 256 * 1024 * 1024;

export interface MotionFile {
  name: string;
  bytes: Uint8Array;
}

export function motionExtension(name: string, size: number) {
  const ext = MOTION_EXTENSIONS.find(key => name.toLowerCase().endsWith(`.${key}`));
  if (!ext) throw new Error('format');
  if (!Number.isSafeInteger(size) || size < 1 || size > MAX_MOTION_BYTES) throw new Error('size');
  return ext;
}

export function validCapture(format: CaptureFormat, data: Uint8Array) {
  if (!(data instanceof Uint8Array) || data.byteLength < 12 || data.byteLength > MAX_CAPTURE_BYTES) return false;
  const ascii = (start: number, end: number) => String.fromCharCode(...data.subarray(start, end));
  switch (format) {
    case 'mp4': return ascii(4, 8) === 'ftyp';
    case 'gif': return /^GIF8[79]a$/.test(ascii(0, 6));
    case 'png': return ascii(0, 8) === '\x89PNG\r\n\x1a\n';
    case 'webm': return ascii(0, 4) === '\x1a\x45\xdf\xa3';
    default: return false;
  }
}
