import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bakeMotion } from './bake';
import { MAX_MOTION_BYTES, motionExtension } from './files';
import { motionsFromBundle } from './importSession';
import { decodeMotion } from './motionImport';
import { checkBvh, checkFbx, cleanGltf } from './motionPreflight';
import { Pose } from './rigMapping';
import { makeRig } from './testRig';

const encode = (text: string) => new TextEncoder().encode(text);
const skeleton = [
  { name: 'Hips', children: [1, 4], translation: [0, 1, 0] },
  { name: 'LeftUpLeg', children: [2], translation: [0.1, 0, 0] },
  { name: 'LeftLeg', children: [3], translation: [0, -0.45, 0.05] },
  { name: 'LeftFoot', translation: [0, -0.45, -0.05] },
  { name: 'RightUpLeg', children: [5], translation: [-0.1, 0, 0] },
  { name: 'RightLeg', children: [6], translation: [0, -0.45, 0.05] },
  { name: 'RightFoot', translation: [0, -0.45, -0.05] },
];

function gltf() {
  const values = [[0, 1], [0, 1, 0, 1, 1, 0], [0, 0, 0, 0, 1, 0, 2, 0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0]];
  const raw = new Uint8Array(new Float32Array(values.flat()).buffer);
  let offset = 0;
  const json = {
    asset: { version: '2.0' },
    nodes: skeleton.map(n => ({ ...n, mesh: 0 })),
    materials: [{ name: 'unused' }], meshes: [{}], cameras: [{}],
    buffers: [{ byteLength: raw.length, uri: undefined as string | undefined }],
    bufferViews: values.map(a => {
      const byteOffset = offset;
      offset += a.length * 4;
      return { buffer: 0, byteOffset, byteLength: a.length * 4 };
    }),
    accessors: values.map((a, i) => ({ bufferView: i, count: i ? a.length / 3 : a.length, componentType: 5126, type: i ? 'VEC3' : 'SCALAR' })),
    animations: ['STEP', 'LINEAR', 'CUBICSPLINE'].map((interpolation, i) => ({
      name: interpolation, samplers: [{ interpolation, input: 0, output: i === 2 ? 2 : 1 }],
      channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }],
    })),
  };
  const binary = () => {
    const content = JSON.stringify(json);
    const text = encode(content.padEnd(Math.ceil(content.length / 4) * 4, ' '));
    const bytes = new Uint8Array(28 + text.byteLength + raw.byteLength);
    const view = new DataView(bytes.buffer);
    [0x46546c67, 2, bytes.byteLength, text.length, 0x4e4f534a].forEach((v, i) => view.setUint32(i * 4, v, true));
    bytes.set(text, 20);
    view.setUint32(20 + text.length, raw.length, true);
    view.setUint32(24 + text.length, 0x004e4942, true);
    bytes.set(raw, 28 + text.length);
    return bytes;
  };
  const embedded = () => {
    json.buffers[0].uri = 'data:application/octet-stream;base64,' + btoa(String.fromCharCode(...raw));
    return encode(JSON.stringify(json));
  };
  return { json, binary, raw, embedded };
}

function bvh() {
  const node = (i: number): string => {
    const item = skeleton[i];
    return [`${i ? 'JOINT' : 'ROOT'} ${item.name}`, '{', 'OFFSET ' + item.translation.join(' '),
      'CHANNELS ' + (i ? '3 ' : '6 Xposition Yposition Zposition ') + 'Zrotation Xrotation Yrotation',
      ...(item.children?.map(node) ?? ['End Site', '{', 'OFFSET 0 0 .1', '}']), '}'].join('\n');
  };
  const row = (x: number) => [x, ...Array(23).fill(0)].join(' ');
  return ['HIERARCHY', node(0), 'MOTION', 'Frames: 2', 'Frame Time: 1', row(0), row(1)].join('\n');
}

function fbx() {
  const models = skeleton.map((n, i) => [
    `\tModel: ${i + 1}, "Model::${n.name}", "LimbNode" {`, '\t\tVersion: 232', '\t\tProperties70: {',
    `\t\t\tP: "Lcl Translation", "Lcl Translation", "", "A",${n.translation.join(',')}`, '\t\t}', '\t}',
  ].join('\n'));
  const hierarchy = skeleton.map((_, i) => `\tC: "OO",${i + 1},${skeleton.findIndex(n => n.children?.includes(i)) + 1}`);
  return ['; FBX 7.4.0 project file', 'FBXHeaderExtension: {', '\tFBXVersion: 7400', '}',
    'Objects: {', ...models,
    '\tAnimationStack: 10, "AnimStack::Walk", "" {', '\t}',
    '\tAnimationLayer: 11, "AnimLayer::BaseLayer", "" {', '\t}',
    '\tAnimationCurveNode: 12, "AnimCurveNode::T", "" {', '\t}',
    '\tAnimationCurve: 13, "AnimCurve::X", "" {',
    '\t\tKeyTime: *2 {', '\t\t\ta: 0,46186158000', '\t\t}',
    '\t\tKeyValueFloat: *2 {', '\t\t\ta: 0,1', '\t\t}', '\t}', '}',
    'Connections: {', ...hierarchy, '\tC: "OO",11,10', '\tC: "OO",12,11',
    '\tC: "OP",12,1,"Lcl Translation"', '\tC: "OP",13,12,"d|X"', '}', ''].join('\n');
}

