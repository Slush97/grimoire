import { describe, expect, it } from 'vitest';
import { validCapture } from './files';
import { bytes, muxMp4, type VideoTrack } from './mp4Muxer';
import { muxWebm } from './webmMuxer';

const avc = bytes(1, 66, 0, 31, 255, 225, 0, 2, 103, 17, 1, 0, 2, 104, 4);
const track = (order = [0, 1, 2, 3]): VideoTrack => ({
  width: 1280, height: 720, fps: 30,
  samples: order.map((frame, i) => ({
    data: new Uint8Array(12 + 3 * i).fill(frame + 1), key: i % 3 === 0, timestamp: Math.round(frame * 1e6 / 30),
  })),
});

function boxes(data: Uint8Array, start = 0) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const entries: Record<string, Uint8Array> = {};
  for (let i = start; i < data.length;) {
    const length = view.getUint32(i);
    expect(length).toBeGreaterThanOrEqual(8);
    expect(i + length).toBeLessThanOrEqual(data.length);
    const key = new TextDecoder().decode(data.subarray(i + 4, i + 8));
    entries[key] = data.subarray(i + 8, i + length);
    i += length;
  }
  return entries;
}

const words = (data: Uint8Array) => {
  const view = new DataView(data.buffer, data.byteOffset, data.length);
  return Array.from({ length: data.length / 4 }, (_, i) => view.getInt32(4 * i));
};

function inspect(video: Uint8Array) {
  const file = boxes(video);
  const movie = boxes(file.moov), videoTrack = boxes(movie.trak);
  const media = boxes(videoTrack.mdia), info = boxes(media.minf);
  return { file, movie, videoTrack, media, info, table: boxes(info.stbl) };
}

describe('single-track H.264/AVC MP4', () => {
  it('writes a fast-start index with a real decoder configuration and exact media ranges', () => {
    const input = track();
    const movieBytes = muxMp4(input, avc);
    const { file, movie, videoTrack, media, info, table } = inspect(movieBytes);
    expect(Object.keys(file)).toEqual(['ftyp', 'moov', 'mdat']);
    expect(Object.keys(movie)).toEqual(['mvhd', 'trak']);
    expect(words(movie.mvhd).slice(3, 5)).toEqual([90000, 12000]);
    expect(words(media.mdhd).slice(3, 5)).toEqual([90000, 12000]);
    expect(words(videoTrack.tkhd).slice(-2)).toEqual([1280 << 16, 720 << 16]);
    expect(new TextDecoder().decode(media.hdlr.subarray(8, 12))).toBe('vide');
    expect(words(boxes(boxes(info.dinf).dref, 8)['url '])).toEqual([1]);
    const sample = boxes(table.stsd, 8).avc1;
    expect(boxes(sample, 78).avcC).toEqual(avc);
    expect(words(table.stts)).toEqual([0, 1, 4, 3000]);
    expect(words(table.stss)).toEqual([0, 2, 1, 4]);
    expect(words(table.stsc)).toEqual([0, 1, 1, 4, 1]);
    expect(table.ctts).toBeUndefined();
    const sizes = words(table.stsz);
    expect(sizes).toEqual([0, 0, 4, 12, 15, 18, 21]);
    let cursor = words(table.stco)[2];
    expect(cursor).toBe(file.mdat.byteOffset);
    input.samples.forEach(({ data }, i) => {
      const end = cursor + sizes[i + 3];
      expect(movieBytes.subarray(cursor, end)).toEqual(data);
      cursor = end;
    });
    expect(cursor).toBe(movieBytes.length);
    expect(validCapture('mp4', movieBytes)).toBe(true);
    expect(validCapture('webm', movieBytes)).toBe(false);
  });

  it('preserves decode order and writes signed composition offsets for reordered pictures', () => {
    const { file, table } = inspect(muxMp4(track([0, 2, 1, 3]), avc));
    expect(words(table.ctts)).toEqual([1 << 24, 4, 1, 0, 1, 3000, 1, -3000, 1, 0]);
    expect(file.mdat[12]).toBe(3);
  });

  it('refuses bad dimensions, missing frames, non-key starts and absent decoder records', () => {
    expect(() => muxMp4(track(), bytes(0))).toThrow(/AVC/);
    expect(() => muxMp4(track([0, 0]), avc)).toThrow(/duplicated/);
    expect(() => muxMp4(track([0, 2]), avc)).toThrow(/Dropped/);
    expect(() => muxMp4({ ...track(), width: Infinity }, avc)).toThrow();
    const input = track();
    input.samples[0].key = false;
    expect(() => muxMp4(input, avc)).toThrow();
  });
});

describe('WebM fallback', () => {
  it.each(['vp8', 'vp9'] as const)('declares %s in EBML and indexes every keyframe cluster', codec => {
    const data = muxWebm(track(), codec);
    expect(validCapture('webm', data)).toBe(true);
    expect(validCapture('mp4', data)).toBe(false);
    expect(new TextDecoder().decode(data)).toContain('V_' + codec.toUpperCase());
    const view = new DataView(data.buffer);
    const positions = (id: number) => Array.from({ length: data.length - 3 }, (_, i) => i).filter(i => view.getUint32(i) === id);
    const clusters = positions(0x1f43b675);
    expect(clusters).toHaveLength(2);
    const start = positions(0x1549a966)[0];
    const cues = positions(0x1c53bb6b)[0];
    const indexed: number[] = [];
    for (let i = cues; i < data.length - 5; i++) if (view.getUint16(i) === 0xf184) indexed.push(start + view.getUint32(i + 2));
    expect(indexed).toEqual(clusters);
  });
});
