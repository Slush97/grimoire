import { z } from 'zod';
import { MAX_MOTION_BYTES } from './files';

const utf8 = new TextDecoder('utf-8', { fatal: true });
const index = z.number().int().nonnegative();
const vector = (length: number) => z.array(z.number().finite()).length(length).optional();
const node = z.object({
  name: z.string().max(512).optional(), children: z.array(index).max(2048).optional(),
  translation: vector(3), rotation: vector(4), scale: vector(3), matrix: vector(16),
});
const animation = z.object({
  name: z.string().max(512).optional(),
  samplers: z.array(z.object({ input: index, output: index, interpolation: z.enum(['STEP', 'LINEAR', 'CUBICSPLINE']).optional() })).max(4096),
  channels: z.array(z.object({ sampler: index, target: z.object({ node: index.optional(), path: z.string() }) })).max(4096),
});
const gltf = z.object({
  asset: z.object({ version: z.literal('2.0') }),
  nodes: z.array(node).min(1).max(2048),
  buffers: z.array(z.object({ uri: z.string().optional(), byteLength: index.max(MAX_MOTION_BYTES) })).min(1).max(256),
  bufferViews: z.array(z.object({ buffer: index, byteOffset: index.optional(), byteLength: index, byteStride: index.optional() })).max(32768),
  accessors: z.array(z.object({
    bufferView: index.optional(), byteOffset: index.optional(), componentType: index,
    count: index.max(8_000_000), type: z.string(), normalized: z.boolean().optional(),
    sparse: z.unknown().optional(),
  })).max(32768),
  animations: z.array(animation).min(1).max(128),
});

/** Only the transform hierarchy and its numeric samplers reach GLTFLoader. In
 * particular, no extension, texture, image, camera, light or mesh is loaded. */
export function cleanGltf(buffer: ArrayBuffer, glb: boolean) {
  const view = new DataView(buffer);
  let json = new Uint8Array(buffer), bin: Uint8Array | undefined;
  if (glb) {
    if (view.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2
      || view.getUint32(8, true) !== view.byteLength || view.getUint32(16, true) !== 0x4e4f534a) throw new Error('invalid');
    const n = view.getUint32(12, true);
    json = new Uint8Array(buffer, 20, n);
    if (20 + n < view.byteLength) {
      if (view.getUint32(24 + n, true) !== 0x004e4942 || view.getUint32(20 + n, true) + 28 + n !== buffer.byteLength)
        throw new Error('invalid');
      bin = new Uint8Array(buffer, 20 + n);
    }
  }
  const raw = JSON.parse(utf8.decode(json), (key, value: unknown) => {
    if (key === 'uri' && (typeof value !== 'string' || !value.startsWith('data:'))) throw new Error('embedded');
    return value;
  });
  const data = gltf.parse(raw);
  const parents = data.nodes.map(() => -1);
  for (const [i, n] of data.nodes.entries()) {
    if (n.rotation && Math.hypot(...n.rotation) < 1e-8) throw new Error('invalid');
    for (const child of n.children ?? []) {
      if (parents[child] !== -1) throw new Error('hierarchy');
      parents[child] = i;
    }
  }
  for (let i = 0; i < parents.length; i++) {
    let depth = 0;
    for (let j = i; j !== -1; j = parents[j]) if (++depth > 256) throw new Error('hierarchy');
  }
  data.buffers.forEach(({ uri, byteLength }, i) => {
    if (uri ? !/^data:(?:application\/(?:octet-stream|gltf-buffer))?;base64,/i.test(uri)
      : !bin || i !== 0 || byteLength > bin.byteLength - 8) throw new Error('embedded');
  });
  for (const v of data.bufferViews) {
    if (!data.buffers[v.buffer] || (v.byteOffset ?? 0) + v.byteLength > data.buffers[v.buffer].byteLength) throw new Error('invalid');
  }
  let samples = 0;
  for (const clip of data.animations) {
    clip.channels = clip.channels.filter(c => ['rotation', 'translation', 'scale'].includes(c.target.path));
    for (const c of clip.channels) {
      const s = clip.samplers[c.sampler];
      if (c.target.node === undefined || !data.nodes[c.target.node] || !s) throw new Error('invalid');
      const input = data.accessors[s.input], output = data.accessors[s.output];
      if (!input || input.type !== 'SCALAR' || !output || output.type !== (c.target.path === 'rotation' ? 'VEC4' : 'VEC3')
        || output.count !== input.count * (s.interpolation === 'CUBICSPLINE' ? 3 : 1)) throw new Error('invalid');
      for (const a of [input, output]) {
        const v = a.bufferView === undefined ? null : data.bufferViews[a.bufferView];
        const width = a.type === 'SCALAR' ? 1 : a.type === 'VEC3' ? 3 : 4;
        if (a.sparse || !v || a.componentType !== 5126 || !a.count
          || (a.byteOffset ?? 0) + (a.count - 1) * (v.byteStride ?? width * 4) + width * 4 > v.byteLength)
          throw new Error('invalid');
        if ((samples += a.count * width) > 18_000_000) throw new Error('size');
      }
    }
  }
  const roots = parents.flatMap((parent, i) => parent < 0 ? [i] : []);
  const text = JSON.stringify({ ...data, scenes: [{ nodes: roots }], scene: 0 });
  if (!bin) return text;
  const bytes = new TextEncoder().encode(text);
  const padded = Math.ceil(bytes.length / 4) * 4;
  const result = new Uint8Array(20 + padded + bin.length);
  result.set(new Uint8Array(buffer, 0, 20));
  result.fill(32, 20, 20 + padded);
  result.set(bytes, 20);
  result.set(bin, 20 + padded);
  const header = new DataView(result.buffer);
  header.setUint32(8, result.length, true);
  header.setUint32(12, padded, true);
  return result.buffer;
}

