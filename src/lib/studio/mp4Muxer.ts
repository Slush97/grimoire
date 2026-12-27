/** A single silent, constant-frame-rate video track. Encoded access units are
 * already length-prefixed AVC (WebCodecs avc.format = 'avc'), never Annex B. */
export interface VideoSample {
  data: Uint8Array;
  key: boolean;
  timestamp: number;
}

export interface VideoTrack {
  samples: VideoSample[];
  width: number;
  height: number;
  fps: number;
}

export const ascii = (s: string) => new TextEncoder().encode(s);
export const bytes = (...values: number[]) => Uint8Array.from(values);
export const u16 = (n: number) => bytes(n >>> 8, n);
export const u32 = (n: number) => bytes(n >>> 24, n >>> 16, n >>> 8, n);
const zeros = (n: number) => new Uint8Array(n);

export function join(parts: readonly Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let cursor = 0;
  for (const part of parts) { out.set(part, cursor); cursor += part.length; }
  return out;
}

function box(name: string, ...data: Uint8Array[]) {
  const size = 8 + data.reduce((sum, p) => sum + p.length, 0);
  if (size >= 2 ** 32) throw new Error('size');
  return join([u32(size), ascii(name), ...data]);
}

const full = (name: string, flags: number, ...data: Uint8Array[]) => box(name, u32(flags), ...data);
const matrix = join([u32(65536), zeros(12), u32(65536), zeros(12), u32(1 << 30)]);

export function frameNumbers(track: VideoTrack) {
  const { samples, width, height, fps } = track;
  if (!samples[0]?.key || ![width, height].every(n => Number.isInteger(n) && n >= 1 && n <= 65535)
    || !Number.isFinite(fps) || fps <= 0 || samples.some(s => !s.data.length || s.timestamp < 0)) throw new Error('invalid');
  const frames = samples.map(s => Math.round(s.timestamp * fps / 1_000_000));
  if (frames.some(f => !Number.isFinite(f) || f < 0 || f >= samples.length) || new Set(frames).size !== frames.length)
    throw new Error('Dropped or duplicated video frames');
  return frames;
}

export function muxMp4(track: VideoTrack, avcC: Uint8Array) {
  const { width, height, fps, samples } = track;
  const pts = frameNumbers(track);
  if (avcC.length < 7 || avcC[0] !== 1) throw new Error('Missing AVC configuration');
  const timescale = 90000, delta = timescale / fps;
  if (!Number.isInteger(delta)) throw new Error('Unsupported frame rate');
  const duration = u32(samples.length * delta);
  const ftyp = box('ftyp', ascii('isom'), u32(512), ascii('isomiso2avc1mp41'));
  const movie = full('mvhd', 0, zeros(8), u32(timescale), duration, u32(65536), u16(256), zeros(10), matrix, zeros(24), u32(2));
  const header = full('tkhd', 7, zeros(8), u32(1), zeros(4), duration, zeros(16), matrix, u32(width * 65536), u32(height * 65536));
  const media = full('mdhd', 0, zeros(8), u32(timescale), duration, u16(0x55c4), zeros(2));
  const handler = full('hdlr', 0, zeros(4), ascii('vide'), zeros(12), ascii('VideoHandler\0'));
  const references = box('dinf', full('dref', 0, u32(1), full('url ', 1)));
  const avc = box('avc1', zeros(6), u16(1), zeros(16), u16(width), u16(height),
    u32(72 << 16), u32(72 << 16), zeros(4), u16(1), zeros(32), u16(24), u16(0xffff), box('avcC', avcC));
  const keys = samples.flatMap((chunk, i) => chunk.key ? [u32(i + 1)] : []);
  const composition = pts.some((p, i) => p !== i)
    ? [full('ctts', 1 << 24, u32(samples.length), ...pts.flatMap((p, i) => [u32(1), u32((p - i) * delta)]))] : [];
  // One contiguous mdat chunk, a single offset, and one size per access unit.
  const table = (offset: number) => box('stbl',
    full('stsd', 0, u32(1), avc),
    full('stts', 0, u32(1), u32(samples.length), u32(delta)), ...composition,
    full('stss', 0, u32(keys.length), ...keys),
    full('stsc', 0, u32(1), u32(1), u32(samples.length), u32(1)),
    full('stsz', 0, u32(0), u32(samples.length), ...samples.map(s => u32(s.data.length))),
    full('stco', 0, u32(1), u32(offset)));
  const moov = (offset: number) => box('moov', movie, box('trak', header,
    box('mdia', media, handler, box('minf', full('vmhd', 1, zeros(8)), references, table(offset)))));
  const offset = ftyp.length + moov(0).length + 8;
  const size = samples.reduce((sum, s) => sum + s.data.length, 8);
  return join([ftyp, moov(offset), u32(size), ascii('mdat'), ...samples.map(s => s.data)]);
}