// Minimal FBX records with a real 32/64-bit record header and int64 object IDs.
function binaryTree(version: number, cycle: boolean) {
  const bytes = new Uint8Array(512), view = new DataView(bytes.buffer);
  bytes.set(encode('Kaydara FBX Binary  \0\x1a\0'));
  view.setUint32(23, version, true);
  const width = version >= 7500 ? 8 : 4;
  let offset = 27;
  function record(name: string, values: (string | number)[], children?: () => void) {
    const start = offset;
    offset += width * 3;
    bytes[offset++] = name.length;
    bytes.set(encode(name), offset);
    offset += name.length;
    const first = offset;
    for (const value of values) {
      if (typeof value === 'number') {
        bytes[offset++] = 76;
        view.setBigInt64(offset, BigInt(value), true);
        offset += 8;
      } else {
        bytes[offset++] = 83;
        view.setUint32(offset, value.length, true);
        bytes.set(encode(value), offset + 4);
        offset += 4 + value.length;
      }
    }
    view.setUint32(start + width, values.length, true);
    view.setUint32(start + 2 * width, offset - first, true);
    children?.();
    view.setUint32(start, offset, true);
  }
  record('Objects', [], () => { record('Model', [1]); record('Model', [2]); });
  record('Connections', [], () => {
    record('C', ['OO', 2, 1]);
    record('C', ['OO', 1, cycle ? 2 : 0]);
    record('C', ['OP', 1, 2]);
  });
  return bytes.buffer;
}

beforeEach(() => {
  if (typeof ProgressEvent === 'undefined') vi.stubGlobal('ProgressEvent', class extends Event {});
});
afterEach(() => vi.unstubAllGlobals());

describe('motion importer', () => {
  it.each(['glb', 'gltf'])('decodes real %s channels with STEP, linear and glTF Hermite tangents', async ext => {
    const source = gltf(), bytes = ext === 'glb' ? source.binary() : source.embedded();
    const bundle = await decodeMotion({ name: `test.${ext}`, bytes });
    const motions = motionsFromBundle(structuredClone(bundle));
    expect(motions.map(m => m.name)).toEqual(['STEP', 'LINEAR', 'CUBICSPLINE']);
    const pose = new Pose(motions[0].rig);
    expect(motions.map(m => {
      m.sample(0.5, pose);
      return pose.joints[m.rig.hips].world.x;
    })).toEqual([0, 0.5, 0.75]);
    const target = makeRig({ size: 2 });
    const output = bakeMotion(motions[1], target, [], { armElevation: 0, hipHeight: 0, yaw: 0, travel: true });
    expect(output.travel.x).toBeCloseTo(target.legLength / motions[1].rig.legLength, 5);
    expect(motions[0].rig.nodes.every(n => n.type === 'Group' || n.type === 'Bone')).toBe(true);
  });

  it.each([['bvh', bvh], ['fbx', fbx]] as const)('samples the %s loader in seconds', async (ext, source) => {
    const bytes = encode(source());
    const [motion] = motionsFromBundle(await decodeMotion({ name: `Walk.${ext}`, bytes }));
    const pose = new Pose(motion.rig);
    motion.sample(0.375, pose);
    expect(motion.duration).toBeCloseTo(1);
    expect(pose.joints[motion.rig.hips].world.x).toBeCloseTo(0.375, 5);
    expect(motion.rig.legs).toHaveLength(2);
  });

  it('discards render data and rejects external buffers before any resource is resolved', () => {
    const { json, embedded } = gltf();
    const cleaned = JSON.parse(cleanGltf(embedded().buffer, false) as string);
    for (const key of ['materials', 'cameras', 'meshes']) expect(cleaned).not.toHaveProperty(key);
    expect(cleaned.nodes[0]).not.toHaveProperty('mesh');
    json.buffers[0].uri = 'base.bin';
    expect(() => cleanGltf(encode(JSON.stringify(json)).buffer, false)).toThrow('embedded');
  });

  it('rejects a cyclic hierarchy and non-finite samples without touching the target rig', async () => {
    const { json, binary, raw } = gltf();
    json.nodes[3].children = [0];
    await expect(decodeMotion({ name: 'cyclic.glb', bytes: binary() })).rejects.toThrow('hierarchy');
    json.nodes[3].children = [];
    new DataView(raw.buffer).setFloat32(8, NaN, true);
    await expect(decodeMotion({ name: 'values.glb', bytes: binary() })).rejects.toThrow(/samples/);
  });

  it('rejects cyclic or multiply-parented FBX models while allowing shared materials', () => {
    const preflight = (text: string) => checkFbx(encode(text).buffer);
    expect(() => preflight(fbx().replace('"OO",1,0', '"OO",1,4'))).toThrow('hierarchy');
    expect(() => preflight(fbx() + '\tC: "OO",3,5\n')).toThrow('hierarchy');
    expect(() => preflight(fbx() + '\tC: "OO",40,5\n\tC: "OO",40,6\n')).not.toThrow();
  });
  it.each([7400, 7500])('checks binary FBX %i connections before scene assembly', version => {
    expect(() => checkFbx(binaryTree(version, false))).not.toThrow();
    expect(() => checkFbx(binaryTree(version, true))).toThrow('hierarchy');
  });

  it('bounds expanded data, enforces frame widths and validates container headers', () => {
    const { json, binary } = gltf();
    json.accessors[1].count = 2000000;
    expect(() => cleanGltf(binary().buffer, true)).toThrow();
    expect(() => checkBvh(encode(bvh().replace('Frames: 2', 'Frames: 120000')).buffer)).toThrow();
    expect(() => checkBvh(encode(bvh() + ' Infinity').buffer)).toThrow();
    expect(() => checkFbx(encode('Not an FBX').buffer)).toThrow();
    expect(() => cleanGltf(encode('bad').buffer, true)).toThrow();
    expect(() => motionExtension('dance.bvh.exe', 12)).toThrow('format');
    expect(() => motionExtension('dance.bvh', MAX_MOTION_BYTES + 1)).toThrow('size');
    expect(motionExtension('dance.FBX', MAX_MOTION_BYTES)).toBe('fbx');
  });
});