export function checkBvh(buffer: ArrayBuffer) {
  const text = utf8.decode(buffer);
  const parts = text.split(/^\s*MOTION\s*$/m);
  if (parts.length !== 2 || !/^\s*HIERARCHY\s+ROOT\b/.test(parts[0]) || (parts[0].match(/\bROOT\b/g)?.length ?? 0) !== 1) throw new Error('hierarchy');
  let depth = 0;
  for (const c of parts[0]) {
    if (c === '{') depth++;
    if (c === '}') depth--;
    if (depth < 0 || depth > 256) throw new Error('hierarchy');
  }
  const rows = parts[1].trim().split(/\r?\n/);
  const frames = Number(/^Frames:\s*(\d+)/i.exec(rows[0])?.[1]);
  const step = Number(/^Frame Time:\s*(\S+)/i.exec(rows[1])?.[1]);
  const channels = [...parts[0].matchAll(/CHANNELS\s+(\d+)/g)].reduce((s, m) => s + Number(m[1]), 0);
  if (depth || !channels || channels > 4096 || frames !== rows.length - 2 || frames * channels > 6_000_000
    || frames < 2 || !Number.isFinite(step) || step <= 0 || (frames - 1) * step > 120) throw new Error('invalid');
  for (let i = 2; i < rows.length; i++) {
    const values = rows[i].trim().split(/\s+/);
    if (values.length !== channels || values.some(v => !Number.isFinite(Number(v)))) throw new Error('invalid');
  }
  return text;
}

/** The record nesting in an FBX is unrelated to its skeletal hierarchy.
 * Check only Model-to-Model OO connections. Materials and animation layers
 * can legally have many users and do not belong to the transform tree. */
