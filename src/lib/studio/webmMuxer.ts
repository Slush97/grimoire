import { ascii, bytes, frameNumbers, join, u16, u32, type VideoTrack } from './mp4Muxer';

function size(length: number) {
  if (length < 127) return bytes(0x80 | length);
  if (length < 16383) return u16(0x4000 | length);
  if (length < 0x0fffffff) return u32(0x10000000 | length);
  return join([bytes(8), u32(length)]);
}

function element(id: number, ...data: Uint8Array[]) {
  const tag = u32(id).subarray(id > 0xffffff ? 0 : id > 0xffff ? 1 : id > 0xff ? 2 : 3);
  return join([tag, size(data.reduce((s, p) => s + p.length, 0)), ...data]);
}

/** WebM segment with a seek cue and a fresh cluster at every key frame. */
export function muxWebm(track: VideoTrack, codec: 'vp8' | 'vp9') {
  const { samples, width, height, fps } = track;
  const pts = frameNumbers(track);
  const duration = new Uint8Array(8);
  new DataView(duration.buffer).setFloat64(0, 1000 * samples.length / fps);
  const header = element(0x1a45dfa3,
    element(0x4286, bytes(1)), element(0x42f7, bytes(1)), element(0x42f2, bytes(4)),
    element(0x42f3, bytes(8)), element(0x4282, ascii('webm')), element(0x4287, bytes(4)), element(0x4285, bytes(2)));
  const info = element(0x1549a966, element(0x2ad7b1, u32(1_000_000)), element(0x4489, duration),
    element(0x4d80, ascii('Grimoire')), element(0x5741, ascii('Grimoire')));
  const tracks = element(0x1654ae6b, element(0xae, element(0xd7, bytes(1)), element(0x73c5, bytes(1)),
    element(0x83, bytes(1)), element(0x86, ascii(codec === 'vp9' ? 'V_VP9' : 'V_VP8')),
    element(0x23e383, u32(Math.round(1e9 / fps))), element(0xe0, element(0xb0, u16(width)), element(0xba, u16(height)))));
  const clusters: Uint8Array[] = [], cues: Uint8Array[] = [];
  let offset = info.length + tracks.length;
  const time = (i: number) => Math.round(pts[i] * 1000 / fps);
  for (let i = 0; i < samples.length;) {
    const start = time(i), blocks: Uint8Array[] = [];
    cues.push(element(0xbb, element(0xb3, u32(start)), element(0xb7, element(0xf7, bytes(1)), element(0xf1, u32(offset)))));
    do {
      const relative = time(i) - start;
      if (Math.abs(relative) > 32767) throw new Error('WebM cluster too long');
      const frame = samples[i++];
      blocks.push(element(0xa3, bytes(0x81), u16(relative), bytes(frame.key ? 0x80 : 0), frame.data));
    } while (i < samples.length && !samples[i].key);
    const cluster = element(0x1f43b675, element(0xe7, u32(start)), ...blocks);
    offset += cluster.length;
    clusters.push(cluster);
  }
  return join([header, element(0x18538067, info, tracks, ...clusters, element(0x1c53bb6b, ...cues))]);
}