function fbxHierarchy() {
  const models = new Set<number>();
  const links: [number, number][] = [];
  return {
    model(id: number) {
      if (models.has(id) || models.size >= 4096) throw new Error('hierarchy');
      models.add(id);
    },
    connect(child: number, parent: number) {
      if (links.length >= 65536) throw new Error('size');
      links.push([child, parent]);
    },
    validate() {
      const parents = new Map<number, number>();
      for (const [child, parent] of links) {
        if (!models.has(child) || !models.has(parent)) continue;
        if (parents.has(child) && parents.get(child) !== parent) throw new Error('hierarchy');
        parents.set(child, parent);
      }
      for (const id of models) {
        let depth = 0;
        for (let i: number | undefined = id; i !== undefined; i = parents.get(i)) {
          if (++depth > 256) throw new Error('hierarchy');
        }
      }
    },
  };
}

/** Bound declared expanded arrays and recursion before handing binary FBX to
 * Three. The worker also has a wall-time limit and never resolves resources. */
export function checkFbx(buffer: ArrayBuffer) {
  const hierarchy = fbxHierarchy();
  if (!new TextDecoder().decode(new Uint8Array(buffer, 0, Math.min(18, buffer.byteLength))).startsWith('Kaydara FBX Binary')) {
    const text = utf8.decode(buffer);
    if (!/FBXVersion:\s*\d+/.test(text) || !/AnimationCurve/.test(text)) throw new Error('invalid');
    for (const m of text.matchAll(/^[ \t]*Model:\s*(-?\d+)\s*,/gm)) hierarchy.model(Number(m[1]));
    for (const m of text.matchAll(/^[ \t]*C:\s*"OO"\s*,\s*(-?\d+)\s*,\s*(-?\d+)/gm)) hierarchy.connect(Number(m[1]), Number(m[2]));
    return hierarchy.validate();
  }
  const data = new DataView(buffer);
  const wide = data.getUint32(23, true) >= 7500;
  const header = wide ? 25 : 13;
  const read = (i: number) => wide ? Number(data.getBigUint64(i, true)) : data.getUint32(i, true);
  const sizes: Record<string, number> = { Y: 2, C: 1, I: 4, F: 4, D: 8, L: 8 };
  let total = 0, nodes = 0;
  function visit(start: number, limit: number, depth: number): number {
    const end = read(start);
    if (!end) return start + header;
    if (end > limit || end <= start || depth > 128 || ++nodes > 500000) throw new Error('hierarchy');
    const length = data.getUint8(start + header - 1);
    const name = depth === 1 && (length === 1 || length === 5)
      ? utf8.decode(new Uint8Array(buffer, start + header, length)) : '';
    let pos = start + header + length;
    const count = read(start + (wide ? 8 : 4));
    if (count > 100000) throw new Error('size');
    let link = false, child: number | undefined;
    for (let i = 0; i < count; i++) {
      const type = String.fromCharCode(data.getUint8(pos++));
      if (name === 'C' && i === 0 && type === 'S') {
        link = data.getUint32(pos, true) === 2 && data.getUint16(pos + 4) === 0x4f4f;
      }
      if ((type === 'L' || type === 'I') && (name === 'Model' && !i || link && i <= 2)) {
        const id = type === 'L' ? Number(data.getBigInt64(pos, true)) : data.getInt32(pos, true);
        if (name === 'Model') hierarchy.model(id);
        else if (i === 1) child = id;
        else if (child !== undefined) hierarchy.connect(child, id);
      }
      if (sizes[type]) pos += sizes[type];
      else if (type === 'S' || type === 'R') pos += 4 + data.getUint32(pos, true);
      else if ('bcdfil'.includes(type)) {
        const length = data.getUint32(pos, true);
        if ((total += length) > 12_000_000) throw new Error('size');
        pos += 12 + (data.getUint32(pos + 4, true) ? data.getUint32(pos + 8, true) : length * (sizes[type.toUpperCase()] ?? 1));
      } else throw new Error('invalid');
    }
    while (pos < end) pos = visit(pos, end, depth + 1);
    if (pos !== end) throw new Error('invalid');
    return end;
  }
  let offset = 27;
  while (offset + header <= buffer.byteLength && read(offset)) offset = visit(offset, buffer.byteLength, 0);
  hierarchy.validate();
}
